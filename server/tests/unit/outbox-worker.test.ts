/**
 * Phase 7A S2c unit tests — outbox worker runtime lifecycle.
 * All protocol/heartbeat/disconnect dependencies injected; no database.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  OutboxWorkerRuntime,
  resolveOutboxWorkerConfig,
  type OutboxWorkerConfig,
  type OutboxWorkerIo,
} from "../../src/workers/outbox-runtime";
import type {
  OutboxClaim,
  OutboxClaimCandidate,
} from "../../src/workers/outbox-protocols";
import type { OutboxProcessResult } from "../../src/workers/outbox-processing";
import type { HeartbeatStore } from "../../src/workers/heartbeat";

const CONFIG: OutboxWorkerConfig = {
  pollIntervalMs: 60_000,
  claimBatch: 10,
  maxConcurrent: 2,
  drainTimeoutMs: 50,
  workerHeartbeatMs: 60_000,
  workerId: "test-outbox",
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const flush = () => sleep(1);

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function fakeCandidate(id: string): OutboxClaimCandidate {
  return {
    id,
    businessId: "b1",
    ticketId: `t-${id}`,
    type: "TICKET_CREATED",
    seq: 1,
    status: "PENDING",
    attempts: 0,
    fencingToken: 0n,
  };
}

function fakeClaim(id: string): OutboxClaim {
  return {
    ...fakeCandidate(id),
    status: "PROCESSING",
    attempts: 1,
    fencingToken: 1n,
    payload: {},
    claimedBy: CONFIG.workerId,
    leaseUntil: new Date(),
  };
}

interface IoCalls {
  sweep: number[];
  candidates: number[];
  claim: string[];
  process: string[];
}

function fakeIo(overrides?: {
  sweep?: (limit: number) => Promise<string[]>;
  candidates?: () => Promise<OutboxClaimCandidate[]>;
  claim?: (eventId: string) => Promise<OutboxClaim | null>;
  process?: (claim: OutboxClaim) => Promise<OutboxProcessResult>;
}): { io: OutboxWorkerIo; calls: IoCalls } {
  const calls: IoCalls = { sweep: [], candidates: [], claim: [], process: [] };
  const io: OutboxWorkerIo = {
    sweep: async (limit) => {
      calls.sweep.push(limit);
      return overrides?.sweep ? overrides.sweep(limit) : [];
    },
    candidates: async (limit) => {
      calls.candidates.push(limit);
      return overrides?.candidates ? overrides.candidates() : [];
    },
    claim: async (eventId) => {
      calls.claim.push(eventId);
      return overrides?.claim ? overrides.claim(eventId) : fakeClaim(eventId);
    },
    process: async (claim) => {
      calls.process.push(claim.id);
      return overrides?.process
        ? overrides.process(claim)
        : { outcome: "DONE", notified: 1 };
    },
  };
  return { io, calls };
}

function fakeHeartbeatStore() {
  const writes: Array<{
    status: string;
    workerId: string;
    metadata?: Record<string, unknown>;
  }> = [];
  const store: HeartbeatStore = {
    workerHeartbeat: {
      async upsert(args) {
        writes.push({
          status: (args.create.status ?? args.update.status) as string,
          workerId: args.where.workerId,
          metadata: (args.create.metadata ?? args.update.metadata) as
            | Record<string, unknown>
            | undefined,
        });
        return {};
      },
    },
  };
  return { store, writes };
}

function makeRuntime(opts?: {
  config?: Partial<OutboxWorkerConfig>;
  io?: OutboxWorkerIo;
  heartbeatStore?: HeartbeatStore;
  disconnect?: () => Promise<void>;
  anomalies?: Array<{ event: string; fields?: Record<string, unknown> }>;
}) {
  const anomalies = opts?.anomalies ?? [];
  const disconnect = vi.fn(opts?.disconnect ?? (async () => {}));
  const runtime = OutboxWorkerRuntime.create({
    config: { ...CONFIG, ...opts?.config },
    io: opts?.io,
    heartbeatStore: opts?.heartbeatStore,
    disconnect,
    anomaly: (event, fields) => anomalies.push({ event, fields }),
  });
  return { runtime, anomalies, disconnect };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("OutboxWorkerRuntime poll cycle", () => {
  it("dispatches up to maxConcurrent and defers remaining candidates", async () => {
    const cands = ["e1", "e2", "e3", "e4"].map(fakeCandidate);
    const gates = new Map<string, ReturnType<typeof deferred<OutboxProcessResult>>>();
    for (const c of cands) {
      gates.set(c.id, deferred<OutboxProcessResult>());
    }
    const claimed = new Set<string>();
    const { io, calls } = fakeIo({
      // Model reality: claimed/processed events leave the candidate set.
      candidates: async () => cands.filter((c) => !claimed.has(c.id)),
      claim: async (id) => {
        claimed.add(id);
        return fakeClaim(id);
      },
      process: (claim) => gates.get(claim.id)!.promise,
    });
    const { runtime } = makeRuntime({ io });

    await runtime.pollCycle();
    await flush();
    // maxConcurrent=2 → only two ops claimed+processing.
    expect(calls.claim).toEqual(["e1", "e2"]);
    expect(calls.process).toEqual(["e1", "e2"]);
    expect(runtime.inFlightCount).toBe(2);

    // Finish first wave; deferred candidates picked up next cycle.
    gates.get("e1")!.resolve({ outcome: "DONE", notified: 1 });
    gates.get("e2")!.resolve({ outcome: "DONE", notified: 1 });
    await sleep(5);
    expect(runtime.inFlightCount).toBe(0);

    await runtime.pollCycle();
    await flush();
    expect(calls.claim).toEqual(["e1", "e2", "e3", "e4"]);
  });

  it("skips candidates whose claim is lost (null) without processing", async () => {
    const { io, calls } = fakeIo({
      candidates: async () => [fakeCandidate("e1"), fakeCandidate("e2")],
      claim: async (id) => (id === "e1" ? null : fakeClaim(id)),
    });
    const { runtime } = makeRuntime({ io });

    await runtime.pollCycle();
    await flush();
    await sleep(5);
    expect(calls.claim).toEqual(["e1", "e2"]);
    expect(calls.process).toEqual(["e2"]);
    expect(runtime.inFlightCount).toBe(0);
  });

  it("catches processing exceptions per-op, logs anomaly, loop survives", async () => {
    const anomalies: Array<{ event: string; fields?: Record<string, unknown> }> = [];
    let fail = true;
    const { io, calls } = fakeIo({
      candidates: async () => [fakeCandidate("e1")],
      process: async () => {
        if (fail) throw new Error("db exploded");
        return { outcome: "DONE", notified: 1 };
      },
    });
    const { runtime } = makeRuntime({ io, anomalies });

    await runtime.pollCycle();
    await sleep(5);
    expect(anomalies.some((a) => a.event === "process_error")).toBe(true);
    expect(runtime.inFlightCount).toBe(0);

    // Loop survives: next cycle still discovers and processes.
    fail = false;
    await runtime.pollCycle();
    await sleep(5);
    expect(calls.candidates.length).toBe(2);
    expect(calls.process).toEqual(["e1", "e1"]);
  });

  it("prevents overlapping poll cycles", async () => {
    const gate = deferred<OutboxClaimCandidate[]>();
    const { io, calls } = fakeIo({ candidates: () => gate.promise });
    const { runtime } = makeRuntime({ io });

    const p1 = runtime.pollCycle();
    const p2 = runtime.pollCycle();
    await p2; // returns immediately — cycle already running
    gate.resolve([fakeCandidate("e1")]);
    await p1;
    await flush();

    expect(calls.candidates.length).toBe(1);
    expect(calls.claim).toEqual(["e1"]);
  });

  it("runs the exhaustion sweep on every cycle with the batch bound", async () => {
    const { io, calls } = fakeIo();
    const { runtime } = makeRuntime({ io });

    await runtime.pollCycle();
    await runtime.pollCycle();
    expect(calls.sweep).toEqual([CONFIG.claimBatch, CONFIG.claimBatch]);
  });

  it("tolerates sweep failure and still discovers candidates", async () => {
    const anomalies: Array<{ event: string; fields?: Record<string, unknown> }> = [];
    const { io, calls } = fakeIo({
      sweep: async () => {
        throw new Error("sweep db error");
      },
      candidates: async () => [],
    });
    const { runtime } = makeRuntime({ io, anomalies });

    await runtime.pollCycle();
    expect(anomalies.some((a) => a.event === "sweep_error")).toBe(true);
    expect(calls.candidates.length).toBe(1);
  });
});

describe("OutboxWorkerRuntime shutdown", () => {
  it("shutdown during discovery prevents all new claims", async () => {
    const gate = deferred<OutboxClaimCandidate[]>();
    const { io, calls } = fakeIo({ candidates: () => gate.promise });
    const { store, writes } = fakeHeartbeatStore();
    const { runtime, disconnect } = makeRuntime({
      io,
      heartbeatStore: store,
      config: { workerHeartbeatMs: 5 },
    });
    await runtime.start();
    await flush(); // let the immediate poll reach the candidates await

    const shutdownDone = runtime.shutdown();
    // Candidates resolve only after shutdown began.
    gate.resolve([fakeCandidate("e1"), fakeCandidate("e2")]);
    await shutdownDone;
    await flush();

    expect(calls.claim).toEqual([]);
    expect(calls.process).toEqual([]);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(writes[writes.length - 1].status).toBe("STOPPED");
  });

  it("drains in-flight operations before disconnecting", async () => {
    const gate = deferred<OutboxProcessResult>();
    const { io, calls } = fakeIo({
      candidates: async () => [fakeCandidate("e1")],
      process: () => gate.promise,
    });
    const order: string[] = [];
    const disconnect = vi.fn(async () => {
      order.push("disconnect");
    });
    const { runtime } = makeRuntime({
      io,
      disconnect,
      config: { drainTimeoutMs: 500 },
    });

    await runtime.pollCycle();
    await flush();
    await flush();
    expect(runtime.inFlightCount).toBe(1);

    const shutdownDone = runtime.shutdown();
    // Op completes while shutdown is draining.
    gate.resolve({ outcome: "DONE", notified: 1 });
    await shutdownDone;

    expect(calls.process).toEqual(["e1"]);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["disconnect"]);
  });

  it("drain deadline expires: disconnect still runs, anomaly logged", async () => {
    const never = deferred<OutboxProcessResult>();
    const { io } = fakeIo({
      candidates: async () => [fakeCandidate("e1")],
      process: () => never.promise,
    });
    const anomalies: Array<{ event: string; fields?: Record<string, unknown> }> = [];
    const { runtime, disconnect } = makeRuntime({
      io,
      anomalies,
      config: { drainTimeoutMs: 20 },
    });

    await runtime.pollCycle();
    await flush();
    await flush();
    expect(runtime.inFlightCount).toBe(1);

    const started = Date.now();
    await runtime.shutdown();
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(anomalies.some((a) => a.event === "drain_deadline_exceeded")).toBe(
      true
    );
    expect(disconnect).toHaveBeenCalledTimes(1);
    // Never resolve `never` — the op unwinds via lease expiry in reality.
  });

  it("is idempotent and prevents further cycles after shutdown", async () => {
    const { io, calls } = fakeIo({ candidates: async () => [] });
    const { runtime, disconnect } = makeRuntime({ io });

    await runtime.shutdown();
    await runtime.shutdown();
    await runtime.pollCycle();
    expect(calls.sweep).toEqual([]);
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});

describe("heartbeat lifecycle", () => {
  it("writes ALIVE with outbox-worker role, STOPPED last, then disconnects", async () => {
    const { io } = fakeIo();
    const { store, writes } = fakeHeartbeatStore();
    const order: string[] = [];
    const disconnect = vi.fn(async () => {
      order.push("disconnect");
    });
    const { runtime } = makeRuntime({
      io,
      heartbeatStore: store,
      disconnect,
      config: { workerHeartbeatMs: 5 },
    });

    await runtime.start();
    await sleep(20); // several ALIVE beats
    expect(writes.length).toBeGreaterThanOrEqual(2);
    expect(writes.every((w) => w.status === "ALIVE")).toBe(true);
    expect(writes[0].workerId).toBe(CONFIG.workerId);
    expect(writes[0].metadata?.role).toBe("outbox-worker");
    expect(typeof writes[0].metadata?.outboxInFlight).toBe("number");

    await runtime.shutdown();
    expect(writes[writes.length - 1].status).toBe("STOPPED");
    expect(order).toEqual(["disconnect"]);
  });
});

describe("resolveOutboxWorkerConfig", () => {
  it("honours an explicit workerId", () => {
    expect(resolveOutboxWorkerConfig("explicit-id").workerId).toBe(
      "explicit-id"
    );
  });

  it("produces a non-empty default identity", () => {
    const id = resolveOutboxWorkerConfig().workerId;
    expect(id.length).toBeGreaterThan(0);
  });
});
