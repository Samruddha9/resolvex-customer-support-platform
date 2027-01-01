import { describe, it, expect, afterEach, afterAll } from "vitest";
import { prisma } from "../../src/lib/prisma";
import {
  outboxCandidates,
  claimOutboxEvent,
  renewOutboxLease,
  finalizeOutboxEvent,
  OUTBOX_DEFAULT_LEASE_MS,
} from "../../src/workers/outbox-protocols";
import {
  trackCreatedBusiness,
  cleanupTrackedRecords,
  disconnectPrisma,
} from "../helpers/db";

/**
 * Stage 7A S2b-1 — NotificationOutboxEvent claim protocol tests.
 * Proves head-of-line ordering, single-winner atomic claims, lease
 * expiry/reclaim, fencing, renewal, and fenced finalization against the
 * dedicated resolvex_test database.
 *
 * NOTE on timestamps: outbox lease/attempt columns are TIMESTAMP(3)
 * written and compared in SQL via now(). Tests therefore set/verify
 * those times with SQL now()±interval — never with JS Date params,
 * which are stored as UTC wall time and skew under a non-UTC session
 * TimeZone.
 */

const suffix = () => Math.random().toString(36).slice(2, 10);

/** leaseUntil = now() + 2 minutes (live lease). */
const leaseLive = (eventId: string) =>
  prisma.$executeRaw`UPDATE "NotificationOutboxEvent"
    SET "leaseUntil" = now() + interval '2 minutes' WHERE "id" = ${eventId}`;

/** leaseUntil = now() - 1 second (expired lease / simulated crash). */
const leaseExpired = (eventId: string) =>
  prisma.$executeRaw`UPDATE "NotificationOutboxEvent"
    SET "leaseUntil" = now() - interval '1 second' WHERE "id" = ${eventId}`;

/** nextAttemptAt = now() + 1 hour (not yet due). */
const retryLater = (eventId: string) =>
  prisma.$executeRaw`UPDATE "NotificationOutboxEvent"
    SET "nextAttemptAt" = now() + interval '1 hour' WHERE "id" = ${eventId}`;

/** DB-side check: leaseUntil is live and within `within` of now(). */
async function leaseWithin(eventId: string, within: string) {
  const rows = await prisma.$queryRaw<{ ok: boolean }[]>`
    SELECT ("leaseUntil" > now()
            AND "leaseUntil" <= now() + ${within}::interval) AS ok
    FROM "NotificationOutboxEvent" WHERE "id" = ${eventId}`;
  return rows[0]?.ok === true;
}

afterEach(async () => {
  await cleanupTrackedRecords();
});

afterAll(async () => {
  await disconnectPrisma();
});

async function createBusiness() {
  const business = await prisma.business.create({
    data: { name: `Claim ${suffix()}`, slug: `claim-${suffix()}` },
  });
  trackCreatedBusiness(business.id);
  return business;
}

async function createTicket(businessId: string) {
  const customer = await prisma.customer.create({
    data: {
      businessId,
      name: `Customer ${suffix()}`,
      email: `cust-${suffix()}@example.test`,
    },
  });
  return prisma.ticket.create({
    data: {
      businessId,
      customerId: customer.id,
      reference: `RX-C-${suffix()}`,
      subject: "Claim test",
      description: "Claim test",
    },
  });
}

interface EventOpts {
  seq: number;
  type?:
    | "TICKET_CREATED"
    | "CUSTOMER_MESSAGE_CREATED"
    | "TICKET_ASSIGNMENT_CHANGED"
    | "TICKET_STATUS_CHANGED";
  status?: "PENDING" | "PROCESSING" | "DONE" | "SUPPRESSED" | "FAILED";
  claimedBy?: string | null;
  fencingToken?: bigint;
  attempts?: number;
  createdAt?: Date;
}

async function insertEvent(
  businessId: string,
  ticketId: string,
  opts: EventOpts
) {
  return prisma.notificationOutboxEvent.create({
    data: {
      businessId,
      ticketId,
      type: opts.type ?? "TICKET_CREATED",
      seq: opts.seq,
      payload: {},
      status: opts.status ?? "PENDING",
      claimedBy: opts.claimedBy ?? null,
      fencingToken: opts.fencingToken ?? 0n,
      attempts: opts.attempts ?? 0,
      createdAt: opts.createdAt ?? new Date(),
    },
  });
}

describe("S2b-1 outbox claim protocol", () => {
  it("two concurrent workers produce exactly one winner", async () => {
    const biz = await createBusiness();
    const ticket = await createTicket(biz.id);
    const ev = await insertEvent(biz.id, ticket.id, { seq: 1 });

    const [a, b] = await Promise.all([
      claimOutboxEvent(prisma, { eventId: ev.id, workerId: "worker-a" }),
      claimOutboxEvent(prisma, { eventId: ev.id, workerId: "worker-b" }),
    ]);

    const winners = [a, b].filter((c) => c !== null);
    expect(winners).toHaveLength(1);
    expect(winners[0]!.claimedBy).toMatch(/^worker-[ab]$/);
    expect(winners[0]!.fencingToken).toBe(1n);
    expect(winners[0]!.attempts).toBe(1);
    expect(winners[0]!.status).toBe("PROCESSING");
    expect(await leaseWithin(ev.id, "75 seconds")).toBe(true);

    const row = await prisma.notificationOutboxEvent.findUniqueOrThrow({
      where: { id: ev.id },
    });
    expect(row.fencingToken).toBe(1n);
    expect(row.attempts).toBe(1);
  });

  it("many events across tickets all claim concurrently", async () => {
    const biz = await createBusiness();
    const tickets = await Promise.all(
      Array.from({ length: 5 }, () => createTicket(biz.id))
    );
    const events = await Promise.all(
      tickets.map((t) => insertEvent(biz.id, t.id, { seq: 1 }))
    );

    const claims = await Promise.all(
      events.map((ev, i) =>
        claimOutboxEvent(prisma, { eventId: ev.id, workerId: `w-${i}` })
      )
    );
    expect(claims.every((c) => c !== null)).toBe(true);
    expect(new Set(claims.map((c) => c!.claimedBy)).size).toBe(5);
  });

  it("a live PROCESSING head blocks later events for that ticket only", async () => {
    const biz = await createBusiness();
    const t1 = await createTicket(biz.id);
    const t2 = await createTicket(biz.id);

    const head = await insertEvent(biz.id, t1.id, {
      seq: 1,
      status: "PROCESSING",
      claimedBy: "worker-live",
      fencingToken: 3n,
      attempts: 3,
    });
    await leaseLive(head.id);
    const later = await insertEvent(biz.id, t1.id, { seq: 2 });
    const other = await insertEvent(biz.id, t2.id, { seq: 1 });

    // Later event is not a candidate and cannot be claimed directly.
    const candidates = await outboxCandidates(50);
    const ids = candidates.map((c) => c.id);
    expect(ids).not.toContain(later.id);
    expect(ids).not.toContain(head.id);
    expect(
      await claimOutboxEvent(prisma, { eventId: later.id, workerId: "w" })
    ).toBeNull();
    // Live lease itself is not reclaimable.
    expect(
      await claimOutboxEvent(prisma, { eventId: head.id, workerId: "w" })
    ).toBeNull();

    // A different ticket progresses independently.
    const otherClaim = await claimOutboxEvent(prisma, {
      eventId: other.id,
      workerId: "w2",
    });
    expect(otherClaim).not.toBeNull();
  });

  it("later events become eligible once the head is terminal", async () => {
    const biz = await createBusiness();
    const ticket = await createTicket(biz.id);
    await insertEvent(biz.id, ticket.id, { seq: 1, status: "DONE" });
    const ev2 = await insertEvent(biz.id, ticket.id, { seq: 2 });
    await insertEvent(biz.id, ticket.id, { seq: 3, status: "FAILED" });
    const ev4 = await insertEvent(biz.id, ticket.id, { seq: 4 });

    const claim2 = await claimOutboxEvent(prisma, {
      eventId: ev2.id,
      workerId: "w",
    });
    expect(claim2).not.toBeNull();

    // While seq2 is PROCESSING live, seq4 stays blocked even though
    // seq3 (FAILED) is terminal.
    expect(
      await claimOutboxEvent(prisma, { eventId: ev4.id, workerId: "w" })
    ).toBeNull();

    // Finalize seq2 -> seq4 becomes the head and is claimable.
    const ok = await finalizeOutboxEvent(prisma, {
      eventId: ev2.id,
      workerId: "w",
      fencingToken: claim2!.fencingToken,
      outcome: "DONE",
    });
    expect(ok).toBe(true);
    const claim4 = await claimOutboxEvent(prisma, {
      eventId: ev4.id,
      workerId: "w",
    });
    expect(claim4).not.toBeNull();
    expect(claim4!.seq).toBe(4);
  });

  it("expired PROCESSING head is reclaimed with no later event present", async () => {
    const biz = await createBusiness();
    const ticket = await createTicket(biz.id);
    const ev = await insertEvent(biz.id, ticket.id, {
      seq: 1,
      status: "PROCESSING",
      claimedBy: "dead-worker",
      fencingToken: 5n,
      attempts: 2,
    });
    await leaseExpired(ev.id);

    const candidates = await outboxCandidates(50);
    expect(candidates.map((c) => c.id)).toContain(ev.id);

    const claim = await claimOutboxEvent(prisma, {
      eventId: ev.id,
      workerId: "w2",
    });
    expect(claim).not.toBeNull();
    expect(claim!.claimedBy).toBe("w2");
    expect(claim!.fencingToken).toBe(6n);
    expect(claim!.attempts).toBe(3);
  });

  it("reclaim increments fencingToken on every claim", async () => {
    const biz = await createBusiness();
    const ticket = await createTicket(biz.id);
    const ev = await insertEvent(biz.id, ticket.id, { seq: 1 });

    const c1 = await claimOutboxEvent(prisma, {
      eventId: ev.id,
      workerId: "w1",
    });
    expect(c1!.fencingToken).toBe(1n);
    await leaseExpired(ev.id);
    const c2 = await claimOutboxEvent(prisma, {
      eventId: ev.id,
      workerId: "w2",
    });
    expect(c2!.fencingToken).toBe(2n);
    await leaseExpired(ev.id);
    const c3 = await claimOutboxEvent(prisma, {
      eventId: ev.id,
      workerId: "w3",
    });
    expect(c3!.fencingToken).toBe(3n);
    expect(c3!.attempts).toBe(3);
  });

  it("stale worker cannot renew or finalize after losing the lease", async () => {
    const biz = await createBusiness();
    const ticket = await createTicket(biz.id);
    const ev = await insertEvent(biz.id, ticket.id, { seq: 1 });

    const stale = await claimOutboxEvent(prisma, {
      eventId: ev.id,
      workerId: "w-stale",
    });
    expect(stale!.fencingToken).toBe(1n);

    // Simulate crash: lease expires, another worker reclaims.
    await leaseExpired(ev.id);
    const fresh = await claimOutboxEvent(prisma, {
      eventId: ev.id,
      workerId: "w-fresh",
    });
    expect(fresh!.fencingToken).toBe(2n);

    // Stale worker's renewal and finalization must both fail.
    expect(
      await renewOutboxLease(prisma, {
        eventId: ev.id,
        workerId: "w-stale",
        fencingToken: stale!.fencingToken,
      })
    ).toBeNull();
    expect(
      await finalizeOutboxEvent(prisma, {
        eventId: ev.id,
        workerId: "w-stale",
        fencingToken: stale!.fencingToken,
        outcome: "DONE",
      })
    ).toBe(false);

    // Current owner can renew and finalize.
    const renewed = await renewOutboxLease(prisma, {
      eventId: ev.id,
      workerId: "w-fresh",
      fencingToken: fresh!.fencingToken,
    });
    expect(renewed).not.toBeNull();
    expect(await leaseWithin(ev.id, "75 seconds")).toBe(true);

    expect(
      await finalizeOutboxEvent(prisma, {
        eventId: ev.id,
        workerId: "w-fresh",
        fencingToken: fresh!.fencingToken,
        outcome: "DONE",
      })
    ).toBe(true);
    const row = await prisma.notificationOutboxEvent.findUniqueOrThrow({
      where: { id: ev.id },
    });
    expect(row.status).toBe("DONE");
    expect(row.processedAt).not.toBeNull();
  });

  it("lease renewal extends only a live lease held by the claim owner", async () => {
    const biz = await createBusiness();
    const ticket = await createTicket(biz.id);
    const ev = await insertEvent(biz.id, ticket.id, { seq: 1 });
    const claim = await claimOutboxEvent(prisma, {
      eventId: ev.id,
      workerId: "w",
      leaseMs: 5_000,
    });

    const renewed = await renewOutboxLease(prisma, {
      eventId: ev.id,
      workerId: "w",
      fencingToken: claim!.fencingToken,
      leaseMs: 60_000,
    });
    expect(renewed).not.toBeNull();
    // Both readings share the same storage semantics, so the ~55s
    // extension is preserved in the returned values.
    expect(renewed!.getTime()).toBeGreaterThan(claim!.leaseUntil.getTime());

    // Wrong fencing token cannot renew.
    expect(
      await renewOutboxLease(prisma, {
        eventId: ev.id,
        workerId: "w",
        fencingToken: claim!.fencingToken + 1n,
      })
    ).toBeNull();
    // Wrong worker cannot renew.
    expect(
      await renewOutboxLease(prisma, {
        eventId: ev.id,
        workerId: "other",
        fencingToken: claim!.fencingToken,
      })
    ).toBeNull();

    // After expiry, renewal is refused — reclaim is required.
    await leaseExpired(ev.id);
    expect(
      await renewOutboxLease(prisma, {
        eventId: ev.id,
        workerId: "w",
        fencingToken: claim!.fencingToken,
      })
    ).toBeNull();
  });

  it("claim inside a rolled-back transaction leaves no partial claim", async () => {
    const biz = await createBusiness();
    const ticket = await createTicket(biz.id);
    const ev = await insertEvent(biz.id, ticket.id, { seq: 1 });

    await expect(
      prisma.$transaction(async (tx) => {
        const claim = await claimOutboxEvent(tx, {
          eventId: ev.id,
          workerId: "w-tx",
        });
        expect(claim).not.toBeNull();
        throw new Error("simulated crash mid-claim");
      })
    ).rejects.toThrow("simulated crash");

    const row = await prisma.notificationOutboxEvent.findUniqueOrThrow({
      where: { id: ev.id },
    });
    expect(row.status).toBe("PENDING");
    expect(row.claimedBy).toBeNull();
    expect(row.fencingToken).toBe(0n);
    expect(row.attempts).toBe(0);
  });

  it("candidate discovery is bounded and ordered by createdAt", async () => {
    const biz = await createBusiness();
    const base = Date.now() - 60_000;
    const events = [];
    for (let i = 0; i < 12; i++) {
      const t = await createTicket(biz.id);
      events.push(
        await insertEvent(biz.id, t.id, {
          seq: 1,
          createdAt: new Date(base + i * 1000),
        })
      );
    }

    const page = await outboxCandidates(5);
    const ids = page.map((c) => c.id);
    expect(page.length).toBe(5);
    const expected = events.slice(0, 5).map((e) => e.id);
    for (const id of expected) expect(ids).toContain(id);

    // createdAt ordering is non-decreasing across the returned page.
    const times = await prisma.notificationOutboxEvent.findMany({
      where: { id: { in: ids } },
      select: { id: true, createdAt: true },
    });
    const byId = new Map(times.map((r) => [r.id, r.createdAt.getTime()]));
    const ordered = ids.map((id) => byId.get(id)!);
    expect([...ordered].sort((a, b) => a - b)).toEqual(ordered);
  });

  it("PENDING with future nextAttemptAt is not eligible and still blocks the head", async () => {
    const biz = await createBusiness();
    const ticket = await createTicket(biz.id);
    const head = await insertEvent(biz.id, ticket.id, { seq: 1 });
    await retryLater(head.id);
    const ev2 = await insertEvent(biz.id, ticket.id, { seq: 2 });

    const candidates = await outboxCandidates(50);
    expect(candidates.map((c) => c.ticketId)).not.toContain(ticket.id);
    expect(
      await claimOutboxEvent(prisma, { eventId: ev2.id, workerId: "w" })
    ).toBeNull();
    expect(
      await claimOutboxEvent(prisma, { eventId: head.id, workerId: "w" })
    ).toBeNull();
  });

  it("terminal events are never candidates and cannot be claimed or re-finalized", async () => {
    const biz = await createBusiness();
    const ticket = await createTicket(biz.id);
    const terminals = await Promise.all(
      (["DONE", "SUPPRESSED", "FAILED"] as const).map((status, i) =>
        insertEvent(biz.id, ticket.id, { seq: i + 1, status })
      )
    );
    const live = await insertEvent(biz.id, ticket.id, { seq: 4 });

    const candidates = await outboxCandidates(50);
    const ids = candidates.map((c) => c.id);
    for (const t of terminals) expect(ids).not.toContain(t.id);
    for (const t of terminals) {
      expect(
        await claimOutboxEvent(prisma, { eventId: t.id, workerId: "w" })
      ).toBeNull();
      expect(
        await finalizeOutboxEvent(prisma, {
          eventId: t.id,
          workerId: "w",
          fencingToken: 99n,
          outcome: "DONE",
        })
      ).toBe(false);
    }
    expect(
      await claimOutboxEvent(prisma, { eventId: live.id, workerId: "w" })
    ).not.toBeNull();
  });

  it("crash recovery: claim, expire, reclaim, finalize by new worker", async () => {
    const biz = await createBusiness();
    const ticket = await createTicket(biz.id);
    const ev = await insertEvent(biz.id, ticket.id, { seq: 1 });

    const first = await claimOutboxEvent(prisma, {
      eventId: ev.id,
      workerId: "w-crash",
    });
    expect(first).not.toBeNull();
    // Worker "crashes" — no finalize. Lease expiry makes it reclaimable.
    await leaseExpired(ev.id);

    const candidates = await outboxCandidates(50);
    expect(candidates.map((c) => c.id)).toContain(ev.id);

    const second = await claimOutboxEvent(prisma, {
      eventId: ev.id,
      workerId: "w-recovery",
    });
    expect(second!.fencingToken).toBe(2n);
    expect(
      await finalizeOutboxEvent(prisma, {
        eventId: ev.id,
        workerId: "w-recovery",
        fencingToken: second!.fencingToken,
        outcome: "DONE",
      })
    ).toBe(true);
  });

  it("default lease is bounded (~60s) and custom leaseMs is honored", async () => {
    const biz = await createBusiness();
    const t1 = await createTicket(biz.id);
    const t2 = await createTicket(biz.id);
    const ev1 = await insertEvent(biz.id, t1.id, { seq: 1 });
    const ev2 = await insertEvent(biz.id, t2.id, { seq: 1 });

    await claimOutboxEvent(prisma, { eventId: ev1.id, workerId: "w" });
    expect(await leaseWithin(ev1.id, "75 seconds")).toBe(true);

    await claimOutboxEvent(prisma, {
      eventId: ev2.id,
      workerId: "w",
      leaseMs: 1_000,
    });
    // 1s lease: live now, expired well before the 60s default horizon.
    const rows = await prisma.$queryRaw<{ expiredSoon: boolean }[]>`
      SELECT ("leaseUntil" <= now() + interval '10 seconds') AS "expiredSoon"
      FROM "NotificationOutboxEvent" WHERE "id" = ${ev2.id}`;
    expect(rows[0]!.expiredSoon).toBe(true);
    expect(OUTBOX_DEFAULT_LEASE_MS).toBe(60_000);
  });
});
