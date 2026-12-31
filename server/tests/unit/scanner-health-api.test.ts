/**
 * Stage 6D.5-E unit tests — scanner health evaluation (§4.3–4.7)
 * and heartbeat scanner-metadata publication (§5). No database required.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  evaluateScannerHealth,
  type HeartbeatReader,
  type HeartbeatRow,
} from "../../src/modules/health/scanner-health";
import { startHeartbeat, type HeartbeatStore } from "../../src/workers/heartbeat";

const NOW = Date.now();
const STALE_MS = 60_000;
const FRESH = new Date(NOW - 1_000);
const STALE = new Date(NOW - STALE_MS - 1_000);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function row(overrides: Partial<HeartbeatRow>): HeartbeatRow {
  return {
    workerId: "scan-host-1",
    status: "ALIVE",
    lastBeatAt: FRESH,
    metadata: {
      hostname: "h",
      pid: 1,
      role: "scan-worker",
      scannerStatus: "HEALTHY",
      degradedReason: null,
    },
    ...overrides,
  };
}

function readerWith(rows: HeartbeatRow[]): HeartbeatReader {
  return { findCandidates: async () => rows };
}

const evalOpts = (rows: HeartbeatRow[]) => ({
  reader: readerWith(rows),
  staleMs: STALE_MS,
  now: () => NOW,
});

describe("evaluateScannerHealth — §4.5 aggregation", () => {
  it("zero identified workers ⇒ DEGRADED/unavailable", async () => {
    const r = await evaluateScannerHealth(evalOpts([]));
    expect(r.scannerStatus).toBe("DEGRADED");
    expect(r.workerLiveness).toBe("NONE");
    expect(r.workers).toEqual({ active: 0, stale: 0, stopped: 0 });
    expect(r.degradedReasons).toContain("NO_ACTIVE_WORKERS");
  });

  it("fresh ALIVE + valid HEALTHY metadata ⇒ HEALTHY", async () => {
    const r = await evaluateScannerHealth(evalOpts([row({})]));
    expect(r.scannerStatus).toBe("HEALTHY");
    expect(r.workerLiveness).toBe("ALIVE");
    expect(r.workers.active).toBe(1);
  });

  it("multiple fresh healthy workers ⇒ HEALTHY", async () => {
    const r = await evaluateScannerHealth(
      evalOpts([row({ workerId: "scan-a" }), row({ workerId: "scan-b" })])
    );
    expect(r.scannerStatus).toBe("HEALTHY");
    expect(r.workers.active).toBe(2);
  });

  it("any fresh DEGRADED worker ⇒ aggregate DEGRADED", async () => {
    const r = await evaluateScannerHealth(
      evalOpts([
        row({}),
        row({
          workerId: "scan-b",
          metadata: {
            role: "scan-worker",
            scannerStatus: "DEGRADED",
            degradedReason: "CONNECT_FAILURES",
          },
        }),
      ])
    );
    expect(r.scannerStatus).toBe("DEGRADED");
    expect(r.degradedReasons).toContain("CONNECT_FAILURES");
    expect(r.workers.active).toBe(2);
  });

  it("fresh worker with missing metadata ⇒ DEGRADED (fail safe)", async () => {
    const r = await evaluateScannerHealth(evalOpts([row({ metadata: null })]));
    expect(r.scannerStatus).toBe("DEGRADED");
    expect(r.degradedReasons).toContain("INVALID_METADATA");
  });

  it("fresh worker with malformed metadata ⇒ DEGRADED", async () => {
    for (const bad of [
      "not-an-object",
      { role: "scan-worker" }, // no scannerStatus
      { role: "scan-worker", scannerStatus: "UNKNOWN" }, // unsupported
      { role: "scan-worker", scannerStatus: 42 },
      { role: "scan-worker", scannerStatus: "DEGRADED", degradedReason: "lowercase reason!" }, // unbounded
    ]) {
      const r = await evaluateScannerHealth(evalOpts([row({ metadata: bad })]));
      expect(r.scannerStatus).toBe("DEGRADED");
    }
  });

  it("NBO-E2: HEALTHY with non-null degradedReason ⇒ malformed ⇒ DEGRADED", async () => {
    const r = await evaluateScannerHealth(
      evalOpts([
        row({
          metadata: {
            role: "scan-worker",
            scannerStatus: "HEALTHY",
            degradedReason: "CONNECT_FAILURES",
          },
        }),
      ])
    );
    expect(r.scannerStatus).toBe("DEGRADED");
    expect(r.degradedReasons).toContain("INVALID_METADATA");
  });

  it("DEGRADED with null reason reports INVALID_REASON but stays DEGRADED", async () => {
    const r = await evaluateScannerHealth(
      evalOpts([
        row({
          metadata: { role: "scan-worker", scannerStatus: "DEGRADED", degradedReason: null },
        }),
      ])
    );
    expect(r.scannerStatus).toBe("DEGRADED");
    expect(r.degradedReasons).toContain("INVALID_REASON");
  });

  it("fresh healthy + stale orphan ⇒ HEALTHY (orphan cannot poison)", async () => {
    const r = await evaluateScannerHealth(
      evalOpts([
        row({}),
        row({
          workerId: "scan-old-pid",
          lastBeatAt: STALE,
          metadata: { role: "scan-worker", scannerStatus: "DEGRADED", degradedReason: "X" },
        }),
      ])
    );
    expect(r.scannerStatus).toBe("HEALTHY");
    expect(r.workers).toEqual({ active: 1, stale: 1, stopped: 0 });
    expect(r.workerLiveness).toBe("ALIVE");
  });

  it("fresh healthy + STOPPED worker ⇒ HEALTHY; STOPPED is informational", async () => {
    const r = await evaluateScannerHealth(
      evalOpts([
        row({}),
        row({ workerId: "scan-old", status: "STOPPED", lastBeatAt: FRESH }),
      ])
    );
    expect(r.scannerStatus).toBe("HEALTHY");
    expect(r.workers.stopped).toBe(1);
  });

  it("only stale/STOPPED workers ⇒ DEGRADED (no fresh health evidence)", async () => {
    const r = await evaluateScannerHealth(
      evalOpts([
        row({ lastBeatAt: STALE }),
        row({ workerId: "scan-b", status: "STOPPED" }),
      ])
    );
    expect(r.scannerStatus).toBe("DEGRADED");
    expect(r.workerLiveness).toBe("STALE"); // stale exists → STALE (precedence over STOPPED)
    expect(r.workers).toEqual({ active: 0, stale: 1, stopped: 1 });
  });

  it("only STOPPED workers ⇒ DEGRADED + workerLiveness STOPPED", async () => {
    const r = await evaluateScannerHealth(evalOpts([row({ status: "STOPPED" })]));
    expect(r.scannerStatus).toBe("DEGRADED");
    expect(r.workerLiveness).toBe("STOPPED");
  });

  it("identification: role=scan-worker without scan- prefix is included", async () => {
    const r = await evaluateScannerHealth(
      evalOpts([row({ workerId: "worker-xyz", metadata: { role: "scan-worker", scannerStatus: "HEALTHY", degradedReason: null } })])
    );
    expect(r.scannerStatus).toBe("HEALTHY");
    expect(r.workers.active).toBe(1);
  });

  it("identification: scan- prefix fallback includes legacy rows; non-workers excluded", async () => {
    const r = await evaluateScannerHealth(
      evalOpts([
        row({ workerId: "scan-legacy", metadata: { hostname: "h" } }), // prefix, no role → assessed → INVALID_METADATA
        row({ workerId: "other-worker", metadata: { role: "other", scannerStatus: "DEGRADED", degradedReason: "X" } }), // excluded
      ])
    );
    // scan-legacy is identified via prefix but lacks scannerStatus ⇒ DEGRADED.
    expect(r.scannerStatus).toBe("DEGRADED");
    expect(r.workers.active).toBe(1); // only the scan- row counted
  });

  it("rows with neither role nor scan- prefix are ignored entirely", async () => {
    const r = await evaluateScannerHealth(
      evalOpts([row({ workerId: "cleanup-driver", metadata: { role: "cleanup" } })])
    );
    expect(r.scannerStatus).toBe("DEGRADED");
    expect(r.workers.active).toBe(0);
  });

  it("database failure ⇒ safe DEGRADED, never throws, never false-healthy", async () => {
    const reader: HeartbeatReader = {
      findCandidates: async () => {
        throw new Error("connection refused");
      },
    };
    const r = await evaluateScannerHealth({ reader, staleMs: STALE_MS, now: () => NOW });
    expect(r.scannerStatus).toBe("DEGRADED");
    expect(r.degradedReasons).toContain("EVALUATION_ERROR");
    expect(JSON.stringify(r)).not.toContain("connection refused");
  });

  it("degradedReasons are bounded, sorted and capped", async () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      row({
        workerId: `scan-w${i}`,
        metadata: {
          role: "scan-worker",
          scannerStatus: "DEGRADED",
          degradedReason: `REASON_${i}`,
        },
      })
    );
    const r = await evaluateScannerHealth(evalOpts(many));
    expect(r.degradedReasons.length).toBeLessThanOrEqual(8);
    expect(r.degradedReasons).toEqual([...r.degradedReasons].sort());
  });

  it("report contains no worker identifiers or sensitive fields", async () => {
    const r = await evaluateScannerHealth(
      evalOpts([
        row({ workerId: "scan-secret-host-9999", metadata: { role: "scan-worker", scannerStatus: "DEGRADED", degradedReason: "X", hostname: "internal-host", pid: 1234 } }),
      ])
    );
    const json = JSON.stringify(r);
    expect(json).not.toContain("scan-secret-host-9999");
    expect(json).not.toContain("internal-host");
    expect(json).not.toContain("1234");
    expect(Object.keys(r).sort()).toEqual(
      ["checkedAt", "degradedReasons", "scannerStatus", "workerLiveness", "workers"].sort()
    );
  });
});

// ---------------------------------------------------------------------------
// Heartbeat scanner-metadata publication (§5, §5.1)
// ---------------------------------------------------------------------------

describe("startHeartbeat — scanner health metadata (Stage E)", () => {
  function fakeStore() {
    const writes: Array<{ status: string; metadata: Record<string, unknown> }> = [];
    const store: HeartbeatStore = {
      workerHeartbeat: {
        async upsert(args) {
          writes.push({
            status: (args.create.status ?? args.update.status) as string,
            metadata: (args.update.metadata ?? args.create.metadata) as Record<string, unknown>,
          });
          return {};
        },
      },
    };
    return { store, writes };
  }

  it("publishes HEALTHY metadata on ALIVE beats and preserves base fields", async () => {
    const { store, writes } = fakeStore();
    const hb = startHeartbeat({
      workerId: "w1",
      intervalMs: 5,
      store,
      metadataProvider: () => ({ scannerStatus: "HEALTHY", degradedReason: null }),
    });
    await sleep(12);
    await hb.stop();
    expect(writes.length).toBeGreaterThanOrEqual(2);
    for (const w of writes) {
      expect(w.metadata.role).toBe("scan-worker");
      expect(w.metadata.hostname).toBeTypeOf("string");
      expect(w.metadata.pid).toBeTypeOf("number");
      expect(w.metadata.scannerStatus).toBe("HEALTHY");
      expect(w.metadata.degradedReason).toBeNull();
    }
  });

  it("publishes DEGRADED + bounded reason; STOPPED preserves last-known state", async () => {
    const { store, writes } = fakeStore();
    let degraded = true;
    const hb = startHeartbeat({
      workerId: "w2",
      intervalMs: 5,
      store,
      metadataProvider: () =>
        degraded
          ? { scannerStatus: "DEGRADED", degradedReason: "CONNECT_FAILURES" }
          : { scannerStatus: "HEALTHY", degradedReason: null },
    });
    await sleep(12);
    degraded = false; // recover before shutdown
    await hb.stop();
    const last = writes[writes.length - 1];
    expect(last.status).toBe("STOPPED");
    expect(last.metadata.scannerStatus).toBe("HEALTHY"); // last-known state
    expect(last.metadata.degradedReason).toBeNull();
    // Earlier beats carried DEGRADED.
    expect(writes.some((w) => w.metadata.scannerStatus === "DEGRADED")).toBe(true);
    expect(
      writes.some((w) => w.metadata.degradedReason === "CONNECT_FAILURES")
    ).toBe(true);
  });

  it("no provider ⇒ safe DEGRADED fallback (never-established state)", async () => {
    const { store, writes } = fakeStore();
    const hb = startHeartbeat({ workerId: "w3", intervalMs: 5, store });
    await sleep(8);
    await hb.stop();
    expect(writes[0].metadata.scannerStatus).toBe("DEGRADED");
    expect(writes[0].metadata.degradedReason).toBe("HEALTH_STATE_UNKNOWN");
  });

  it("provider throwing ⇒ safe DEGRADED fallback", async () => {
    const { store, writes } = fakeStore();
    const hb = startHeartbeat({
      workerId: "w4",
      intervalMs: 5,
      store,
      metadataProvider: () => {
        throw new Error("boom");
      },
    });
    await sleep(8);
    await hb.stop();
    expect(writes[0].metadata.scannerStatus).toBe("DEGRADED");
    expect(writes[0].metadata.degradedReason).toBe("HEALTH_STATE_UNKNOWN");
  });

  it("still writes only ALIVE/STOPPED — never STALE", async () => {
    const { store, writes } = fakeStore();
    const hb = startHeartbeat({
      workerId: "w5",
      intervalMs: 5,
      store,
      metadataProvider: () => ({ scannerStatus: "DEGRADED", degradedReason: "X" }),
    });
    await sleep(12);
    await hb.stop();
    expect(writes.every((w) => w.status === "ALIVE" || w.status === "STOPPED")).toBe(true);
    expect(writes.some((w) => w.status === "STALE")).toBe(false);
  });
});
