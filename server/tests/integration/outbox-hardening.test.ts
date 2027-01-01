import { describe, it, expect, afterEach, afterAll, vi } from "vitest";
import { prisma } from "../../src/lib/prisma";
import {
  outboxCandidates,
  claimOutboxEvent,
  sweepExhaustedOutboxEvents,
} from "../../src/workers/outbox-protocols";
import { processOutboxClaim } from "../../src/workers/outbox-processing";
import {
  trackCreatedBusiness,
  cleanupTrackedRecords,
  disconnectPrisma,
} from "../helpers/db";

/**
 * Stage 7A S2b-3 — crash-loop exhaustion hardening tests.
 * Proves exhausted events (attempts >= maxAttempts) can never be
 * reclaimed, are swept to FAILED once their lease expires, release
 * subsequent sequence events, and that sweep-vs-claim is single-winner.
 * Timestamp fixtures use SQL now()±interval only (S2b-1 audit rule).
 */

const suffix = () => Math.random().toString(36).slice(2, 10);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const leaseExpired = (eventId: string) =>
  prisma.$executeRaw`UPDATE "NotificationOutboxEvent"
    SET "leaseUntil" = now() - interval '1 second' WHERE "id" = ${eventId}`;

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupTrackedRecords();
});

afterAll(async () => {
  await disconnectPrisma();
});

async function createBusiness() {
  const business = await prisma.business.create({
    data: { name: `Hard ${suffix()}`, slug: `hard-${suffix()}` },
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
      reference: `RX-H-${suffix()}`,
      subject: "Hardening",
      description: "Hardening",
    },
  });
}

const CREATED_PAYLOAD = () => ({
  actorUserId: null,
  customerId: `cust-${suffix()}`,
  assigneeMembershipId: null,
});

async function insertEvent(
  businessId: string,
  ticketId: string,
  opts: {
    seq?: number;
    status?: "PENDING" | "PROCESSING" | "DONE" | "SUPPRESSED" | "FAILED";
    attempts?: number;
    maxAttempts?: number;
    claimedBy?: string | null;
    fencingToken?: bigint;
  } = {}
) {
  return prisma.notificationOutboxEvent.create({
    data: {
      businessId,
      ticketId,
      type: "TICKET_CREATED",
      seq: opts.seq ?? 1,
      payload: CREATED_PAYLOAD(),
      status: opts.status ?? "PENDING",
      attempts: opts.attempts ?? 0,
      maxAttempts: opts.maxAttempts ?? 10,
      claimedBy: opts.claimedBy ?? null,
      fencingToken: opts.fencingToken ?? 0n,
    },
  });
}

async function eventRow(id: string) {
  return prisma.notificationOutboxEvent.findUniqueOrThrow({ where: { id } });
}

/** Simulate a worker crash-loop: claim then expire, repeated until the
 *  claim guard refuses (attempts reaches maxAttempts). */
async function crashLoop(eventId: string, maxRounds = 15) {
  for (let i = 0; i < maxRounds; i++) {
    const claim = await claimOutboxEvent(prisma, {
      eventId,
      workerId: `crash-${i}`,
    });
    if (!claim) return { claims: i, lastClaim: null };
    await leaseExpired(eventId);
  }
  return { claims: maxRounds, lastClaim: null };
}

describe("S2b-3 crash-loop exhaustion", () => {
  it("repeated simulated worker crashes eventually produce FAILED via sweep", async () => {
    const biz = await createBusiness();
    const ticket = await createTicket(biz.id);
    const ev = await insertEvent(biz.id, ticket.id);

    const { claims } = await crashLoop(ev.id);
    expect(claims).toBe(10); // attempts 0→10; the 11th claim is refused

    // Event sits expired-PROCESSING at attempts=maxAttempts — invisible
    // to candidates, unclaimable, sweepable.
    expect(await claimOutboxEvent(prisma, { eventId: ev.id, workerId: "w" })).toBeNull();
    const swept = await sweepExhaustedOutboxEvents(100);
    expect(swept).toContain(ev.id);

    const row = await eventRow(ev.id);
    expect(row.status).toBe("FAILED");
    expect(row.processedAt).not.toBeNull();
    expect(row.attempts).toBe(10);
  });

  it("exhausted FAILED head releases the next event in sequence", async () => {
    const biz = await createBusiness();
    const ticket = await createTicket(biz.id);
    const head = await insertEvent(biz.id, ticket.id, { seq: 1 });
    const next = await insertEvent(biz.id, ticket.id, { seq: 2 });

    await crashLoop(head.id);
    await sweepExhaustedOutboxEvents(100);
    expect((await eventRow(head.id)).status).toBe("FAILED");

    // seq2 was never claimable while seq1 was non-terminal; now it is.
    const claim = await claimOutboxEvent(prisma, { eventId: next.id, workerId: "w" });
    expect(claim).not.toBeNull();
    const res = await processOutboxClaim(claim!);
    expect(res.outcome).toBe("DONE");
    expect((await eventRow(next.id)).status).toBe("DONE");
  });

  it("concurrent sweep and reclaim cannot both win", async () => {
    for (let round = 0; round < 3; round++) {
      const biz = await createBusiness();
      const ticket = await createTicket(biz.id);
      const ev = await insertEvent(biz.id, ticket.id, {
        status: "PROCESSING",
        attempts: 10,
        claimedBy: "dead-worker",
      });
      await leaseExpired(ev.id);

      const [swept, claim] = await Promise.all([
        sweepExhaustedOutboxEvents(100),
        claimOutboxEvent(prisma, { eventId: ev.id, workerId: "w-racer" }),
      ]);
      // Exactly one outcome: sweep fails it, or (never here) claim wins.
      expect(claim).toBeNull(); // attempts=maxAttempts → never claimable
      expect(swept).toContain(ev.id);
      expect((await eventRow(ev.id)).status).toBe("FAILED");
    }
  });

  it("event at attempts=maxAttempts cannot be reclaimed in any state", async () => {
    const biz = await createBusiness();
    const t1 = await createTicket(biz.id);
    const t2 = await createTicket(biz.id);

    // Expired PROCESSING at the boundary.
    const proc = await insertEvent(biz.id, t1.id, {
      status: "PROCESSING",
      attempts: 10,
      claimedBy: "dead",
    });
    await leaseExpired(proc.id);
    expect(await claimOutboxEvent(prisma, { eventId: proc.id, workerId: "w" })).toBeNull();
    expect((await outboxCandidates(50)).map((c) => c.id)).not.toContain(proc.id);

    // PENDING at the boundary.
    const pend = await insertEvent(biz.id, t2.id, { attempts: 10 });
    expect(await claimOutboxEvent(prisma, { eventId: pend.id, workerId: "w" })).toBeNull();
    expect((await outboxCandidates(50)).map((c) => c.id)).not.toContain(pend.id);

    // Sweep resolves both to FAILED.
    const swept = await sweepExhaustedOutboxEvents(100);
    expect(swept).toEqual(expect.arrayContaining([proc.id, pend.id]));
    expect((await eventRow(proc.id)).status).toBe("FAILED");
    expect((await eventRow(pend.id)).status).toBe("FAILED");
  });

  it("attempts=maxAttempts-1 is still claimable (boundary preserved)", async () => {
    const biz = await createBusiness();
    const ticket = await createTicket(biz.id);
    const ev = await insertEvent(biz.id, ticket.id, {
      status: "PROCESSING",
      attempts: 9,
      claimedBy: "dead",
    });
    await leaseExpired(ev.id);
    const claim = await claimOutboxEvent(prisma, { eventId: ev.id, workerId: "w" });
    expect(claim).not.toBeNull();
    expect(claim!.attempts).toBe(10); // final allowed attempt
    // Now exhausted: further reclaim refused until sweep.
    await leaseExpired(ev.id);
    expect(await claimOutboxEvent(prisma, { eventId: ev.id, workerId: "w2" })).toBeNull();
  });

  it("live-leased exhausted event is not swept while its owner may finish", async () => {
    const biz = await createBusiness();
    const ticket = await createTicket(biz.id);
    const ev = await insertEvent(biz.id, ticket.id, {
      status: "PROCESSING",
      attempts: 10,
      claimedBy: "live-worker",
      fencingToken: 10n,
    });
    // leaseUntil left NULL → `leaseUntil <= now()` is NULL → not swept.
    // Set a live lease explicitly via SQL.
    await prisma.$executeRaw`UPDATE "NotificationOutboxEvent"
      SET "leaseUntil" = now() + interval '5 minutes' WHERE "id"=${ev.id}`;

    const swept = await sweepExhaustedOutboxEvents(100);
    expect(swept).not.toContain(ev.id);
    expect((await eventRow(ev.id)).status).toBe("PROCESSING");
  });

  it("multiple events for one ticket process sequentially in a worker pass", async () => {
    const biz = await createBusiness();
    const ticket = await createTicket(biz.id);
    const events = await Promise.all(
      [1, 2, 3].map((seq) => insertEvent(biz.id, ticket.id, { seq }))
    );

    // Simulate a worker pass: repeatedly take the ticket's head candidate
    // and process it to completion.
    const processed: number[] = [];
    for (let i = 0; i < 3; i++) {
      const candidates = await outboxCandidates(50);
      const head = candidates.find((c) => c.ticketId === ticket.id);
      expect(head).toBeDefined();
      const claim = await claimOutboxEvent(prisma, {
        eventId: head!.id,
        workerId: "w-pass",
      });
      expect(claim).not.toBeNull();
      const res = await processOutboxClaim(claim!);
      expect(res.outcome).toBe("DONE");
      processed.push(head!.seq);
    }
    expect(processed).toEqual([1, 2, 3]);
    for (const ev of events) {
      expect((await eventRow(ev.id)).status).toBe("DONE");
    }
  });

  it("unexpected infrastructure exceptions propagate and leave claim state intact", async () => {
    const biz = await createBusiness();
    const ticket = await createTicket(biz.id);
    const ev = await insertEvent(biz.id, ticket.id);
    const claim = await claimOutboxEvent(prisma, { eventId: ev.id, workerId: "w" });
    expect(claim).not.toBeNull();

    // Simulate infrastructure failure: transaction fails AND the fenced
    // release update fails — the error must propagate (documented S2c
    // contract) rather than be silently swallowed.
    vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(
      new Error("connection reset")
    );
    vi.spyOn(prisma, "$queryRaw").mockRejectedValueOnce(
      new Error("db unreachable")
    );

    await expect(processOutboxClaim(claim!)).rejects.toThrow("db unreachable");

    // Claim state is uncorrupted: still PROCESSING under w's live lease.
    const row = await eventRow(ev.id);
    expect(row.status).toBe("PROCESSING");
    expect(row.claimedBy).toBe("w");
    expect(row.fencingToken).toBe(1n);

    // Recovery path intact: expire → reclaim → process → DONE.
    await leaseExpired(ev.id);
    const claim2 = await claimOutboxEvent(prisma, { eventId: ev.id, workerId: "w2" });
    expect(claim2!.fencingToken).toBe(2n);
    const res = await processOutboxClaim(claim2!);
    expect(res.outcome).toBe("DONE");
  });

  it("sweep does not overwrite an event finalized by a concurrent transaction (EPQ race)", async () => {
    const biz = await createBusiness();
    const ticket = await createTicket(biz.id);
    const ev = await insertEvent(biz.id, ticket.id, {
      status: "PROCESSING",
      attempts: 10,
      claimedBy: "w-final",
    });
    await leaseExpired(ev.id); // expired lease → sweep-eligible

    let markLocked!: () => void;
    const locked = new Promise<void>((r) => (markLocked = r));
    let releaseTx!: () => void;
    const gate = new Promise<void>((r) => (releaseTx = r));

    // txA: holds the row lock and writes DONE uncommitted — the same
    // shape as S2b-2's finalize-inside-processing-transaction.
    const txA = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE "NotificationOutboxEvent"
        SET "status"='DONE'::"OutboxStatus", "processedAt"=now()
        WHERE "id"=${ev.id}`;
      markLocked();
      await gate;
    });
    await locked;

    // txB: real sweep on a separate connection — must block on the row.
    let sweepSettled = false;
    const sweepP = sweepExhaustedOutboxEvents(100).then((r) => {
      sweepSettled = true;
      return r;
    });
    await sleep(300);
    expect(sweepSettled).toBe(false); // demonstrably blocked on row lock

    releaseTx();
    await txA;
    const finalized = await eventRow(ev.id);
    expect(finalized.status).toBe("DONE");
    const finalizedProcessedAt = finalized.processedAt!.getTime();

    const swept = await sweepP;
    expect(swept).toHaveLength(0); // EPQ re-check skipped the DONE row

    const after = await eventRow(ev.id);
    expect(after.status).toBe("DONE");
    // processedAt retains txA's finalization timestamp — not overwritten.
    expect(after.processedAt!.getTime()).toBe(finalizedProcessedAt);
  });

  it("sweep never overwrites terminal SUPPRESSED/FAILED/DONE states", async () => {
    const biz = await createBusiness();
    const ticket = await createTicket(biz.id);
    const terminals = await Promise.all(
      (["SUPPRESSED", "FAILED", "DONE"] as const).map((status, i) =>
        insertEvent(biz.id, ticket.id, {
          seq: i + 1,
          status,
          attempts: 10,
          claimedBy: "dead",
        })
      )
    );

    const swept = await sweepExhaustedOutboxEvents(100);
    for (const ev of terminals) {
      expect(swept).not.toContain(ev.id);
      expect((await eventRow(ev.id)).status).toBe(ev.status);
    }
  });

  it("sweep is bounded and idempotent", async () => {
    const biz = await createBusiness();
    const ticket = await createTicket(biz.id);
    const evs = await Promise.all(
      [1, 2, 3].map((seq) =>
        insertEvent(biz.id, ticket.id, {
          seq,
          status: seq === 1 ? "PROCESSING" : "PENDING",
          attempts: 10,
          claimedBy: seq === 1 ? "dead" : null,
        })
      )
    );
    await leaseExpired(evs[0]!.id);
    // seq2/seq3 PENDING attempts=10 → also sweep-eligible (defensive path).

    const first = await sweepExhaustedOutboxEvents(2);
    expect(first).toHaveLength(2); // bounded
    const second = await sweepExhaustedOutboxEvents(100);
    expect(second).toHaveLength(1); // remainder, idempotent
    const third = await sweepExhaustedOutboxEvents(100);
    expect(third).toHaveLength(0); // nothing left
    for (const ev of evs) {
      expect((await eventRow(ev.id)).status).toBe("FAILED");
    }
  });
});
