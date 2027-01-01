import { describe, it, expect, afterEach, afterAll } from "vitest";
import { prisma } from "../../src/lib/prisma";
import {
  OutboxWorkerRuntime,
  defaultOutboxIo,
  type OutboxWorkerConfig,
  type OutboxWorkerIo,
} from "../../src/workers/outbox-runtime";
import type { OutboxProcessResult } from "../../src/workers/outbox-processing";
import {
  trackCreatedUser,
  trackCreatedBusiness,
  cleanupTrackedRecords,
  disconnectPrisma,
} from "../helpers/db";

/**
 * Phase 7A S2c — outbox worker runtime integration tests (real
 * PostgreSQL, resolvex_test). Proves multi-worker exactly-once
 * processing, per-ticket sequential ordering, graceful shutdown drain,
 * deadline-expiry lease recovery, and in-loop exhaustion sweep.
 * Timestamp fixtures use SQL now()±interval only (S2b-1 audit rule).
 */

const suffix = () => Math.random().toString(36).slice(2, 10);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const workerIds: string[] = [];

function workerConfig(workerId: string, over?: Partial<OutboxWorkerConfig>) {
  workerIds.push(workerId);
  return {
    pollIntervalMs: 10,
    claimBatch: 20,
    maxConcurrent: 4,
    drainTimeoutMs: 2_000,
    workerHeartbeatMs: 60_000,
    workerId,
    ...over,
  } satisfies OutboxWorkerConfig;
}

function runtime(
  workerId: string,
  opts?: {
    config?: Partial<OutboxWorkerConfig>;
    io?: OutboxWorkerIo;
    disconnect?: () => Promise<void>;
  }
) {
  return OutboxWorkerRuntime.create({
    config: workerConfig(workerId, opts?.config),
    io: opts?.io,
    disconnect: opts?.disconnect,
  });
}

const leaseExpired = (eventId: string) =>
  prisma.$executeRaw`UPDATE "NotificationOutboxEvent"
    SET "leaseUntil" = now() - interval '1 second' WHERE "id" = ${eventId}`;

async function waitFor(cond: () => Promise<boolean>, timeoutMs = 8_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await cond()) return;
    await sleep(20);
  }
  throw new Error("waitFor timeout");
}

afterEach(async () => {
  const ids = workerIds.splice(0);
  if (ids.length > 0) {
    await prisma.workerHeartbeat.deleteMany({ where: { workerId: { in: ids } } });
  }
  await cleanupTrackedRecords();
});

afterAll(async () => {
  await disconnectPrisma();
});

async function createBusiness() {
  const business = await prisma.business.create({
    data: { name: `OutboxW ${suffix()}`, slug: `outboxw-${suffix()}` },
  });
  trackCreatedBusiness(business.id);
  return business;
}

async function createOwner(businessId: string) {
  const user = await prisma.user.create({
    data: {
      email: `owner-${suffix()}@resolvex.test`,
      name: "Owner",
      passwordHash: "x",
    },
  });
  trackCreatedUser(user.id);
  const membership = await prisma.membership.create({
    data: { businessId, userId: user.id, role: "OWNER", status: "ACTIVE" },
  });
  return { membership, user };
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
      reference: `RX-W-${suffix()}`,
      subject: "Worker test",
      description: "Worker test",
    },
  });
}

const CREATED_PAYLOAD = () => ({
  actorUserId: null,
  assigneeMembershipId: null,
});

async function insertEvent(
  businessId: string,
  ticketId: string,
  opts: {
    seq?: number;
    status?: "PENDING" | "PROCESSING";
    attempts?: number;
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
    },
  });
}

function eventStatuses(businessId: string) {
  return prisma.notificationOutboxEvent.findMany({
    where: { businessId },
    select: { id: true, status: true },
  });
}

function notificationsFor(eventId: string) {
  return prisma.notification.findMany({ where: { eventId } });
}

describe("multi-worker pool processing", () => {
  it("two workers process a shared pool exactly once", async () => {
    const biz = await createBusiness();
    await createOwner(biz.id);
    const t1 = await createTicket(biz.id);
    const t2 = await createTicket(biz.id);
    const e1 = await insertEvent(biz.id, t1.id, { seq: 1 });
    const e2 = await insertEvent(biz.id, t1.id, { seq: 2 });
    const e3 = await insertEvent(biz.id, t2.id, { seq: 1 });

    const w1 = `ow1-${suffix()}`;
    const w2 = `ow2-${suffix()}`;
    const rt1 = runtime(w1);
    const rt2 = runtime(w2);

    await waitFor(async () => {
      await rt1.pollCycle();
      await rt2.pollCycle();
      const evs = await eventStatuses(biz.id);
      return evs.length === 3 && evs.every((e) => e.status === "DONE");
    });

    // Exactly-once: single claim per event, single notification per
    // event/recipient (one ACTIVE owner).
    const events = await prisma.notificationOutboxEvent.findMany({
      where: { businessId: biz.id },
    });
    for (const e of events) {
      expect(e.attempts).toBe(1);
      expect(e.fencingToken).toBe(1n);
      expect([w1, w2]).toContain(e.claimedBy);
      expect(await notificationsFor(e.id)).toHaveLength(1);
    }
    expect(await notificationsFor(e1.id)).toHaveLength(1);
    expect(await notificationsFor(e2.id)).toHaveLength(1);
    expect(await notificationsFor(e3.id)).toHaveLength(1);

    // Idempotent: further cycles create nothing new.
    await rt1.pollCycle();
    await rt2.pollCycle();
    const total = await prisma.notification.count({
      where: { businessId: biz.id },
    });
    expect(total).toBe(3);

    await rt1.shutdown();
    await rt2.shutdown();
  });
});

describe("per-ticket sequential processing", () => {
  it("processes same-ticket events strictly in seq order", async () => {
    const biz = await createBusiness();
    await createOwner(biz.id);
    const ticket = await createTicket(biz.id);
    const evs = [
      await insertEvent(biz.id, ticket.id, { seq: 1 }),
      await insertEvent(biz.id, ticket.id, { seq: 2 }),
      await insertEvent(biz.id, ticket.id, { seq: 3 }),
    ];

    const completed: number[] = [];
    const w = `seq-${suffix()}`;
    const baseIo = defaultOutboxIo(w);
    const io: OutboxWorkerIo = {
      ...baseIo,
      process: async (claim) => {
        const result = await baseIo.process(claim);
        completed.push(claim.seq);
        return result;
      },
    };
    const rt = runtime(w, { io, config: { maxConcurrent: 4 } });

    await waitFor(async () => {
      await rt.pollCycle();
      const rows = await eventStatuses(biz.id);
      return rows.length === 3 && rows.every((r) => r.status === "DONE");
    });

    // Head-of-line ⇒ seqs complete in order despite maxConcurrent=4.
    expect(completed).toEqual([1, 2, 3]);
    for (const e of evs) {
      expect(await notificationsFor(e.id)).toHaveLength(1);
    }
    await rt.shutdown();
  });
});

describe("graceful shutdown", () => {
  it("drains in-flight processing before disconnecting", async () => {
    const biz = await createBusiness();
    await createOwner(biz.id);
    // 4 events across 2 tickets — all dispatched in one cycle.
    const t1 = await createTicket(biz.id);
    const t2 = await createTicket(biz.id);
    for (const [t, seqs] of [
      [t1, [1, 2]],
      [t2, [1, 2]],
    ] as const) {
      // Only seq 1 is head-of-line eligible; insert seq 2 anyway — it
      // becomes eligible after seq 1 finalizes.
      for (const seq of seqs) {
        await insertEvent(biz.id, t.id, { seq });
      }
    }

    // Gate real processing so ops are demonstrably in flight.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const w = `sd-${suffix()}`;
    const baseIo = defaultOutboxIo(w);
    const io: OutboxWorkerIo = {
      ...baseIo,
      process: async (claim): Promise<OutboxProcessResult> => {
        await gate;
        return baseIo.process(claim);
      },
    };
    let disconnected = false;
    const rt = runtime(w, {
      io,
      config: { drainTimeoutMs: 5_000 },
      disconnect: async () => {
        disconnected = true;
        await prisma.$disconnect();
      },
    });
    await rt.start();

    // Wait until the two head events are claimed and parked in process.
    await waitFor(async () => {
      const rows = await prisma.notificationOutboxEvent.findMany({
        where: { businessId: biz.id, status: "PROCESSING" },
      });
      return rows.length === 2;
    });

    const shutdownDone = rt.shutdown();
    release(); // let gated processing complete during drain
    await shutdownDone;

    expect(disconnected).toBe(true);
    // Both seq-1 heads finalized DONE during drain; the seq-2 events
    // were never claimed post-shutdown (PENDING — recovered later via
    // head-of-line on a subsequent worker run).
    const rows = await prisma.notificationOutboxEvent.findMany({
      where: { businessId: biz.id },
    });
    expect(rows).toHaveLength(4);
    expect(rows.filter((r) => r.seq === 1).every((r) => r.status === "DONE"))
      .toBe(true);
    expect(rows.filter((r) => r.seq === 2).every((r) => r.status === "PENDING"))
      .toBe(true);
  });
});

describe("deadline-expiry recovery", () => {
  it("expired claim is reclaimed by another worker after drain deadline", async () => {
    const biz = await createBusiness();
    await createOwner(biz.id);
    const ticket = await createTicket(biz.id);
    const ev = await insertEvent(biz.id, ticket.id, { seq: 1 });

    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const w1 = `dd1-${suffix()}`;
    const baseIo1 = defaultOutboxIo(w1);
    const io1: OutboxWorkerIo = {
      ...baseIo1,
      process: async (claim): Promise<OutboxProcessResult> => {
        await gate;
        return baseIo1.process(claim);
      },
    };
    const rt1 = runtime(w1, {
      io: io1,
      config: { drainTimeoutMs: 30 },
    });

    await rt1.pollCycle();
    await waitFor(async () => {
      const row = await prisma.notificationOutboxEvent.findUnique({
        where: { id: ev.id },
        select: { status: true },
      });
      return row?.status === "PROCESSING";
    });

    // Shutdown hits the drain deadline with the op still gated.
    await rt1.shutdown();

    // Lease expires; a second worker reclaims (fencingToken++, attempts=2)
    // and completes the event.
    await leaseExpired(ev.id);
    const w2 = `dd2-${suffix()}`;
    const rt2 = runtime(w2);
    await waitFor(async () => {
      await rt2.pollCycle();
      const row = await prisma.notificationOutboxEvent.findUnique({
        where: { id: ev.id },
        select: { status: true },
      });
      return row?.status === "DONE";
    });

    // Now release the stale worker's gated process — it must lose
    // ownership and create no duplicate notification.
    release();
    await sleep(100);

    const final = await prisma.notificationOutboxEvent.findUnique({
      where: { id: ev.id },
    });
    expect(final?.status).toBe("DONE");
    expect(final?.attempts).toBe(2);
    expect(final?.fencingToken).toBe(2n);
    expect(await notificationsFor(ev.id)).toHaveLength(1);

    await rt2.shutdown();
  });
});

describe("in-loop exhaustion sweep", () => {
  it("sweeps an exhausted head to FAILED and releases its successor", async () => {
    const biz = await createBusiness();
    await createOwner(biz.id);
    const ticket = await createTicket(biz.id);
    // seq1 exhausted (attempts = maxAttempts = 10), seq2 pending.
    const e1 = await insertEvent(biz.id, ticket.id, {
      seq: 1,
      attempts: 10,
    });
    const e2 = await insertEvent(biz.id, ticket.id, { seq: 2 });

    const w = `ex-${suffix()}`;
    const rt = runtime(w);
    await waitFor(async () => {
      await rt.pollCycle();
      const rows = await prisma.notificationOutboxEvent.findMany({
        where: { businessId: biz.id },
      });
      return rows.every((r) => ["DONE", "FAILED"].includes(r.status));
    });

    const r1 = await prisma.notificationOutboxEvent.findUnique({
      where: { id: e1.id },
    });
    const r2 = await prisma.notificationOutboxEvent.findUnique({
      where: { id: e2.id },
    });
    expect(r1?.status).toBe("FAILED");
    expect(r1?.processedAt).not.toBeNull();
    expect(r2?.status).toBe("DONE");
    expect(await notificationsFor(e1.id)).toHaveLength(0);
    expect(await notificationsFor(e2.id)).toHaveLength(1);

    await rt.shutdown();
  });
});
