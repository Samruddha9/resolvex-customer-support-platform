/**
 * Stage 6D.5-E — scanner subsystem health evaluation
 * (contract v0.2 §4.3–4.7).
 *
 * Reads WorkerHeartbeat rows, identifies scan-worker records, derives
 * freshness against WORKER_STALE_MS, and aggregates scanner subsystem
 * health deterministically:
 *
 *   health-bearing set  = identified rows with status=ALIVE and fresh
 *                         lastBeatAt;
 *   informational set   = stale ALIVE + STOPPED rows (counts only).
 *
 * Aggregate: zero fresh workers ⇒ DEGRADED; any fresh worker with
 * DEGRADED or missing/malformed/unsupported metadata ⇒ DEGRADED; all
 * fresh workers valid HEALTHY ⇒ HEALTHY. Informational rows never
 * upgrade or downgrade the aggregate (crash-orphan safe).
 *
 * Aggregate-only output: no workerIds, hostnames, pids, business IDs or
 * infrastructure details are ever exposed.
 */
import { prisma } from "../../lib/prisma";
import { env } from "../../config/env";

// ---------------------------------------------------------------------------
// DTO (contract §4.7) — deterministic, aggregate-only
// ---------------------------------------------------------------------------

export type ScannerSubsystemStatus = "HEALTHY" | "DEGRADED";

export type WorkerLiveness = "ALIVE" | "STALE" | "STOPPED" | "NONE";

export interface ScannerHealthReport {
  /** Scanner subsystem health — the authoritative field for consumers. */
  scannerStatus: ScannerSubsystemStatus;
  /** Derived worker-liveness aggregate (distinct from scanner health). */
  workerLiveness: WorkerLiveness;
  /** Aggregate counts only — never per-worker identifiers. */
  workers: { active: number; stale: number; stopped: number };
  /** Bounded sanitized degraded-reason codes observed on fresh workers. */
  degradedReasons: string[];
  checkedAt: string;
}

// ---------------------------------------------------------------------------
// Row shape + injectable reader (unit-testable without a database)
// ---------------------------------------------------------------------------

export interface HeartbeatRow {
  workerId: string;
  status: string;
  lastBeatAt: Date;
  metadata: unknown;
}

export interface HeartbeatReader {
  /** All rows that could plausibly be scan-worker heartbeats. */
  findCandidates(): Promise<HeartbeatRow[]>;
}

const prismaHeartbeatReader: HeartbeatReader = {
  async findCandidates() {
    // Scan-worker rows are identified post-fetch: role metadata OR the
    // documented `scan-` workerId prefix (NBO-E3 — both paths fail safe).
    return prisma.workerHeartbeat.findMany({
      where: {
        OR: [
          { workerId: { startsWith: "scan-" } },
          { metadata: { path: ["role"], equals: "scan-worker" } },
        ],
      },
      select: { workerId: true, status: true, lastBeatAt: true, metadata: true },
    });
  },
};

// ---------------------------------------------------------------------------
// Identification and metadata validation
// ---------------------------------------------------------------------------

const WORKER_ID_PREFIX = "scan-";
const SCAN_WORKER_ROLE = "scan-worker";

function isScanWorkerRow(row: HeartbeatRow): boolean {
  const meta = row.metadata;
  if (meta !== null && typeof meta === "object" && !Array.isArray(meta)) {
    const role = (meta as Record<string, unknown>).role;
    if (role === SCAN_WORKER_ROLE) return true;
  }
  // Compatibility fallback for legacy/incomplete metadata (contract §4.3).
  return row.workerId.startsWith(WORKER_ID_PREFIX);
}

/** Bounded reason-code shape — mirrors the worker's published codes. */
const REASON_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
const MAX_REPORTED_REASONS = 8;

function sanitizeReason(value: unknown): string | null {
  if (typeof value !== "string" || !REASON_PATTERN.test(value)) return null;
  return value;
}

interface FreshWorkerAssessment {
  healthy: boolean;
  reason: string | null;
}

/**
 * Assess one fresh ALIVE worker's scanner metadata.
 * HEALTHY requires scannerStatus="HEALTHY" AND degradedReason null/absent
 * (NBO-E2: HEALTHY + non-null reason is malformed). DEGRADED requires a
 * bounded reason code. Anything else is malformed ⇒ contributes DEGRADED.
 */
function assessFreshWorker(metadata: unknown): FreshWorkerAssessment {
  if (metadata === null || typeof metadata !== "object" || Array.isArray(metadata)) {
    return { healthy: false, reason: "INVALID_METADATA" };
  }
  const m = metadata as Record<string, unknown>;
  const status = m.scannerStatus;
  const reason = m.degradedReason;

  if (status === "HEALTHY") {
    // NBO-E2: HEALTHY with a non-null degradedReason is malformed.
    return reason === null || reason === undefined
      ? { healthy: true, reason: null }
      : { healthy: false, reason: "INVALID_METADATA" };
  }
  if (status === "DEGRADED") {
    const bounded = sanitizeReason(reason);
    return { healthy: false, reason: bounded ?? "INVALID_REASON" };
  }
  // Missing, unsupported or non-string scannerStatus ⇒ malformed.
  return { healthy: false, reason: "INVALID_METADATA" };
}

// ---------------------------------------------------------------------------
// Aggregation (contract §4.5)
// ---------------------------------------------------------------------------

export interface EvaluateOptions {
  reader?: HeartbeatReader;
  /** Freshness threshold; defaults to env.workerStaleMs. */
  staleMs?: number;
  now?: () => number;
}

export async function evaluateScannerHealth(
  opts: EvaluateOptions = {}
): Promise<ScannerHealthReport> {
  const reader = opts.reader ?? prismaHeartbeatReader;
  const staleMs = opts.staleMs ?? env.workerStaleMs;
  const now = opts.now ?? Date.now;
  const cutoff = now() - staleMs;

  let rows: HeartbeatRow[];
  try {
    rows = await reader.findCandidates();
  } catch {
    // Database failure ⇒ safe degraded/unknown; never a false healthy,
    // never an unhandled exception (contract §4.6).
    return {
      scannerStatus: "DEGRADED",
      workerLiveness: "NONE",
      workers: { active: 0, stale: 0, stopped: 0 },
      degradedReasons: ["EVALUATION_ERROR"],
      checkedAt: new Date(now()).toISOString(),
    };
  }

  const identified = rows.filter(isScanWorkerRow);
  const fresh: HeartbeatRow[] = [];
  let staleCount = 0;
  let stoppedCount = 0;

  for (const row of identified) {
    const isFreshAlive =
      row.status === "ALIVE" && row.lastBeatAt.getTime() >= cutoff;
    if (isFreshAlive) {
      fresh.push(row);
    } else if (row.status === "ALIVE" || row.status === "STALE") {
      // Stale ALIVE (or a legacy persisted STALE) ⇒ informational only.
      staleCount += 1;
    } else if (row.status === "STOPPED") {
      stoppedCount += 1; // STOPPED ⇒ informational regardless of age
    }
    // Any other status value is ignored (defensive; enum has only 3 values).
  }

  // workerLiveness aggregate — distinct from scanner subsystem health.
  const workerLiveness: WorkerLiveness =
    fresh.length > 0 ? "ALIVE" : staleCount > 0 ? "STALE" : stoppedCount > 0 ? "STOPPED" : "NONE";

  // §4.5 rules 1–4, 6: aggregate over the health-bearing (fresh ALIVE) set.
  const reasons = new Set<string>();
  let allHealthy = fresh.length > 0;
  for (const row of fresh) {
    const assessment = assessFreshWorker(row.metadata);
    if (!assessment.healthy) {
      allHealthy = false;
      reasons.add(assessment.reason ?? "INVALID_METADATA");
    }
  }

  const scannerStatus: ScannerSubsystemStatus = allHealthy ? "HEALTHY" : "DEGRADED";
  if (scannerStatus === "DEGRADED" && reasons.size === 0) {
    reasons.add("NO_ACTIVE_WORKERS");
  }

  return {
    scannerStatus,
    workerLiveness,
    workers: { active: fresh.length, stale: staleCount, stopped: stoppedCount },
    degradedReasons: [...reasons].sort().slice(0, MAX_REPORTED_REASONS),
    checkedAt: new Date(now()).toISOString(),
  };
}
