import { describe, it, expect, afterEach, afterAll } from "vitest";
import { prisma } from "../../src/lib/prisma";
import { claimOutboxEvent } from "../../src/workers/outbox-protocols";
import {
  processOutboxClaim,
  processOutboxClaimTx,
  releaseOutboxClaim,
  outboxRetryDelaySeconds,
} from "../../src/workers/outbox-processing";
import {
  trackCreatedUser,
  trackCreatedBusiness,
  cleanupTrackedRecords,
  disconnectPrisma,
} from "../helpers/db";

/**
 * Stage 7A S2b-2 — recipient resolution, lifecycle gate, idempotent
 * fan-out, fencing, retry/exhaustion tests.
 *
 * TIMESTAMP RULE: outbox lease/retry times are TIMESTAMP(3) written and
 * compared in SQL now() domain. Fixtures therefore set times via SQL
 * now()±interval — never Prisma JS Date params (see S2b-1 audit).
 */

const suffix = () => Math.random().toString(36).slice(2, 10);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const leaseExpired = (eventId: string) =>
  prisma.$executeRaw`UPDATE "NotificationOutboxEvent"
    SET "leaseUntil" = now() - interval '1 second' WHERE "id" = ${eventId}`;

afterEach(async () => {
  await cleanupTrackedRecords();
});

afterAll(async () => {
  await disconnectPrisma();
});

async function createBusiness() {
  const business = await prisma.business.create({
    data: { name: `Proc ${suffix()}`, slug: `proc-${suffix()}` },
  });
  trackCreatedBusiness(business.id);
  return business;
}

async function createUser() {
  const user = await prisma.user.create({
    data: {
      email: `u-${suffix()}@resolvex.test`,
      name: "Proc User",
      passwordHash: "x",
    },
  });
  trackCreatedUser(user.id);
  return user;
}

async function createMembership(
  businessId: string,
  role: "OWNER" | "AGENT",
  status: "ACTIVE" | "DEACTIVATED" = "ACTIVE"
) {
  const user = await createUser();
  const membership = await prisma.membership.create({
    data: { businessId, userId: user.id, role, status },
  });
  return { membership, user };
}

async function createCustomer(businessId: string) {
  return prisma.customer.create({
    data: {
      businessId,
      name: `Customer ${suffix()}`,
      email: `cust-${suffix()}@example.test`,
    },
  });
}

async function createTicket(
  businessId: string,
  customerId: string,
  assigneeId?: string
) {
  return prisma.ticket.create({
    data: {
      businessId,
      customerId,
      assigneeId: assigneeId ?? null,
      reference: `RX-P-${suffix()}`,
      subject: "Proc test",
      description: "Proc test",
    },
  });
}

interface EventOpts {
  seq?: number;
  type?:
    | "TICKET_CREATED"
    | "CUSTOMER_MESSAGE_CREATED"
    | "TICKET_ASSIGNMENT_CHANGED"
    | "TICKET_STATUS_CHANGED";
  payload?: Record<string, unknown>;
  status?: "PENDING" | "PROCESSING" | "DONE" | "SUPPRESSED" | "FAILED";
  attempts?: number;
  fencingToken?: bigint;
}

async function insertEvent(
  businessId: string,
  ticketId: string,
  opts: EventOpts = {}
) {
  return prisma.notificationOutboxEvent.create({
    data: {
      businessId,
      ticketId,
      type: opts.type ?? "TICKET_CREATED",
      seq: opts.seq ?? 1,
      payload: opts.payload ?? {},
      status: opts.status ?? "PENDING",
      attempts: opts.attempts ?? 0,
      fencingToken: opts.fencingToken ?? 0n,
    },
  });
}

async function claimAndProcess(eventId: string, workerId = "w") {
  const claim = await claimOutboxEvent(prisma, { eventId, workerId });
  if (!claim) throw new Error("expected claim to succeed");
  return processOutboxClaim(claim);
}

function notificationsFor(eventId: string) {
  return prisma.notification.findMany({
    where: { eventId },
    select: { userId: true, type: true, businessId: true, ticketId: true, readAt: true },
  });
}

// ---------------------------------------------------------------------------
// Recipient resolution
// ---------------------------------------------------------------------------

describe("S2b-2 recipient resolution", () => {
  it("TICKET_CREATED notifies ACTIVE owners + assigned ACTIVE agent, excludes actor", async () => {
    const biz = await createBusiness();
    const owner1 = await createMembership(biz.id, "OWNER"); // actor
    const owner2 = await createMembership(biz.id, "OWNER");
    const agent = await createMembership(biz.id, "AGENT");
    const deactivatedOwner = await createMembership(biz.id, "OWNER", "DEACTIVATED");
    const customer = await createCustomer(biz.id);
    const ticket = await createTicket(biz.id, customer.id, agent.membership.id);

    const ev = await insertEvent(biz.id, ticket.id, {
      type: "TICKET_CREATED",
      payload: {
        actorUserId: owner1.user.id,
        customerId: customer.id,
        assigneeMembershipId: agent.membership.id,
      },
    });
    const res = await claimAndProcess(ev.id);
    expect(res.outcome).toBe("DONE");

    const notes = await notificationsFor(ev.id);
    const userIds = notes.map((n) => n.userId).sort();
    expect(userIds).toEqual([owner2.user.id, agent.user.id].sort());
    expect(notes.every((n) => n.type === "TICKET_CREATED")).toBe(true);
    expect(notes.every((n) => n.businessId === biz.id && n.ticketId === ticket.id)).toBe(true);
    expect(userIds).not.toContain(deactivatedOwner.user.id);
    expect(userIds).not.toContain(owner1.user.id);
  });

  it("TICKET_CREATED public submission (actorUserId null, no assignee) notifies owners only", async () => {
    const biz = await createBusiness();
    const owner1 = await createMembership(biz.id, "OWNER");
    const owner2 = await createMembership(biz.id, "OWNER");
    const customer = await createCustomer(biz.id);
    const ticket = await createTicket(biz.id, customer.id);

    const ev = await insertEvent(biz.id, ticket.id, {
      type: "TICKET_CREATED",
      payload: {
        actorUserId: null,
        customerId: customer.id,
        assigneeMembershipId: null,
      },
    });
    const res = await claimAndProcess(ev.id);
    expect(res.outcome).toBe("DONE");
    const userIds = (await notificationsFor(ev.id)).map((n) => n.userId).sort();
    expect(userIds).toEqual([owner1.user.id, owner2.user.id].sort());
  });

  it("CUSTOMER_MESSAGE_CREATED notifies current assignee (processing-time) + owners", async () => {
    const biz = await createBusiness();
    const owner = await createMembership(biz.id, "OWNER");
    const agent = await createMembership(biz.id, "AGENT");
    const customer = await createCustomer(biz.id);
    // Event created while unassigned; agent assigned BEFORE processing —
    // processing-time assignee resolution must pick them up.
    const ticket = await createTicket(biz.id, customer.id);

    const ev = await insertEvent(biz.id, ticket.id, {
      type: "CUSTOMER_MESSAGE_CREATED",
      payload: { customerId: customer.id, messageId: `msg-${suffix()}` },
    });
    await prisma.ticket.update({
      where: { id: ticket.id },
      data: { assigneeId: agent.membership.id },
    });

    const res = await claimAndProcess(ev.id);
    expect(res.outcome).toBe("DONE");
    const notes = await notificationsFor(ev.id);
    expect(notes.map((n) => n.userId).sort()).toEqual(
      [owner.user.id, agent.user.id].sort()
    );
    expect(notes.every((n) => n.type === "CUSTOMER_REPLY")).toBe(true);
  });

  it("TICKET_ASSIGNMENT_CHANGED notifies previous+new agents and owners, excludes actor; deactivated previous excluded", async () => {
    const biz = await createBusiness();
    const owner = await createMembership(biz.id, "OWNER"); // actor
    const agentA = await createMembership(biz.id, "AGENT");
    const agentB = await createMembership(biz.id, "AGENT");
    const customer = await createCustomer(biz.id);
    const ticket = await createTicket(biz.id, customer.id, agentA.membership.id);

    const ev = await insertEvent(biz.id, ticket.id, {
      type: "TICKET_ASSIGNMENT_CHANGED",
      payload: {
        actorUserId: owner.user.id,
        fromAssigneeMembershipId: agentA.membership.id,
        toAssigneeMembershipId: agentB.membership.id,
      },
    });
    const res = await claimAndProcess(ev.id);
    expect(res.outcome).toBe("DONE");
    const notes = await notificationsFor(ev.id);
    expect(notes.map((n) => n.userId).sort()).toEqual(
      [agentA.user.id, agentB.user.id].sort() // owner excluded as actor
    );
    expect(notes.every((n) => n.type === "TICKET_ASSIGNED")).toBe(true);

    // Deactivated previous assignee is never notified.
    const biz2 = await createBusiness();
    const owner2 = await createMembership(biz2.id, "OWNER");
    const agentX = await createMembership(biz2.id, "AGENT", "DEACTIVATED");
    const agentY = await createMembership(biz2.id, "AGENT");
    const cust2 = await createCustomer(biz2.id);
    const t2 = await createTicket(biz2.id, cust2.id);
    const ev2 = await insertEvent(biz2.id, t2.id, {
      type: "TICKET_ASSIGNMENT_CHANGED",
      payload: {
        actorUserId: owner2.user.id,
        fromAssigneeMembershipId: agentX.membership.id,
        toAssigneeMembershipId: agentY.membership.id,
      },
    });
    await claimAndProcess(ev2.id);
    const ids2 = (await notificationsFor(ev2.id)).map((n) => n.userId);
    expect(ids2).toContain(agentY.user.id);
    expect(ids2).not.toContain(agentX.user.id);
    expect(ids2).not.toContain(owner2.user.id);
  });

  it("TICKET_ASSIGNMENT_CHANGED unassignment (to=null) notifies previous agent + owners", async () => {
    const biz = await createBusiness();
    const owner = await createMembership(biz.id, "OWNER");
    const agent = await createMembership(biz.id, "AGENT");
    const customer = await createCustomer(biz.id);
    const ticket = await createTicket(biz.id, customer.id, agent.membership.id);

    const ev = await insertEvent(biz.id, ticket.id, {
      type: "TICKET_ASSIGNMENT_CHANGED",
      payload: {
        actorUserId: owner.user.id,
        fromAssigneeMembershipId: agent.membership.id,
        toAssigneeMembershipId: null,
      },
    });
    await claimAndProcess(ev.id);
    const ids = (await notificationsFor(ev.id)).map((n) => n.userId).sort();
    // owner is actor → excluded; only previous agent remains.
    expect(ids).toEqual([agent.user.id]);
  });

  it("TICKET_STATUS_CHANGED notifies current assignee + owners, excludes actor", async () => {
    const biz = await createBusiness();
    const owner = await createMembership(biz.id, "OWNER"); // actor
    const owner2 = await createMembership(biz.id, "OWNER");
    const agent = await createMembership(biz.id, "AGENT");
    const customer = await createCustomer(biz.id);
    const ticket = await createTicket(biz.id, customer.id, agent.membership.id);

    const ev = await insertEvent(biz.id, ticket.id, {
      type: "TICKET_STATUS_CHANGED",
      payload: { actorUserId: owner.user.id, from: "OPEN", to: "RESOLVED" },
    });
    const res = await claimAndProcess(ev.id);
    expect(res.outcome).toBe("DONE");
    const notes = await notificationsFor(ev.id);
    expect(notes.map((n) => n.userId).sort()).toEqual(
      [owner2.user.id, agent.user.id].sort()
    );
    expect(notes.every((n) => n.type === "TICKET_STATUS_CHANGED")).toBe(true);
  });

  it("never notifies memberships from another business", async () => {
    const biz = await createBusiness();
    const bizOther = await createBusiness();
    const owner = await createMembership(biz.id, "OWNER");
    const foreignOwner = await createMembership(bizOther.id, "OWNER");
    const foreignAgent = await createMembership(bizOther.id, "AGENT");
    const customer = await createCustomer(biz.id);
    const ticket = await createTicket(biz.id, customer.id);

    // Payload tries to smuggle foreign membership ids — business-scoped
    // resolution must reject them.
    const ev = await insertEvent(biz.id, ticket.id, {
      type: "TICKET_ASSIGNMENT_CHANGED",
      payload: {
        actorUserId: owner.user.id,
        fromAssigneeMembershipId: foreignAgent.membership.id,
        toAssigneeMembershipId: null,
      },
    });
    await claimAndProcess(ev.id);
    const ids = (await notificationsFor(ev.id)).map((n) => n.userId);
    expect(ids).not.toContain(foreignOwner.user.id);
    expect(ids).not.toContain(foreignAgent.user.id);
    expect(ids).toEqual([]); // sole owner was the actor → zero recipients
  });
});

// ---------------------------------------------------------------------------
// Business lifecycle gate
// ---------------------------------------------------------------------------

describe("S2b-2 business lifecycle gate", () => {
  async function setupActiveEvent() {
    const biz = await createBusiness();
    const owner = await createMembership(biz.id, "OWNER"); // actor
    await createMembership(biz.id, "OWNER"); // non-actor recipient
    const customer = await createCustomer(biz.id);
    const ticket = await createTicket(biz.id, customer.id);
    const ev = await insertEvent(biz.id, ticket.id, {
      type: "TICKET_CREATED",
      payload: {
        actorUserId: owner.user.id,
        customerId: customer.id,
        assigneeMembershipId: null,
      },
    });
    const claim = await claimOutboxEvent(prisma, { eventId: ev.id, workerId: "w" });
    return { biz, owner, ev, claim: claim! };
  }

  it("isActive=false → SUPPRESSED with zero notifications", async () => {
    const { biz, ev, claim } = await setupActiveEvent();
    await prisma.business.update({ where: { id: biz.id }, data: { isActive: false } });
    const res = await processOutboxClaim(claim);
    expect(res.outcome).toBe("SUPPRESSED");
    expect(await notificationsFor(ev.id)).toHaveLength(0);
    const row = await prisma.notificationOutboxEvent.findUniqueOrThrow({ where: { id: ev.id } });
    expect(row.status).toBe("SUPPRESSED");
    expect(row.processedAt).not.toBeNull();
  });

  it.each(["DELETING", "DELETED"] as const)(
    "lifecycleState=%s → SUPPRESSED with zero notifications",
    async (state) => {
      const { biz, ev, claim } = await setupActiveEvent();
      await prisma.business.update({
        where: { id: biz.id },
        data: { lifecycleState: state },
      });
      const res = await processOutboxClaim(claim);
      expect(res.outcome).toBe("SUPPRESSED");
      expect(await notificationsFor(ev.id)).toHaveLength(0);
    }
  );

  it("deactivation committed first → processing sees inactive and suppresses", async () => {
    const { biz, ev, claim } = await setupActiveEvent();

    let markLocked!: () => void;
    const locked = new Promise<void>((r) => (markLocked = r));
    let releaseGate!: () => void;
    const gate = new Promise<void>((r) => (releaseGate = r));

    // Deactivation transaction: row lock + flag flip, held open.
    const dtx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE "Business" SET "isActive"=false WHERE "id"=${biz.id}`;
      markLocked();
      await gate;
    });
    await locked; // deactivation holds the Business row lock

    let settled = false;
    const proc = processOutboxClaim(claim).then((r) => {
      settled = true;
      return r;
    });
    await sleep(300);
    expect(settled).toBe(false); // blocked on the Business row lock

    releaseGate();
    await dtx;
    const res = await proc;
    expect(res.outcome).toBe("SUPPRESSED");
    expect(await notificationsFor(ev.id)).toHaveLength(0);
    const row = await prisma.notificationOutboxEvent.findUniqueOrThrow({ where: { id: ev.id } });
    expect(row.status).toBe("SUPPRESSED");
  });

  it("worker holding the Business lock completes before deactivation commits", async () => {
    const { biz, ev, claim } = await setupActiveEvent();

    let markProcessed!: () => void;
    const processed = new Promise<void>((r) => (markProcessed = r));
    let releaseTx!: () => void;
    const gate = new Promise<void>((r) => (releaseTx = r));

    // Worker transaction: full processing inside one tx, held open
    // after fan-out but before commit.
    const wtx = prisma.$transaction(async (tx) => {
      const res = await processOutboxClaimTx(tx, claim);
      markProcessed();
      await gate;
      return res;
    });
    await processed;

    // Deactivation attempt must block on the Business row lock.
    let deactSettled = false;
    const dtx = prisma
      .$transaction((tx) =>
        tx.business.update({ where: { id: biz.id }, data: { isActive: false } })
      )
      .then((r) => {
        deactSettled = true;
        return r;
      });
    await sleep(300);
    expect(deactSettled).toBe(false);

    releaseTx();
    const [res] = await Promise.all([wtx, dtx]);
    expect(res.outcome).toBe("DONE");
    // Notifications committed before deactivation could proceed.
    expect(await notificationsFor(ev.id)).not.toHaveLength(0);
    const row = await prisma.notificationOutboxEvent.findUniqueOrThrow({ where: { id: ev.id } });
    expect(row.status).toBe("DONE");
  });

  it("SUPPRESSED events stay terminal after reactivation and are never replayed", async () => {
    const { biz, ev, claim } = await setupActiveEvent();
    await prisma.business.update({ where: { id: biz.id }, data: { isActive: false } });
    const res = await processOutboxClaim(claim);
    expect(res.outcome).toBe("SUPPRESSED");

    await prisma.business.update({ where: { id: biz.id }, data: { isActive: true } });

    // Event is terminal: cannot be claimed or processed again.
    expect(await claimOutboxEvent(prisma, { eventId: ev.id, workerId: "w2" })).toBeNull();
    const row = await prisma.notificationOutboxEvent.findUniqueOrThrow({ where: { id: ev.id } });
    expect(row.status).toBe("SUPPRESSED");
    expect(await notificationsFor(ev.id)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Fencing and idempotency
// ---------------------------------------------------------------------------

describe("S2b-2 fencing and idempotency", () => {
  it("stale claimant cannot persist notifications or finalize", async () => {
    const biz = await createBusiness();
    const owner = await createMembership(biz.id, "OWNER");
    const customer = await createCustomer(biz.id);
    const ticket = await createTicket(biz.id, customer.id);
    const ev = await insertEvent(biz.id, ticket.id, {
      type: "TICKET_CREATED",
      payload: {
        actorUserId: null,
        customerId: customer.id,
        assigneeMembershipId: null,
      },
    });

    const stale = await claimOutboxEvent(prisma, { eventId: ev.id, workerId: "w-stale" });
    await leaseExpired(ev.id);
    const fresh = await claimOutboxEvent(prisma, { eventId: ev.id, workerId: "w-fresh" });
    expect(fresh!.fencingToken).toBe(stale!.fencingToken + 1n);

    const res = await processOutboxClaim(stale!);
    expect(res.outcome).toBe("LOST_OWNERSHIP");
    expect(await notificationsFor(ev.id)).toHaveLength(0);
    const row = await prisma.notificationOutboxEvent.findUniqueOrThrow({ where: { id: ev.id } });
    expect(row.status).toBe("PROCESSING"); // still owned by w-fresh
    expect(row.fencingToken).toBe(fresh!.fencingToken);
  });

  it("partial prior fan-out: existing notifications kept, only missing recipients created", async () => {
    const biz = await createBusiness();
    const owner1 = await createMembership(biz.id, "OWNER");
    const owner2 = await createMembership(biz.id, "OWNER");
    const customer = await createCustomer(biz.id);
    const ticket = await createTicket(biz.id, customer.id);
    const ev = await insertEvent(biz.id, ticket.id, {
      type: "TICKET_CREATED",
      payload: {
        actorUserId: null,
        customerId: customer.id,
        assigneeMembershipId: null,
      },
    });

    // Simulate a prior partial fan-out: owner1 already has a notification
    // (with readAt set — must be preserved untouched).
    const readAt = new Date("2027-01-01T00:00:00Z");
    await prisma.notification.create({
      data: {
        businessId: biz.id,
        userId: owner1.user.id,
        ticketId: ticket.id,
        type: "TICKET_CREATED",
        eventId: ev.id,
        readAt,
      },
    });

    const res = await claimAndProcess(ev.id);
    expect(res.outcome).toBe("DONE");

    const notes = await notificationsFor(ev.id);
    expect(notes).toHaveLength(2); // owner1 (pre-existing) + owner2 (new)
    const pre = notes.find((n) => n.userId === owner1.user.id)!;
    expect(pre.readAt?.getTime()).toBe(readAt.getTime()); // untouched
    expect(notes.filter((n) => n.userId === owner2.user.id)).toHaveLength(1);
  });

  it("notification inserts and event finalization roll back together", async () => {
    const biz = await createBusiness();
    const owner = await createMembership(biz.id, "OWNER");
    const customer = await createCustomer(biz.id);
    const ticket = await createTicket(biz.id, customer.id);
    const ev = await insertEvent(biz.id, ticket.id, {
      type: "TICKET_CREATED",
      payload: {
        actorUserId: null,
        customerId: customer.id,
        assigneeMembershipId: null,
      },
    });
    const claim = await claimOutboxEvent(prisma, { eventId: ev.id, workerId: "w" });

    await expect(
      prisma.$transaction(async (tx) => {
        const res = await processOutboxClaimTx(tx, claim!);
        expect(res.outcome).toBe("DONE");
        throw new Error("simulated post-processing crash");
      })
    ).rejects.toThrow("simulated post-processing crash");

    // Everything rolled back: no notifications, event still PROCESSING.
    expect(await notificationsFor(ev.id)).toHaveLength(0);
    const row = await prisma.notificationOutboxEvent.findUniqueOrThrow({ where: { id: ev.id } });
    expect(row.status).toBe("PROCESSING");
    expect(row.claimedBy).toBe("w");

    // After lease expiry the event is reclaimable and processes cleanly.
    await leaseExpired(ev.id);
    const res = await claimAndProcess(ev.id, "w2");
    expect(res.outcome).toBe("DONE");
    expect(await notificationsFor(ev.id)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Retry and exhaustion
// ---------------------------------------------------------------------------

describe("S2b-2 retry and exhaustion", () => {
  async function claimedEvent(attempts = 0) {
    const biz = await createBusiness();
    const owner = await createMembership(biz.id, "OWNER");
    const customer = await createCustomer(biz.id);
    const ticket = await createTicket(biz.id, customer.id);
    const ev = await insertEvent(biz.id, ticket.id, {
      type: "TICKET_CREATED",
      payload: {
        actorUserId: owner.user.id,
        customerId: customer.id,
        assigneeMembershipId: null,
      },
      attempts,
    });
    const claim = await claimOutboxEvent(prisma, { eventId: ev.id, workerId: "w" });
    return { biz, owner, ev, claim: claim! };
  }

  it("transient failure releases claim to PENDING with SQL-time backoff", async () => {
    const { ev, claim } = await claimedEvent();
    const outcome = await releaseOutboxClaim(prisma, claim);
    expect(outcome).toBe("RETRY");

    const row = await prisma.notificationOutboxEvent.findUniqueOrThrow({ where: { id: ev.id } });
    expect(row.status).toBe("PENDING");
    expect(row.claimedBy).toBeNull();
    expect(row.leaseUntil).toBeNull();

    // nextAttemptAt is ~30s*jitter in the future — verified in SQL domain.
    const check = await prisma.$queryRaw<{ ok: boolean }[]>`
      SELECT ("nextAttemptAt" > now()
              AND "nextAttemptAt" <= now() + interval '45 seconds') AS ok
      FROM "NotificationOutboxEvent" WHERE "id"=${ev.id}`;
    expect(check[0]!.ok).toBe(true);

    // Not claimable until due.
    expect(await claimOutboxEvent(prisma, { eventId: ev.id, workerId: "w2" })).toBeNull();
  });

  it("attempts exhaustion marks FAILED with processedAt, terminal and non-blocking", async () => {
    const biz = await createBusiness();
    const owner = await createMembership(biz.id, "OWNER");
    const customer = await createCustomer(biz.id);
    const t1 = await createTicket(biz.id, customer.id);
    const t2 = await createTicket(biz.id, customer.id);

    // seq1 will exhaust (attempts=9 → claim makes 10 = maxAttempts).
    const ev1 = await insertEvent(biz.id, t1.id, {
      seq: 1,
      type: "TICKET_CREATED",
      payload: {
        actorUserId: owner.user.id,
        customerId: customer.id,
        assigneeMembershipId: null,
      },
      attempts: 9,
    });
    const claim1 = await claimOutboxEvent(prisma, { eventId: ev1.id, workerId: "w" });
    expect(claim1!.attempts).toBe(10);
    const outcome = await releaseOutboxClaim(prisma, claim1!);
    expect(outcome).toBe("FAILED");

    const row = await prisma.notificationOutboxEvent.findUniqueOrThrow({ where: { id: ev1.id } });
    expect(row.status).toBe("FAILED");
    expect(row.processedAt).not.toBeNull();

    // FAILED head does not block the next event on the same ticket.
    const ev2 = await insertEvent(biz.id, t1.id, {
      seq: 2,
      type: "TICKET_CREATED",
      payload: {
        actorUserId: null,
        customerId: customer.id,
        assigneeMembershipId: null,
      },
    });
    const res = await claimAndProcess(ev2.id);
    expect(res.outcome).toBe("DONE");
    expect(t2.id).toBeTruthy();
  });

  it("deterministic malformed payload → FAILED immediately, no retry scheduled", async () => {
    const biz = await createBusiness();
    const owner = await createMembership(biz.id, "OWNER");
    const customer = await createCustomer(biz.id);
    const ticket = await createTicket(biz.id, customer.id);
    const ev = await insertEvent(biz.id, ticket.id, {
      type: "TICKET_CREATED",
      payload: {}, // missing required fields
    });

    const res = await claimAndProcess(ev.id);
    expect(res.outcome).toBe("FAILED");
    if (res.outcome === "FAILED") expect(res.cause).toBe("DETERMINISTIC");

    const row = await prisma.notificationOutboxEvent.findUniqueOrThrow({ where: { id: ev.id } });
    expect(row.status).toBe("FAILED");
    expect(row.attempts).toBe(1); // single claim, no retry loop
    expect(row.processedAt).not.toBeNull();

    // nextAttemptAt stays null — never rescheduled.
    const na = await prisma.$queryRaw<{ isNull: boolean }[]>`
      SELECT ("nextAttemptAt" IS NULL) AS "isNull"
      FROM "NotificationOutboxEvent" WHERE "id"=${ev.id}`;
    expect(na[0]!.isNull).toBe(true);
    expect(owner.user.id).toBeTruthy();
  });

  it("reprocessing an already-finalized event is LOST_OWNERSHIP with no duplicates", async () => {
    const biz = await createBusiness();
    const owner = await createMembership(biz.id, "OWNER");
    const customer = await createCustomer(biz.id);
    const ticket = await createTicket(biz.id, customer.id);
    const ev = await insertEvent(biz.id, ticket.id, {
      type: "TICKET_CREATED",
      payload: {
        actorUserId: null,
        customerId: customer.id,
        assigneeMembershipId: null,
      },
    });
    const claim = await claimOutboxEvent(prisma, { eventId: ev.id, workerId: "w" });
    const first = await processOutboxClaim(claim!);
    expect(first.outcome).toBe("DONE");

    // Same claim object replayed (e.g. duplicate delivery to worker):
    // claim validation sees status=DONE → lost ownership, zero writes.
    const second = await processOutboxClaim(claim!);
    expect(second.outcome).toBe("LOST_OWNERSHIP");
    expect(await notificationsFor(ev.id)).toHaveLength(1);
    expect(owner.user.id).toBeTruthy();
  });

  it("retry delay grows with attempts and stays bounded", () => {
    // Deterministic bounds check on the policy function (jitter range).
    for (const a of [1, 2, 3, 5, 10]) {
      for (let i = 0; i < 20; i++) {
        const d = outboxRetryDelaySeconds(a);
        const base = Math.min(30 * 2 ** Math.max(0, a - 1), 900);
        expect(d).toBeGreaterThanOrEqual(base * 0.75);
        expect(d).toBeLessThanOrEqual(base * 1.25);
      }
    }
    // Cap: attempt 10 → base 900s regardless of exponent.
    expect(outboxRetryDelaySeconds(10)).toBeLessThanOrEqual(900 * 1.25);
  });
});
