/**
 * Stage 6D.5-D unit tests — health monitor, heartbeat, claim loop.
 * All dependencies injected; no database required.
 * Contract v0.2 §14.1.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ScanHealthMonitor } from "../../src/workers/health-monitor";
import { startHeartbeat, type HeartbeatStore } from "../../src/workers/heartbeat";
import { ClaimLoop, type ClaimLoopDeps } from "../../src/workers/claim-loop";
import type { WorkerConfig } from "../../src/workers/scan-runtime";
import type { AttachmentScannerSession, ScannerHealth } from "../../src/integrations/scanner/types";
import type {
  ScanClaimCandidate,
  Sc7Candidate,
} from "../../src/modules/attachments/scan-protocols";

const CONFIG: WorkerConfig = {
  pollIntervalMs: 5_000,
  claimBatch: 5,
  maxConcurrent: 2,
  scanHeartbeatMs: 60_000,
  workerHeartbeatMs: 15_000,
  workerStaleMs: 60_000,
  drainTimeoutMs: 130_000,
  workerId: "test-worker",
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fakeSession(outcome?: "ok" | "fail"): {
  session: AttachmentScannerSession;
  closed: () => boolean;
  scanCalled: () => boolean;
} {
  let closed = false;
  let scanCalled = false;
  return {
    closed: () => closed,
    scanCalled: () => scanCalled,
    session: {
      async scan() {
        scanCalled = true;
        if (outcome === "fail") throw new Error("probe-scan-must-not-run");
        return { kind: "clean" };
      },
      async close() {
        closed = true;
      },
    },
  };
}

const HEALTHY: ScannerHealth = {
  healthy: true,
  checkedAt: new Date(),
  healthTimestamp: new Date(),
  scannerIdentity: "clamav-test",
  signatureVersion: "v1",
  signatureUpdatedAt: new Date(),
};

// ---------------------------------------------------------------------------
// ScanHealthMonitor — DEGRADED state machine (§8)
// ---------------------------------------------------------------------------

describe("ScanHealthMonitor", () => {
  function makeMonitor(overrides?: {
    health?: () => Promise<{ ok: boolean; reason?: string }>;
    storage?: () => Promise<boolean>;
    probe?: () => Promise<AttachmentScannerSession>;
  }) {
    const transitions: Array<{ degraded: boolean; reason?: string }> = [];
    const monitor = new ScanHealthMonitor({
      evaluateHealth: overrides?.health ?? (async () => ({ ok: true })),
      storageAvailable: overrides?.storage ?? (async () => true),
      openProbeSession:
        overrides?.probe ??
        (async () => fakeSession().session),
      onTransition: (degraded, reason) => transitions.push({ degraded, reason }),
    });
    return { monitor, transitions };
  }

  it("three consecutive connect failures trigger DEGRADED; two do not", () => {
    const { monitor, transitions } = makeMonitor();
    monitor.reportConnectFailure();
    monitor.reportConnectFailure();
    expect(monitor.isDegraded()).toBe(false);
    monitor.reportConnectFailure();
    expect(monitor.isDegraded()).toBe(true);
    expect(monitor.degradedReason).toBe("CONNECT_FAILURES");
    expect(transitions).toEqual([{ degraded: true, reason: "CONNECT_FAILURES" }]);
  });

  it("successful session establishment resets the connect-failure counter", () => {
    const { monitor } = makeMonitor();
    monitor.reportConnectFailure();
    monitor.reportConnectFailure();
    monitor.reportConnectSuccess();
    monitor.reportConnectFailure();
    monitor.reportConnectFailure();
    expect(monitor.isDegraded()).toBe(false);
  });

  it("invalid health triggers immediate DEGRADED on tick", async () => {
    const { monitor } = makeMonitor({
      health: async () => ({ ok: false, reason: "SIGNATURE_METADATA_STALE" }),
    });
    await monitor.tick();
    expect(monitor.isDegraded()).toBe(true);
    expect(monitor.degradedReason).toBe("SIGNATURE_METADATA_STALE");
  });

  it("unavailable storage triggers DEGRADED", async () => {
    const { monitor } = makeMonitor({ storage: async () => false });
    await monitor.tick();
    expect(monitor.isDegraded()).toBe(true);
    expect(monitor.degradedReason).toBe("STORAGE_UNAVAILABLE");
  });

  it("health evaluation error fails closed into DEGRADED", async () => {
    const { monitor } = makeMonitor({
      health: async () => {
        throw new Error("boom");
      },
    });
    await monitor.tick();
    expect(monitor.isDegraded()).toBe(true);
  });

  it("DEGRADED + all checks valid + successful probe ⇒ recovery", async () => {
    const probe = vi.fn(async () => fakeSession().session);
    const { monitor, transitions } = makeMonitor({ probe });
    monitor.reportConnectFailure();
    monitor.reportConnectFailure();
    monitor.reportConnectFailure();
    expect(monitor.isDegraded()).toBe(true);

    await monitor.tick(); // health+storage ok → probe → success
    expect(probe).toHaveBeenCalledTimes(1);
    expect(monitor.isDegraded()).toBe(false);
    expect(transitions.map((t) => t.degraded)).toEqual([true, false]);
  });

  it("failed probe keeps DEGRADED and increments the counter", async () => {
    const { monitor } = makeMonitor({
      probe: async () => {
        throw new Error("connect refused");
      },
    });
    for (let i = 0; i < 3; i++) monitor.reportConnectFailure();
    await monitor.tick();
    expect(monitor.isDegraded()).toBe(true);
    // Counter now 4 — a subsequent success still resets; threshold semantics hold.
    monitor.reportConnectSuccess();
    expect(monitor.isDegraded()).toBe(true); // counter reset does NOT clear DEGRADED
  });

  it("probe is single-flight: concurrent ticks open at most one session", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const probe = vi.fn(async () => {
      await gate;
      return fakeSession().session;
    });
    const { monitor } = makeMonitor({ probe });
    monitor.reportConnectFailure();
    monitor.reportConnectFailure();
    monitor.reportConnectFailure();

    const t1 = monitor.tick();
    const t2 = monitor.tick();
    await sleep(10);
    expect(probe).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([t1, t2]);
  });

  it("no probe while health is invalid (DEGRADED via health)", async () => {
    const probe = vi.fn(async () => fakeSession().session);
    let healthy = false;
    const { monitor } = makeMonitor({
      health: async () => ({ ok: healthy }),
      probe,
    });
    await monitor.tick(); // invalid → DEGRADED, no probe
    expect(monitor.isDegraded()).toBe(true);
    expect(probe).not.toHaveBeenCalled();

    healthy = true;
    await monitor.tick(); // now valid → probe → recover
    expect(probe).toHaveBeenCalledTimes(1);
    expect(monitor.isDegraded()).toBe(false);
  });

  it("probe never calls session.scan()", async () => {
    const f = fakeSession();
    const probe = vi.fn(async () => f.session);
    const { monitor } = makeMonitor({ probe });
    for (let i = 0; i < 3; i++) monitor.reportConnectFailure();
    await monitor.tick();
    expect(f.scanCalled()).toBe(false);
    expect(f.closed()).toBe(true);
  });

  it("healthy worker does not probe", async () => {
    const probe = vi.fn(async () => fakeSession().session);
    const { monitor } = makeMonitor({ probe });
    await monitor.tick();
    await monitor.tick();
    expect(probe).not.toHaveBeenCalled();
    expect(monitor.isDegraded()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Heartbeat (§9, D4) — ALIVE/STOPPED only, never STALE
// ---------------------------------------------------------------------------

describe("startHeartbeat", () => {
  function fakeStore() {
    const writes: Array<{ status: string; workerId: string }> = [];
    const store: HeartbeatStore = {
      workerHeartbeat: {
        async upsert(args) {
          writes.push({
            status: (args.create.status ?? args.update.status) as string,
            workerId: args.where.workerId,
          });
          return {};
        },
      },
    };
    return { store, writes };
  }

  it("writes ALIVE on start and STOPPED on stop; never STALE", async () => {
    const { store, writes } = fakeStore();
    const hb = startHeartbeat({ workerId: "w1", intervalMs: 5, store });
    await sleep(15);
    expect(writes.length).toBeGreaterThanOrEqual(2);
    expect(writes.every((w) => w.status === "ALIVE")).toBe(true);
    await hb.stop();
    expect(writes[writes.length - 1].status).toBe("STOPPED");
    expect(writes.some((w) => w.status === "STALE")).toBe(false);
  });

  it("heartbeat write failure is swallowed (best effort)", async () => {
    const store: HeartbeatStore = {
      workerHeartbeat: {
        async upsert() {
          throw new Error("db down");
        },
      },
    };
    const hb = startHeartbeat({ workerId: "w2", intervalMs: 5, store });
    await sleep(10);
    await expect(hb.stop()).resolves.toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// ClaimLoop (§6) — gates, SC7-first, anti-starvation, bounds
// ---------------------------------------------------------------------------

describe("ClaimLoop", () => {
  const sc1 = (id: string): ScanClaimCandidate => ({ id, businessId: "b1" });
  const sc7 = (id: string): Sc7Candidate => ({
    id,
    businessId: "b1",
    storageKey: "k",
    sizeBytes: 1,
    filename: "f",
    mimeType: "application/octet-stream",
  });

  function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => (resolve = r));
    return { promise, resolve };
  }

  function makeLoop(overrides?: {
    degraded?: () => boolean;
    shuttingDown?: () => boolean;
    discarding?: () => boolean;
    selected?: { sc1: ScanClaimCandidate[]; sc7: Sc7Candidate[] } | null;
    maxConcurrent?: number;
    onScan?: (c: ScanClaimCandidate) => void | Promise<void>;
    onSc7?: (c: Sc7Candidate) => void | Promise<void>;
  }) {
    const calls: string[] = [];
    const deps: ClaimLoopDeps = {
      config: { ...CONFIG, maxConcurrent: overrides?.maxConcurrent ?? CONFIG.maxConcurrent },
      monitor: { isDegraded: overrides?.degraded ?? (() => false) },
      selectCandidates: vi.fn(async () =>
        overrides?.selected === undefined ? { sc1: [], sc7: [] } : overrides.selected
      ),
      isShuttingDown: overrides?.shuttingDown ?? (() => false),
      isDiscarding: overrides?.discarding ?? (() => false),
      runScanOperation: vi.fn(async (c: ScanClaimCandidate) => {
        calls.push(`sc1:${c.id}`);
        await overrides?.onScan?.(c);
      }),
      runSc7Operation: vi.fn(async (c: Sc7Candidate) => {
        calls.push(`sc7:${c.id}`);
        await overrides?.onSc7?.(c);
      }),
      anomaly: () => undefined,
    };
    return { loop: new ClaimLoop(deps), deps, calls };
  }

  beforeEach(() => vi.restoreAllMocks());

  it("does nothing while DEGRADED", async () => {
    const { loop, deps } = makeLoop({ degraded: () => true });
    await loop.pollCycle();
    expect(deps.selectCandidates).not.toHaveBeenCalled();
  });

  it("does nothing while shutting down or discarding", async () => {
    for (const flag of ["shuttingDown", "discarding"] as const) {
      const { loop, deps } = makeLoop({ [flag]: () => true });
      await loop.pollCycle();
      expect(deps.selectCandidates).not.toHaveBeenCalled();
    }
  });

  it("does nothing when advisory lock is not acquired (null selection)", async () => {
    const { loop, deps } = makeLoop({ selected: null });
    await loop.pollCycle();
    expect(deps.runScanOperation).not.toHaveBeenCalled();
    expect(deps.runSc7Operation).not.toHaveBeenCalled();
  });

  it("dispatches SC7 before SC1 (§6.5)", async () => {
    const { loop, calls } = makeLoop({
      selected: { sc1: [sc1("a1")], sc7: [sc7("r1")] },
      maxConcurrent: 2,
    });
    await loop.pollCycle();
    expect(calls).toEqual(["sc7:r1", "sc1:a1"]);
  });

  it("caps SC7 per cycle at max-1 when SC1 candidates exist (no starvation)", async () => {
    const { loop, calls } = makeLoop({
      selected: {
        sc1: [sc1("a1")],
        sc7: [sc7("r1"), sc7("r2"), sc7("r3")],
      },
      maxConcurrent: 2,
    });
    await loop.pollCycle();
    // 1 SC7 + 1 SC1 = 2 slots; remaining SC7 waits for next cycle.
    expect(calls).toEqual(["sc7:r1", "sc1:a1"]);
    expect(loop.inFlightCount).toBe(2);
  });

  it("SC7 may use full capacity when no SC1 candidates exist", async () => {
    const { loop, calls } = makeLoop({
      selected: { sc1: [], sc7: [sc7("r1"), sc7("r2")] },
      maxConcurrent: 2,
    });
    await loop.pollCycle();
    expect(calls).toEqual(["sc7:r1", "sc7:r2"]);
  });

  it("alternates priority when maxConcurrent=1", async () => {
    const { loop, calls } = makeLoop({
      selected: { sc1: [sc1("a1")], sc7: [sc7("r1")] },
      maxConcurrent: 1,
    });
    await loop.pollCycle(); // cycle 0 → SC7 first
    expect(calls).toEqual(["sc7:r1"]);
    await sleep(10); // let the dispatched op settle and free its slot
    await loop.pollCycle(); // cycle 1 → SC1 first
    expect(calls).toEqual(["sc7:r1", "sc1:a1"]);
  });

  it("respects in-flight bound across cycles", async () => {
    const gates: Array<() => void> = [];
    const { loop } = makeLoop({
      selected: { sc1: [sc1("a1"), sc1("a2"), sc1("a3")], sc7: [] },
      maxConcurrent: 2,
      onScan: () => new Promise<void>((r) => gates.push(r)),
    });
    await loop.pollCycle();
    expect(loop.inFlightCount).toBe(2);
    await loop.pollCycle(); // no free slots → nothing new
    expect(loop.inFlightCount).toBe(2);
    gates.forEach((r) => r());
    await sleep(5);
    expect(loop.inFlightCount).toBe(0); // release-once ⇒ back to zero
  });

  it("re-checks DEGRADED before every dispatch (NBO-D1 mid-cycle)", async () => {
    let degraded = false;
    const { loop, deps } = makeLoop({
      degraded: () => degraded,
      selected: { sc1: [], sc7: [sc7("r1"), sc7("r2"), sc7("r3")] },
      maxConcurrent: 3,
      onSc7: () => {
        degraded = true; // transition mid-cycle
      },
    });
    await loop.pollCycle();
    // First dispatch ran (set degraded), subsequent dispatches blocked.
    expect(deps.runSc7Operation).toHaveBeenCalledTimes(1);
  });

  it("candidate selection error is logged and cycle continues next poll", async () => {
    const anomaly = vi.fn();
    const deps: ClaimLoopDeps = {
      config: CONFIG,
      monitor: { isDegraded: () => false },
      selectCandidates: vi.fn(async () => {
        throw new Error("db down");
      }),
      isShuttingDown: () => false,
      isDiscarding: () => false,
      runScanOperation: vi.fn(async () => undefined),
      runSc7Operation: vi.fn(async () => undefined),
      anomaly,
    };
    const loop = new ClaimLoop(deps);
    await loop.pollCycle();
    expect(anomaly).toHaveBeenCalledWith(
      "candidate_selection_error",
      expect.objectContaining({ error: "db down" })
    );
  });
});
