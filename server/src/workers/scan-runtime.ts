/**
 * Stage 6D.5-D — scan worker runtime composition (contract v0.2 §5, §12, §13).
 *
 * Resolves worker configuration, constructs the scanner/storage/DB
 * dependencies, and wires the health monitor, heartbeat, and claim loop
 * into a single lifecycle-owning runtime. All protocol I/O goes through the
 * global prisma client; candidate SELECTs additionally run inside the
 * advisory-lock transaction via the §2.1 `db` parameter.
 */
import { hostname } from "node:os";
import { env } from "../config/env";
import { prisma } from "../lib/prisma";
import { createScannerFromEnv } from "../integrations/scanner/runtime";
import type { AttachmentScanner, AttachmentScannerSession } from "../integrations/scanner/types";
import { getStorageService } from "../modules/attachments/storage-runtime";
import type { StorageService } from "../integrations/storage";
import { ScanHealthMonitor } from "./health-monitor";
import { startHeartbeat, type HeartbeatHandle, type ScannerHealthMetadata } from "./heartbeat";
import { ClaimLoop } from "./claim-loop";
import { runScanOperation, runSc7Operation, type ScanOpDeps } from "./scan-executor";
import type { ScanClaimCandidate, Sc7Candidate } from "../modules/attachments/scan-protocols";
import {
  sc1Candidates,
  sc7Candidates,
  sc1Claim,
  sc7Claim,
} from "../modules/attachments/scan-protocols";

/**
 * Advisory-lock key for scan-worker candidate selection and claim dispatch.
 * Distinct from expiry sweeper 6_421_004 and cleanup driver 6_421_005.
 */
export const SCAN_WORKER_LOCK_KEY = 6_421_006;

/** Fixed 30-second health/probe cadence (contract v0.2 §8.4, §12). */
export const HEALTH_PROBE_INTERVAL_MS = 30_000;

export interface WorkerConfig {
  pollIntervalMs: number;
  claimBatch: number;
  maxConcurrent: number;
  scanHeartbeatMs: number;
  workerHeartbeatMs: number;
  workerStaleMs: number;
  drainTimeoutMs: number;
  workerId: string;
}

export function resolveWorkerConfig(workerId?: string): WorkerConfig {
  return {
    pollIntervalMs: env.scanPollIntervalMs,
    claimBatch: env.scanClaimBatch,
    maxConcurrent: env.scanMaxConcurrent,
    scanHeartbeatMs: env.scanHeartbeatMs,
    workerHeartbeatMs: env.workerHeartbeatMs,
    workerStaleMs: env.workerStaleMs,
    drainTimeoutMs: env.scanDrainTimeoutMs,
    workerId: workerId ?? `scan-${hostname()}-${process.pid}`,
  };
}

export type AnomalyLogger = (event: string, fields?: Record<string, unknown>) => void;

export const defaultAnomalyLogger: AnomalyLogger = (event, fields) => {
  console.error(
    JSON.stringify({
      event: `scan_worker_${event}`,
      ts: new Date().toISOString(),
      ...fields,
    })
  );
};

export interface WorkerDeps {
  config?: WorkerConfig;
  scanner?: AttachmentScanner;
  getStorage?: () => Promise<StorageService>;
  anomaly?: AnomalyLogger;
}

interface SelectedCandidates {
  sc1: ScanClaimCandidate[];
  sc7: Sc7Candidate[];
}

/**
 * Short advisory-lock transaction: candidate selection only (§6.3).
 * The lock is released when this transaction commits — never held across
 * openSession/readStream/scan/renew/promote/verdict.
 */
async function selectCandidatesLocked(batch: number): Promise<SelectedCandidates | null> {
  return prisma.$transaction(async (tx) => {
    const lock = await tx.$queryRaw<[{ pg_try_advisory_xact_lock: boolean }]>`
      SELECT pg_try_advisory_xact_lock(${SCAN_WORKER_LOCK_KEY}) AS "pg_try_advisory_xact_lock"`;
    if (!lock[0]?.pg_try_advisory_xact_lock) return null;
    // SC7 first in selection order; dispatch priority is enforced by ClaimLoop.
    const sc7 = await sc7Candidates(batch, tx);
    const sc1 = await sc1Candidates(batch, tx);
    return { sc1, sc7 };
  });
}

/**
 * Short advisory-lock transaction around a single claim dispatch (§6.3).
 * openSession() has already completed before this runs for scans; SC7 needs
 * no session at all. Fencing predicates remain authoritative.
 */
async function dispatchScanClaimLocked(
  cand: ScanClaimCandidate,
  workerId: string
): Promise<import("../modules/attachments/scan-protocols").ScanClaim | null> {
  return prisma.$transaction(async (tx) => {
    const lock = await tx.$queryRaw<[{ pg_try_advisory_xact_lock: boolean }]>`
      SELECT pg_try_advisory_xact_lock(${SCAN_WORKER_LOCK_KEY}) AS "pg_try_advisory_xact_lock"`;
    if (!lock[0]?.pg_try_advisory_xact_lock) return null;
    return sc1Claim(tx, { biz: cand.businessId, aid: cand.id, workerId });
  });
}

async function dispatchSc7ClaimLocked(
  cand: Sc7Candidate
): Promise<import("../modules/attachments/scan-protocols").Sc7Claim | null> {
  return prisma.$transaction(async (tx) => {
    const lock = await tx.$queryRaw<[{ pg_try_advisory_xact_lock: boolean }]>`
      SELECT pg_try_advisory_xact_lock(${SCAN_WORKER_LOCK_KEY}) AS "pg_try_advisory_xact_lock"`;
    if (!lock[0]?.pg_try_advisory_xact_lock) return null;
    return sc7Claim(tx, { biz: cand.businessId, aid: cand.id });
  });
}

export class ScanWorkerRuntime {
  readonly config: WorkerConfig;
  readonly workerId: string;
  private readonly scanner: AttachmentScanner;
  private readonly getStorage: () => Promise<StorageService>;
  private readonly anomaly: AnomalyLogger;

  readonly monitor: ScanHealthMonitor;
  readonly claimLoop: ClaimLoop;
  private heartbeat: HeartbeatHandle | null = null;

  private pollTimer: NodeJS.Timeout | null = null;
  private healthTimer: NodeJS.Timeout | null = null;

  private shuttingDown = false;
  /** Set only after the drain deadline: post-deadline outcomes are discarded (F4). */
  private discarding = false;
  /** True once the first health evaluation has completed (Stage E §5.1). */
  private healthEvaluated = false;
  /** Sessions currently owned by in-flight operations — force-closed at drain deadline. */
  private readonly activeSessions = new Set<AttachmentScannerSession>();

  private constructor(deps: {
    config: WorkerConfig;
    scanner: AttachmentScanner;
    getStorage: () => Promise<StorageService>;
    anomaly: AnomalyLogger;
  }) {
    this.config = deps.config;
    this.workerId = deps.config.workerId;
    this.scanner = deps.scanner;
    this.getStorage = deps.getStorage;
    this.anomaly = deps.anomaly;

    this.monitor = new ScanHealthMonitor({
      evaluateHealth: async () => {
        const h = await this.scanner.health();
        return h.healthy
          ? { ok: true }
          : { ok: false, reason: h.failureReason ?? "HEALTH_INVALID" };
      },
      storageAvailable: async () => {
        try {
          await this.getStorage();
          return true;
        } catch {
          return false;
        }
      },
      openProbeSession: () => this.scanner.openSession(),
      onTransition: (degraded, reason) => {
        this.anomaly(degraded ? "degraded" : "recovered", {
          workerId: this.workerId,
          reason: reason ?? null,
        });
      },
      anomaly: this.anomaly,
    });

    const opDeps: ScanOpDeps = {
      scanner: this.scanner,
      getStorage: this.getStorage,
      workerId: this.workerId,
      scanHeartbeatMs: this.config.scanHeartbeatMs,
      claimScan: (cand) => dispatchScanClaimLocked(cand, this.workerId),
      claimSc7: (cand) => dispatchSc7ClaimLocked(cand),
      isDiscarding: () => this.discarding,
      onSessionOpened: (s) => this.activeSessions.add(s),
      onSessionClosed: (s) => this.activeSessions.delete(s),
      onSessionEstablished: () => this.monitor.reportConnectSuccess(),
      onSessionConnectFailed: () => this.monitor.reportConnectFailure(),
      anomaly: this.anomaly,
    };

    this.claimLoop = new ClaimLoop({
      config: this.config,
      monitor: this.monitor,
      selectCandidates: () => selectCandidatesLocked(this.config.claimBatch),
      isShuttingDown: () => this.shuttingDown,
      isDiscarding: () => this.discarding,
      runScanOperation: (cand) => runScanOperation(cand, opDeps),
      runSc7Operation: (cand) => runSc7Operation(cand, opDeps),
      anomaly: this.anomaly,
    });
  }

  static async create(deps: WorkerDeps = {}): Promise<ScanWorkerRuntime> {
    const config = deps.config ?? resolveWorkerConfig();
    const scanner = deps.scanner ?? (await createScannerFromEnv());
    const getStorage = deps.getStorage ?? getStorageService;
    const anomaly = deps.anomaly ?? defaultAnomalyLogger;
    return new ScanWorkerRuntime({ config, scanner, getStorage, anomaly });
  }

  /** Start heartbeat, health monitor, and claim loop. Timers stay referenced. */
  async start(): Promise<void> {
    // Evaluate health once before the first poll so DEGRADED is known up front.
    await this.monitor.tick().catch((err) =>
      this.anomaly("health_tick_error", { error: err instanceof Error ? err.message : String(err) })
    );
    this.healthEvaluated = true;

    this.heartbeat = startHeartbeat({
      workerId: this.workerId,
      intervalMs: this.config.workerHeartbeatMs,
      // Stage E §5: publish current scanner subsystem health in metadata.
      // The health monitor is authoritative; before the first evaluation
      // completes we publish the safe DEGRADED representation (§5.1).
      metadataProvider: (): ScannerHealthMetadata => {
        if (!this.healthEvaluated) {
          return { scannerStatus: "DEGRADED", degradedReason: "HEALTH_STATE_UNKNOWN" };
        }
        if (!this.monitor.degraded) {
          return { scannerStatus: "HEALTHY", degradedReason: null };
        }
        return {
          scannerStatus: "DEGRADED",
          degradedReason: this.monitor.degradedReason ?? "UNSPECIFIED",
        };
      },
    });

    this.healthTimer = setInterval(() => {
      void this.monitor.tick().catch((err) =>
        this.anomaly("health_tick_error", { error: err instanceof Error ? err.message : String(err) })
      );
    }, HEALTH_PROBE_INTERVAL_MS);

    this.pollTimer = setInterval(() => {
      void this.claimLoop.pollCycle().catch((err) =>
        this.anomaly("poll_cycle_error", { error: err instanceof Error ? err.message : String(err) })
      );
    }, this.config.pollIntervalMs);

    // First poll immediately; subsequent polls ride the interval timer.
    void this.claimLoop.pollCycle().catch((err) =>
      this.anomaly("poll_cycle_error", { error: err instanceof Error ? err.message : String(err) })
    );
  }

  /** §10 graceful shutdown: stop dispatch, drain in-flight, STOPPED, disconnect. */
  async shutdown(): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.healthTimer) clearInterval(this.healthTimer);
    this.pollTimer = null;
    this.healthTimer = null;

    // Heartbeats continue while draining (§10.4).
    const pending = () => [...this.claimLoop.pendingOps()];
    const drained = await Promise.race([
      Promise.allSettled(pending()).then(() => true),
      delay(this.config.drainTimeoutMs).then(() => false),
    ]);

    if (!drained) {
      // Drain deadline: discard post-deadline outcomes (F4) and force-close
      // sessions so in-flight scans abort and unwind.
      this.discarding = true;
      for (const s of [...this.activeSessions]) {
        await s.close().catch(() => undefined);
      }
      await Promise.race([
        Promise.allSettled(pending()),
        delay(10_000),
      ]);
    }

    await this.heartbeat?.stop();
    this.heartbeat = null;
    await prisma.$disconnect();
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
