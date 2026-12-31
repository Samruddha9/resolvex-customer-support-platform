/**
 * Stage 6D.5-B — cleanup driver (contract v0.4 §8.3–8.7).
 *
 * In-process scheduler alongside the 6D.4 upload-expiry sweeper (same
 * advisory-lock + per-candidate-isolation pattern). Each cycle, under a
 * single advisory xact lock:
 *
 *   1. S8 claim dispatch — due cleanup records ⇒ claim ⇒ §8.4 physical
 *      plan under ClaimContext ⇒ s8Complete / s8Fail.
 *   2. S9R dispatch — lastError='ACCOUNTING_UNDERFLOW' ⇒ reconcile.
 *   3. RECONCILING reset — stale (>10 min) ⇒ back to ACCOUNTING_UNDERFLOW.
 *   4. Requeue invocation — COMPLETED records with detected residue ⇒
 *      requeueCompletedCleanupRecord (§15).
 *   5. Orphan-charge reconciliation (§8.5 class 1) — terminal-attempt
 *      registry keys, boundAttachmentId NULL, no cleanup record ⇒
 *      stat(quarantine) ⇒ payload ⇒ chargeOrphan (S6/S7 preserved).
 *   6. CDP backfill (§8.5 class 2) — deleted attachments missing their
 *      cleanup record ⇒ createCdpCleanupRecord (NEVER chargeOrphan —
 *      bytes already in usedBytes).
 *   7. INFECTED purge (§8.7) — scanStatus='INFECTED' ∧ lastScannedAt
 *      >30 d ⇒ fenced logical delete + worker-actor audit, then CDP
 *      reason='INFECTED_RETENTION_EXPIRED'.
 *
 * Storage-dependent steps defer the whole sub-step when the storage
 * service is unavailable (absence/presence can never be proven);
 * DB-only steps (S9R, reset, class-2, purge) still run.
 */

import { hostname } from "node:os";
import { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { env } from "../../config/env";
import {
  cleanPath,
  quarantinePath,
  stagingObjectPath,
  parseStagingName,
  parseTmpTombstoneName,
  isStorageError,
} from "../../integrations/storage";
import type {
  ClaimContext,
  StorageService,
  StorageStat,
} from "../../integrations/storage";
import {
  s8Claim,
  s8Complete,
  s8Fail,
  s9r,
  newCuid,
  chargeOrphan,
} from "./protocols";
import { getStorageService } from "./storage-runtime";
import {
  createCdpCleanupRecord,
  requeueCompletedCleanupRecord,
} from "../../lib/db/attachment-cleanup";

/** Fixed advisory-lock key for the cleanup driver (distinct from 6D.4 sweep). */
const CLEANUP_LOCK_KEY = 6_421_005;

/** §8.5 bound — max orphan/backfill candidates per cycle. */
const DISCOVERY_BATCH = 25;
/** Per-cycle dispatch bounds for the record-driven steps. */
const DISPATCH_BATCH = 25;
/** §8.2 RECONCILING reset staleness. */
const RECONCILING_STALE_MINUTES = 10;
/** §8.7 / D25 — INFECTED quarantine retention. */
const INFECTED_RETENTION_DAYS = 30;
/** §14.0 fail backoff ceiling/floor: least(300, 30*2^attempts) seconds. */
const failBackoffSec = (attempts: number) =>
  Math.min(300, 30 * 2 ** Math.max(0, attempts));

const WORKER_ID = `cleanup-${hostname()}-${process.pid}`;

let timer: NodeJS.Timeout | null = null;
let running = false;

// ---------------------------------------------------------------------------
// Observability — structured anomaly events (console.error JSON, repo
// convention). Never logs secrets or payload content.
// ---------------------------------------------------------------------------

function anomaly(event: string, fields: Record<string, unknown>): void {
  console.error(
    JSON.stringify({ event: `attachment_cleanup_${event}`, workerId: WORKER_ID, ...fields })
  );
}

// ---------------------------------------------------------------------------
// Small DB helpers
// ---------------------------------------------------------------------------

const rows = <T = Record<string, unknown>>(q: Prisma.Sql) =>
  prisma.$queryRaw<T[]>(q);
const one = async <T = Record<string, unknown>>(q: Prisma.Sql) =>
  (await rows<T>(q))[0] as T | undefined;

interface CleanupRecordRow {
  id: string;
  businessId: string;
  storageKey: string;
  attemptId: string;
  bytes: bigint;
  status: string;
  attempts: number;
}

async function fetchCleanupRecord(cid: string): Promise<CleanupRecordRow | null> {
  return (await one<CleanupRecordRow>(
    Prisma.sql`SELECT "id","businessId","storageKey","attemptId","bytes","status","attempts"
      FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`
  )) ?? null;
}

// ---------------------------------------------------------------------------
// Storage listing helpers (read-only; StorageLister capability required)
// ---------------------------------------------------------------------------

/** All final names in `namespace/<biz>/` matching `pred`, paginated. */
async function listNames(
  storage: StorageService,
  namespace: "tmp" | "staging",
  businessId: string,
  pred: (name: string) => boolean
): Promise<string[]> {
  const out: string[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await storage.list(namespace, businessId, {
      cursor,
      limit: 500,
    });
    for (const e of page.entries) {
      if (e.kind === "file" && pred(e.name)) out.push(e.name);
    }
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return out;
}

/** §8.4 step-0 canonical stat: ambiguous results are plan-fatal. */
async function canonicalStat(
  storage: StorageService,
  path: string
): Promise<StorageStat> {
  let st: StorageStat;
  try {
    st = await storage.stat(path);
  } catch (err) {
    throw new PlanAmbiguous(`stat ${path} failed: ${String(err)}`, err);
  }
  if (st.kind === "invalid-marker") {
    throw new PlanAmbiguous(`stat ${path} = invalid-marker`);
  }
  if (st.kind === "tombstone" && st.version !== "v1") {
    throw new PlanAmbiguous(`stat ${path} = tombstone-${st.version}`);
  }
  return st;
}

const isGone = (st: StorageStat) =>
  st.kind === "absent" || (st.kind === "tombstone" && st.version === "v1");

/** Staging names belonging to this record's R8 boundary (key+attemptId). */
function boundaryNames(
  names: string[],
  storageKey: string,
  attemptId: string
): string[] {
  const out: string[] = [];
  for (const name of names) {
    const n = parseStagingName(name);
    if (n && n.storageKey === storageKey && n.attemptId === attemptId) out.push(name);
  }
  return out;
}

/** Tmp tomb-temp names owned by this cleanup record (cln tag). */
function recordTmpNames(names: string[], storageKey: string, recordId: string): string[] {
  const out: string[] = [];
  for (const name of names) {
    const t = parseTmpTombstoneName(name);
    if (t && t.storageKey === storageKey && t.tag === "cln" && t.ownerId === recordId) {
      out.push(name);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// §8.4 physical plan — ClaimContext authority only
// ---------------------------------------------------------------------------

/** Plan aborted on ambiguous storage state → record FAILED + retry. */
class PlanAmbiguous extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
  }
}
/** Plan completed mutations but residue remains → record FAILED + retry. */
class PlanIncomplete extends Error {}

/**
 * Execute the §8.4 physical plan for a live S8 claim. Returns normally
 * only when every canonical path is tombstone-v1/absent, the staging
 * boundary is empty and no record-owned tmp temps remain.
 */
async function executePhysicalPlan(
  storage: StorageService,
  rec: CleanupRecordRow,
  claimToken: string
): Promise<void> {
  const { businessId: biz, storageKey: key, attemptId } = rec;
  const ctx: ClaimContext = {
    authority: "cleanup-claim",
    cleanupRecordId: rec.id,
    fencingToken: claimToken,
    businessId: biz,
    storageKey: key,
  };
  const qPath = quarantinePath(biz, key);
  const cPath = cleanPath(biz, key);

  // -- Step 0: residue re-check. Ambiguous ⇒ fail (never guess). ----------
  const qStat = await canonicalStat(storage, qPath);
  const cStat = await canonicalStat(storage, cPath);
  const stagingAll = await listNames(storage, "staging", biz, (n) =>
    n.startsWith(`${key}.`)
  );

  // -- Step 1: staging residue (R8 boundary; stray same-attempt objects). --
  await storage.deleteStagingPrefix(stagingObjectPath(biz, key, attemptId), ctx);
  for (const name of boundaryNames(stagingAll, key, attemptId)) {
    // deleteStagingPrefix already covers every §8.1.2 boundary form;
    // deleteObject is the contract's stray-object path for anything the
    // prefix pass could not see (e.g. concurrently created residue).
    try {
      await storage.deleteObject(`staging/${biz}/${name}`, ctx);
    } catch (err) {
      if (isStorageError(err) && err.code === "CONTEXT_MISMATCH") {
        anomaly("staging_stray_denied", { cleanupRecordId: rec.id, name });
        continue;
      }
      throw err;
    }
  }
  // Same-key staging objects under a FOREIGN attemptId are outside this
  // record's authority — never silently deletable; anomaly only.
  for (const name of stagingAll) {
    const n = parseStagingName(name);
    if (n && n.storageKey === key && n.attemptId !== attemptId) {
      anomaly("staging_foreign_attempt_residue", {
        cleanupRecordId: rec.id,
        name,
        foreignAttemptId: n.attemptId,
      });
    }
  }

  // -- Steps 2–3: canonical quarantine + clean → tombstone-v1. ------------
  for (const [path, st] of [
    [qPath, qStat],
    [cPath, cStat],
  ] as const) {
    if (st.kind === "payload") {
      await storage.installTombstone(path, ctx);
    } else if (st.kind === "absent") {
      anomaly("canonical_absent", { cleanupRecordId: rec.id, path });
    }
    // tombstone-v1 ⇒ already clean, no-op.
  }

  // -- Step 4: tmp residue owned by this record (cln tomb-temps). ---------
  const tmpAll = await listNames(storage, "tmp", biz, (n) =>
    n.startsWith(`${key}.tomb-`)
  );
  for (const name of recordTmpNames(tmpAll, key, rec.id)) {
    await storage.deleteObject(`tmp/${biz}/${name}`, ctx);
  }

  // -- Step 5: confirm + complete. ----------------------------------------
  const qAfter = await canonicalStat(storage, qPath);
  const cAfter = await canonicalStat(storage, cPath);
  if (!isGone(qAfter) || !isGone(cAfter)) {
    throw new PlanIncomplete("canonical residue remains after plan");
  }
  const stagingAfter = await listNames(storage, "staging", biz, (n) =>
    n.startsWith(`${key}.`)
  );
  if (boundaryNames(stagingAfter, key, attemptId).length > 0) {
    throw new PlanIncomplete("staging boundary not empty after plan");
  }
  const tmpAfter = await listNames(storage, "tmp", biz, (n) =>
    n.startsWith(`${key}.tomb-`)
  );
  if (recordTmpNames(tmpAfter, key, rec.id).length > 0) {
    throw new PlanIncomplete("record-owned tmp temps remain after plan");
  }
}

// ---------------------------------------------------------------------------
// Step 1 — S8 claim dispatch
// ---------------------------------------------------------------------------

async function dispatchS8(storage: StorageService): Promise<void> {
  const due = await rows<{ id: string }>(
    Prisma.sql`SELECT "id" FROM "AttachmentCleanupRecord"
      WHERE (("status" IN ('PENDING','FAILED') AND ("nextRetryAt" IS NULL OR "nextRetryAt"<=now()))
          OR ("status"='RETRYING' AND "leaseExpiresAt"<=now()))
      ORDER BY "createdAt" LIMIT ${DISPATCH_BATCH}`
  );
  for (const { id: cid } of due) {
    try {
      const claim = await s8Claim(cid, WORKER_ID);
      if (!claim) continue; // lost the single-winner race
      const rec = await fetchCleanupRecord(cid);
      if (!rec) {
        anomaly("record_vanished_after_claim", { cleanupRecordId: cid });
        continue;
      }
      try {
        await executePhysicalPlan(storage, rec, claim.claimToken);
        await prisma.$transaction((tx) =>
          s8Complete(tx, {
            biz: rec.businessId,
            cid: rec.id,
            tok: claim.claimToken,
            bytes: Number(rec.bytes),
          })
        );
      } catch (planErr) {
        // Permanent only when the underlying authority/path binding is
        // impossible (CONTEXT_MISMATCH) — surfaced through PlanAmbiguous.cause.
        const underlying =
          planErr instanceof PlanAmbiguous ? planErr.cause : planErr;
        const permanent =
          isStorageError(underlying) && underlying.code === "CONTEXT_MISMATCH";
        const rc = await prisma.$transaction((tx) =>
          s8Fail(tx, {
            cid: rec.id,
            tok: claim.claimToken,
            err: planErr instanceof Error ? planErr.message.slice(0, 200) : "unknown",
            backoffSec: failBackoffSec(rec.attempts),
            permanent,
          })
        );
        if (rc === 0) {
          anomaly("fail_fence_lost", { cleanupRecordId: cid });
        } else {
          anomaly("plan_failed", {
            cleanupRecordId: cid,
            errorClass: planErr instanceof Error ? planErr.name : "unknown",
            permanent,
          });
        }
      }
    } catch (err) {
      anomaly("dispatch_error", {
        cleanupRecordId: cid,
        errorClass: err instanceof Error ? err.name : "unknown",
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Step 2 — S9R dispatch (§8.2)
// ---------------------------------------------------------------------------

async function dispatchS9R(): Promise<void> {
  const due = await rows<{ id: string; businessId: string; bytes: bigint }>(
    Prisma.sql`SELECT "id","businessId","bytes" FROM "AttachmentCleanupRecord"
      WHERE "lastError"='ACCOUNTING_UNDERFLOW'
      ORDER BY "updatedAt" LIMIT ${DISPATCH_BATCH}`
  );
  for (const r of due) {
    try {
      await prisma.$transaction((tx) =>
        s9r(tx, { biz: r.businessId, cid: r.id, bytes: Number(r.bytes) })
      );
    } catch (err) {
      anomaly("s9r_error", {
        cleanupRecordId: r.id,
        errorClass: err instanceof Error ? err.name : "unknown",
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Step 3 — RECONCILING reset (§8.2)
// ---------------------------------------------------------------------------

async function resetReconciling(): Promise<void> {
  const rc = await prisma.$executeRaw(
    Prisma.sql`UPDATE "AttachmentCleanupRecord"
      SET "lastError"='ACCOUNTING_UNDERFLOW',"updatedAt"=now()
      WHERE "id" IN (
        SELECT "id" FROM "AttachmentCleanupRecord"
        WHERE "lastError"='RECONCILING' AND "updatedAt" < now() - (${RECONCILING_STALE_MINUTES} || ' minutes')::interval
        LIMIT ${DISPATCH_BATCH})`
  );
  if (rc > 0) anomaly("reconciling_reset", { count: rc });
}

// ---------------------------------------------------------------------------
// Step 4 — requeue invocation (§8.3 step 4 / §15)
// ---------------------------------------------------------------------------

async function invokeRequeue(storage: StorageService): Promise<void> {
  const completed = await rows<{
    id: string;
    businessId: string;
    storageKey: string;
    attemptId: string;
  }>(
    Prisma.sql`SELECT "id","businessId","storageKey","attemptId" FROM "AttachmentCleanupRecord"
      WHERE "status"='COMPLETED' ORDER BY "updatedAt" LIMIT ${DISPATCH_BATCH}`
  );
  for (const r of completed) {
    try {
      // Residue detection (§8.4 step-0 semantics): payload where a
      // tombstone is expected, or non-empty staging boundary. Ambiguous
      // stats are NOT detected residue — skip without requeue.
      let residue = false;
      for (const path of [quarantinePath(r.businessId, r.storageKey), cleanPath(r.businessId, r.storageKey)]) {
        try {
          const st = await storage.stat(path);
          if (st.kind === "payload") residue = true;
        } catch {
          /* stat failure ⇒ cannot prove residue ⇒ skip */
        }
      }
      if (!residue) {
        const staging = await listNames(storage, "staging", r.businessId, (n) =>
          n.startsWith(`${r.storageKey}.`)
        );
        residue = boundaryNames(staging, r.storageKey, r.attemptId).length > 0;
      }
      if (!residue) continue;
      const rc = await requeueCompletedCleanupRecord(r.id);
      if (rc === 1) anomaly("requeued_residue", { cleanupRecordId: r.id });
    } catch (err) {
      anomaly("requeue_error", {
        cleanupRecordId: r.id,
        errorClass: err instanceof Error ? err.name : "unknown",
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Step 5 — §8.5 class 1: orphan-charge reconciliation
// ---------------------------------------------------------------------------

async function orphanChargeDispatch(storage: StorageService): Promise<void> {
  const candidates = await rows<{ key: string; businessId: string; attemptId: string }>(
    Prisma.sql`SELECT k."key", k."businessId", k."attemptId"
      FROM "StorageObjectKey" k
      JOIN "AttachmentUploadAttempt" a
        ON a."id" = k."attemptId" AND a."businessId" = k."businessId"
      WHERE k."boundAttachmentId" IS NULL
        AND a."status" IN ('COMPLETED','FAILED','EXPIRED','SUPERSEDED')
        -- §8.1 grammar guard (implementer-added): registry keys that fail
        -- the 48-hex grammar can never resolve to a valid storage path —
        -- stat() rejects them pre-FS, so they would error every cycle and
        -- permanently occupy the bounded candidate budget. Contract-valid
        -- keys (generateStorageKey) are unaffected.
        AND k."key" ~ '^[0-9a-f]{48}$'
        AND NOT EXISTS (
          SELECT 1 FROM "AttachmentCleanupRecord" c
          WHERE c."businessId" = k."businessId" AND c."storageKey" = k."key"
        )
      LIMIT ${DISCOVERY_BATCH}`
  );
  for (const c of candidates) {
    try {
      const st = await storage.stat(quarantinePath(c.businessId, c.key));
      if (st.kind === "payload") {
        const resRow = await prisma.attachmentStorageReservation
          .findUnique({ where: { attemptId: c.attemptId }, select: { bytes: true } })
          .catch(() => null);
        const reservationBytes = resRow ? Number(resRow.bytes) : null;
        await chargeOrphanDispatch(c, st.bytes, reservationBytes);
      } else if (st.kind !== "absent") {
        // tombstone / invalid-marker — ambiguous; defer + anomaly.
        anomaly("orphan_ambiguous_state", {
          storageKey: c.key,
          businessId: c.businessId,
          statKind: st.kind,
        });
      }
      // absent ⇒ nothing (contract §8.5).
    } catch (err) {
      anomaly("orphan_candidate_error", {
        storageKey: c.key,
        businessId: c.businessId,
        errorClass: err instanceof Error ? err.name : "unknown",
      });
    }
  }
}

async function chargeOrphanDispatch(
  c: { key: string; businessId: string; attemptId: string },
  bytes: number,
  reservationBytes: number | null
): Promise<void> {
  await chargeOrphan(
    {
      biz: c.businessId,
      key: c.key,
      attemptId: c.attemptId,
      provider: "local",
      bytes,
      cleanupId: newCuid(),
    },
    reservationBytes
  );
}

// ---------------------------------------------------------------------------
// Step 6 — §8.5 class 2: CDP backfill for deleted attachments
// ---------------------------------------------------------------------------

async function cdpBackfillDispatch(): Promise<void> {
  const candidates = await rows<{
    attachmentId: string;
    businessId: string;
    storageKey: string;
    systemDelete: boolean;
  }>(
    Prisma.sql`SELECT a."id" AS "attachmentId", a."businessId", a."storageKey",
        (a."deleteRequestedByUserId" IS NULL) AS "systemDelete"
      FROM "Attachment" a
      WHERE a."deletedAt" IS NOT NULL
        AND a."storageStatus" IN ('DELETE_PENDING','QUARANTINED','PROMOTION_PENDING','CLEAN','RECONCILIATION_REQUIRED')
        AND NOT EXISTS (
          SELECT 1 FROM "AttachmentCleanupRecord" c
          WHERE c."businessId" = a."businessId" AND c."storageKey" = a."storageKey"
        )
      LIMIT ${DISCOVERY_BATCH}`
  );
  for (const c of candidates) {
    try {
      // §8.5 "appropriate reason": system-initiated deletes (worker actor,
      // deleteRequestedByUserId NULL — the §8.7 purge shape) carry the
      // purge reason; user-initiated deletes carry STAFF_DELETED.
      await createCdpCleanupRecord(
        c.businessId,
        c.attachmentId,
        c.systemDelete ? "INFECTED_RETENTION_EXPIRED" : "STAFF_DELETED"
      );
    } catch (err) {
      anomaly("cdp_backfill_error", {
        attachmentId: c.attachmentId,
        businessId: c.businessId,
        errorClass: err instanceof Error ? err.name : "unknown",
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Step 7 — §8.7 INFECTED purge scheduler (OD-9 Option A)
// ---------------------------------------------------------------------------

async function infectedPurgeDispatch(): Promise<void> {
  const candidates = await rows<{ id: string; businessId: string }>(
    Prisma.sql`SELECT "id","businessId" FROM "Attachment"
      WHERE "scanStatus"='INFECTED'
        AND "lastScannedAt" < now() - (${INFECTED_RETENTION_DAYS} || ' days')::interval
        AND "deletedAt" IS NULL
      ORDER BY "lastScannedAt" LIMIT ${DISCOVERY_BATCH}`
  );
  for (const c of candidates) {
    try {
      // (1) Fenced system logical-delete + worker-actor audit, one tx.
      const purged = await prisma.$transaction(async (tx) => {
        const upd = await tx.$queryRaw<{ id: string }[]>`
          UPDATE "Attachment"
          SET "deletedAt"=now(), "deleteRequestedByUserId"=NULL,
              "storageStatus"='DELETE_PENDING', "updatedAt"=now()
          WHERE "id"=${c.id} AND "deletedAt" IS NULL AND "scanStatus"='INFECTED'
          RETURNING "id"`;
        if (upd.length === 0) return false;
        await tx.auditLog.create({
          data: {
            businessId: c.businessId,
            actorUserId: null,
            actorCustomerId: null,
            action: "ATTACHMENT_DELETION_REQUESTED",
            targetType: "ATTACHMENT",
            targetId: c.id,
            metadata: {
              reason: "INFECTED_RETENTION_EXPIRED",
              workerId: WORKER_ID,
            } as Prisma.InputJsonValue,
          },
        });
        return true;
      });
      if (!purged) continue; // raced — another producer won
      // (2) CDP record creation — post-commit autocommit (§8.6). A failure
      // here is recovered by the §8.5 class-2 backfill on a later cycle.
      try {
        await createCdpCleanupRecord(c.businessId, c.id, "INFECTED_RETENTION_EXPIRED");
      } catch (err) {
        anomaly("purge_cdp_failed", {
          attachmentId: c.id,
          businessId: c.businessId,
          errorClass: err instanceof Error ? err.name : "unknown",
        });
      }
    } catch (err) {
      anomaly("purge_error", {
        attachmentId: c.id,
        businessId: c.businessId,
        errorClass: err instanceof Error ? err.name : "unknown",
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Driver cycle
// ---------------------------------------------------------------------------

async function cleanupCycle(storage: StorageService | null): Promise<void> {
  // Contract §8.3 order. Storage-dependent steps run only when the
  // service is available (presence/absence can never be proven
  // otherwise); DB-only steps always run.
  if (storage) await dispatchS8(storage);
  await dispatchS9R();
  await resetReconciling();
  if (storage) await invokeRequeue(storage);
  if (storage) await orphanChargeDispatch(storage);
  await cdpBackfillDispatch();
  await infectedPurgeDispatch();
  if (!storage) anomaly("cycle_deferred_no_storage", {});
}

async function runCycle(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const storage = await getStorageService().catch(() => null);
    // Hold the advisory xact lock for the whole cycle; inner protocol
    // work runs in its own transactions on other connections.
    await prisma.$transaction(
      async (tx) => {
        const lock = await tx.$queryRaw<[{ pg_try_advisory_xact_lock: boolean }]>`
          SELECT pg_try_advisory_xact_lock(${CLEANUP_LOCK_KEY}) AS "pg_try_advisory_xact_lock"`;
        if (!lock[0]?.pg_try_advisory_xact_lock) return;
        await cleanupCycle(storage);
      },
      { timeout: 300_000, maxWait: 10_000 }
    );
  } catch (err) {
    if (!isStorageError(err)) {
      console.error("[6D.5] cleanup sweep cycle failed:", err);
    }
  } finally {
    running = false;
  }
}

/** Single cleanup cycle — exported for tests; production uses the timer. */
export async function runCleanupSweepOnce(): Promise<void> {
  await runCycle();
}

/** Start the periodic cleanup driver. Idempotent; unref'd timer. */
export function startCleanupDriver(): void {
  if (timer) return;
  const interval = env.cleanupSweepIntervalMs;
  if (!Number.isFinite(interval) || interval <= 0) return;
  timer = setInterval(() => {
    void runCycle();
  }, interval);
  timer.unref?.();
}

/** Stop the driver (tests/shutdown). */
export function stopCleanupDriver(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
