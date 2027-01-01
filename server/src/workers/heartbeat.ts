/**
 * Stage 6D.5-D — worker heartbeat writer (contract v0.2 §9, D4 Option A).
 * Stage 6D.5-E — scanner health metadata publication (contract v0.2 §5).
 *
 * Writes ALIVE during normal operation (including DEGRADED) and STOPPED on
 * orderly shutdown, best effort. NEVER writes STALE — the API derives
 * staleness from heartbeat age (WORKER_STALE_MS is API-owned).
 *
 * `lastBeatAt` uses the application clock, consistent with the existing
 * WorkerHeartbeat schema; multi-host clock skew is a documented observation.
 *
 * Stage E: an optional metadataProvider publishes the worker's current
 * scanner subsystem health ({scannerStatus, degradedReason}) into the
 * existing metadata JSON on EVERY beat (create and update), preserving the
 * hostname/pid/role fields. STOPPED beats carry the last-known state.
 */
import { hostname } from "node:os";
import { prisma } from "../lib/prisma";
import type { AnomalyLogger } from "./scan-runtime";

/** Bounded scanner-health metadata published per beat (E2). */
export interface ScannerHealthMetadata {
  scannerStatus: "HEALTHY" | "DEGRADED";
  degradedReason: string | null;
}

/** Safe fallback when no provider is wired or it throws. */
export const UNKNOWN_SCANNER_HEALTH: ScannerHealthMetadata = {
  scannerStatus: "DEGRADED",
  degradedReason: "HEALTH_STATE_UNKNOWN",
};

export interface HeartbeatStore {
  workerHeartbeat: {
    upsert(args: {
      where: { workerId: string };
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    }): Promise<unknown>;
  };
}

export interface HeartbeatHandle {
  /** Immediate beat + interval timer (referenced — never unref'd). */
  timer: NodeJS.Timeout;
  /** Stop beating and write STOPPED best effort. */
  stop(): Promise<void>;
}

export function startHeartbeat(opts: {
  workerId: string;
  intervalMs: number;
  store?: HeartbeatStore;
  anomaly?: AnomalyLogger;
  /** Current health snapshot; merged into metadata on every beat. */
  metadataProvider?: () => unknown;
  /** Metadata role tag; defaults to "scan-worker" (Phase 6D consumers). */
  role?: string;
}): HeartbeatHandle {
  const store = opts.store ?? (prisma as unknown as HeartbeatStore);
  const anomaly = opts.anomaly ?? (() => undefined);
  const baseMetadata = {
    hostname: hostname(),
    pid: process.pid,
    role: opts.role ?? "scan-worker",
  };
  let stopped = false;
  let beating = false;
  let inFlight: Promise<void> | null = null;

  const currentMetadata = (): Record<string, unknown> => {
    // Health metadata merged on every beat; absent/throwing provider
    // falls back to the safe UNKNOWN representation (Stage E contract —
    // preserved for scan-worker consumers). Non-scanner workers pass a
    // provider returning their own counters so no scanner fields leak.
    let health: unknown = UNKNOWN_SCANNER_HEALTH;
    if (opts.metadataProvider) {
      try {
        health = opts.metadataProvider();
      } catch {
        health = UNKNOWN_SCANNER_HEALTH;
      }
    }
    const meta: Record<string, unknown> = { ...baseMetadata };
    if (health !== null && typeof health === "object") {
      Object.assign(meta, health as Record<string, unknown>);
    }
    return meta;
  };

  const write = (status: "ALIVE" | "STOPPED"): Promise<void> => {
    // ALIVE beats are single-flight; STOPPED must never be skipped because an
    // ALIVE write happens to be in flight during shutdown.
    if (status === "ALIVE" && beating) return Promise.resolve();
    beating = true;
    const metadata = currentMetadata();
    inFlight = (async () => {
      try {
        const now = new Date();
        await store.workerHeartbeat.upsert({
          where: { workerId: opts.workerId },
          create: {
            workerId: opts.workerId,
            businessId: null,
            lastBeatAt: now,
            status,
            metadata,
          },
          // metadata refreshed every beat so scannerStatus stays current (E2).
          update: { lastBeatAt: now, status, metadata },
        });
      } catch (err) {
        anomaly("heartbeat_write_failed", {
          workerId: opts.workerId,
          status,
          error: err instanceof Error ? err.message : String(err),
        });
      } finally {
        beating = false;
      }
    })();
    return inFlight;
  };

  void write("ALIVE");
  const timer = setInterval(() => {
    if (!stopped) void write("ALIVE");
  }, opts.intervalMs);

  return {
    timer,
    async stop() {
      stopped = true;
      clearInterval(timer);
      // Wait out any in-flight ALIVE write so STOPPED is the last write.
      await inFlight?.catch(() => undefined);
      await write("STOPPED");
    },
  };
}
