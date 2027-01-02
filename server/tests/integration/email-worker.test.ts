import { describe, it, expect, afterEach, afterAll } from "vitest";
import { prisma } from "../../src/lib/prisma";
import {
  EmailWorkerRuntime,
  defaultEmailIo,
  resolveEmailWorkerDeps,
  type EmailWorkerConfig,
  type EmailWorkerIo,
} from "../../src/workers/email-runtime";
import type { EmailProcessResult } from "../../src/workers/email-processing";
import {
  trackCreatedBusiness,
  cleanupTrackedRecords,
  disconnectPrisma,
} from "../helpers/db";

/**
 * Phase 7A S3b — email worker runtime integration tests (real
 * PostgreSQL, resolvex_test). Proves multi-worker exactly-once
 * processing, head-of-line ordering, graceful shutdown drain,
 * deadline-expiry lease recovery, and in-loop exhaustion sweep.
 * Deliveries use bare recipientEmail (no entity recipient) so the
 * verification gate passes; timestamp fixtures use SQL now()±interval.
 */

const suffix = () => Math.random().toString(36).slice(2, 10);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const workerIds: string[] = [];

function workerConfig(workerId: string, over?: Partial<EmailWorkerConfig>) {
  workerIds.push(workerId);
  return {
    pollIntervalMs: 10,
    claimBatch: 20,
    maxConcurrent: 4,
    drainTimeoutMs: 2_000,
    workerHeartbeatMs: 60_000,
    workerId,
    ...over,
  } satisfies EmailWorkerConfig;
}

function runtime(
  workerId: string,
  opts?: {
    config?: Partial<EmailWorkerConfig>;
    io?: EmailWorkerIo;
    disconnect?: () => Promise<void>;
  }
) {
  return EmailWorkerRuntime.create({
    config: workerConfig(workerId, opts?.config),
    io: opts?.io,
    disconnect: opts?.disconnect,
  });
}

const leaseExpired = (deliveryId: string) =>
  prisma.$executeRaw`UPDATE "EmailDelivery"
    SET "leaseUntil" = now() - interval '1 second' WHERE "id" = ${deliveryId}`;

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

async function insertDelivery(opts: { orderingKey?: string } = {}) {
  return prisma.emailDelivery.create({
    data: {
      idempotencyKey: `w-${suffix()}-${suffix()}`,
      kind: "STAFF_TICKET_CREATED",
      recipientEmail: `to-${suffix()}@example.test`,
      templateId: "test-fixture-notification",
      templateVersion: "v1",
      templateData: { heading: "Worker", body: "Body" },
      orderingKey: opts.orderingKey ?? null,
    },
  });
}

describe("multi-worker pool processing", () => {
  it("two workers process a shared pool exactly once", async () => {
    const deps = resolveEmailWorkerDeps(); // env.test ⇒ fake provider
    const d1 = await insertDelivery();
    const d2 = await insertDelivery();
    const d3 = await insertDelivery();

    const w1 = `ew1-${suffix()}`;
    const w2 = `ew2-${suffix()}`;
    const rt1 = runtime(w1, { io: defaultEmailIo(w1, deps) });
    const rt2 = runtime(w2, { io: defaultEmailIo(w2, deps) });

    await waitFor(async () => {
      await rt1.pollCycle();
      await rt2.pollCycle();
      const rows = await prisma.emailDelivery.findMany({
        where: { id: { in: [d1.id, d2.id, d3.id] } },
      });
      return rows.every((r) => r.status === "SENT");
    });

    for (const d of [d1, d2, d3]) {
      const row = await prisma.emailDelivery.findUniqueOrThrow({
        where: { id: d.id },
      });
      expect(row.attempts).toBe(1);
      expect(row.fencingToken).toBe(1n);
      expect(row.sentAt).not.toBeNull();
      expect(row.providerMessageId).toMatch(/^fake-/);
      const attempts = await prisma.emailDeliveryAttempt.findMany({
        where: { deliveryId: d.id },
      });
      expect(attempts).toHaveLength(1);
      expect(attempts[0]!.outcome).toBe("SENT");
    }

    // Idempotent: further cycles create nothing new.
    await rt1.pollCycle();
    await rt2.pollCycle();
    const attempts = await prisma.emailDeliveryAttempt.count({
      where: { deliveryId: { in: [d1.id, d2.id, d3.id] } },
    });
    expect(attempts).toBe(3);

    await rt1.shutdown();
    await rt2.shutdown();
  });
});

describe("per-orderingKey sequential processing", () => {
  it("head-of-line ordering holds under the worker", async () => {
    const deps = resolveEmailWorkerDeps();
    const d1 = await insertDelivery({ orderingKey: "grp-1" });
    // Ensure d2 is created strictly after d1.
    await sleep(5);
    const d2 = await insertDelivery({ orderingKey: "grp-1" });
    const d3 = await insertDelivery(); // independent

    const completed: string[] = [];
    const w = `ord-${suffix()}`;
    const baseIo = defaultEmailIo(w, deps);
    const io: EmailWorkerIo = {
      ...baseIo,
      process: async (claim): Promise<EmailProcessResult> => {
        const result = await baseIo.process(claim);
        completed.push(claim.id);
        return result;
      },
    };
    const rt = runtime(w, { io, config: { maxConcurrent: 4 } });

    await waitFor(async () => {
      await rt.pollCycle();
      const rows = await prisma.emailDelivery.findMany({
        where: { id: { in: [d1.id, d2.id, d3.id] } },
      });
      return rows.every((r) => r.status === "SENT");
    });

    // d3 (null orderingKey) may finish anywhere; within grp-1, d1
    // strictly precedes d2.
    expect(completed.indexOf(d1.id)).toBeLessThan(
      completed.indexOf(d2.id)
    );

    await rt.shutdown();
  });
});

describe("graceful shutdown", () => {
  it("drains in-flight processing before disconnecting", async () => {
    const deps = resolveEmailWorkerDeps();
    const d1 = await insertDelivery();
    const d2 = await insertDelivery();

    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const w = `sd-${suffix()}`;
    const baseIo = defaultEmailIo(w, deps);
    const io: EmailWorkerIo = {
      ...baseIo,
      process: async (claim): Promise<EmailProcessResult> => {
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

    await waitFor(async () => {
      const rows = await prisma.emailDelivery.findMany({
        where: { id: { in: [d1.id, d2.id] }, status: "SENDING" },
      });
      return rows.length === 2;
    });

    const shutdownDone = rt.shutdown();
    release();
    await shutdownDone;

    expect(disconnected).toBe(true);
    const rows = await prisma.emailDelivery.findMany({
      where: { id: { in: [d1.id, d2.id] } },
    });
    expect(rows.every((r) => r.status === "SENT")).toBe(true);
  });
});

describe("deadline-expiry recovery", () => {
  it("expired claim is reclaimed by another worker after drain deadline", async () => {
    const deps = resolveEmailWorkerDeps();
    const d = await insertDelivery();

    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const w1 = `dd1-${suffix()}`;
    const baseIo1 = defaultEmailIo(w1, deps);
    const io1: EmailWorkerIo = {
      ...baseIo1,
      process: async (claim): Promise<EmailProcessResult> => {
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
      const row = await prisma.emailDelivery.findUnique({
        where: { id: d.id },
        select: { status: true },
      });
      return row?.status === "SENDING";
    });

    await rt1.shutdown(); // drain deadline hits while gated

    await leaseExpired(d.id);
    const w2 = `dd2-${suffix()}`;
    const rt2 = runtime(w2, { io: defaultEmailIo(w2, deps) });
    await waitFor(async () => {
      await rt2.pollCycle();
      const row = await prisma.emailDelivery.findUnique({
        where: { id: d.id },
        select: { status: true },
      });
      return row?.status === "SENT";
    });

    // Release the stale worker's gated process — it loses ownership;
    // no duplicate attempt/finalize occurs.
    release();
    await sleep(100);

    const final = await prisma.emailDelivery.findUnique({
      where: { id: d.id },
    });
    expect(final?.status).toBe("SENT");
    expect(final?.attempts).toBe(2);
    expect(final?.fencingToken).toBe(2n);
    const attempts = await prisma.emailDeliveryAttempt.findMany({
      where: { deliveryId: d.id },
      orderBy: { attemptNo: "asc" },
    });
    // w1 crashed BEFORE Op2 (gate precedes processing) ⇒ no attempt row
    // for claim 1; w2's claim 2 produced the only attempt (SENT).
    // The abandoned-IN_FLIGHT variant is covered in email-delivery.test.ts.
    expect(attempts).toHaveLength(1);
    expect(attempts[0]!.attemptNo).toBe(2);
    expect(attempts[0]!.outcome).toBe("SENT");

    await rt2.shutdown();
  });
});

describe("in-loop exhaustion sweep", () => {
  it("sweeps an exhausted delivery and releases its successor", async () => {
    const deps = resolveEmailWorkerDeps();
    const biz = await (async () => {
      const b = await prisma.business.create({
        data: { name: `Sweep ${suffix()}`, slug: `sweep-${suffix()}` },
      });
      trackCreatedBusiness(b.id);
      return b;
    })();
    const d1 = await prisma.emailDelivery.create({
      data: {
        idempotencyKey: `sw-${suffix()}`,
        kind: "STAFF_TICKET_CREATED",
        businessId: biz.id,
        recipientEmail: `to-${suffix()}@example.test`,
        templateId: "test-fixture-notification",
        templateVersion: "v1",
        templateData: {},
        orderingKey: "sweep-grp",
        attempts: 5,
        maxAttempts: 5,
      },
    });
    await sleep(5);
    const d2 = await prisma.emailDelivery.create({
      data: {
        idempotencyKey: `sw2-${suffix()}`,
        kind: "STAFF_TICKET_CREATED",
        businessId: biz.id,
        recipientEmail: `to-${suffix()}@example.test`,
        templateId: "test-fixture-notification",
        templateVersion: "v1",
        templateData: {},
        orderingKey: "sweep-grp",
      },
    });

    const w = `ex-${suffix()}`;
    const rt = runtime(w, { io: defaultEmailIo(w, deps) });
    await waitFor(async () => {
      await rt.pollCycle();
      const rows = await prisma.emailDelivery.findMany({
        where: { id: { in: [d1.id, d2.id] } },
      });
      return rows.every((r) => ["SENT", "FAILED_PERMANENT"].includes(r.status));
    });

    const r1 = await prisma.emailDelivery.findUnique({
      where: { id: d1.id },
    });
    const r2 = await prisma.emailDelivery.findUnique({
      where: { id: d2.id },
    });
    expect(r1?.status).toBe("FAILED_PERMANENT");
    expect(r1?.terminalAt).not.toBeNull();
    expect(r2?.status).toBe("SENT");

    await rt.shutdown();
  });
});
