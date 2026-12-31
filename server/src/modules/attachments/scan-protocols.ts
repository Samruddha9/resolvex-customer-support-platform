/**
 * Stage 6D.5 — scan lifecycle DB protocols (contract v0.4 §6).
 *
 * SC0 claim release, SC1 scan claim, SC2 lease renewal, SC4 CLEAN verdict
 * (two-phase), SC5 INFECTED verdict, SC6 ERROR verdict, SC7
 * PROMOTION_PENDING recovery claim — plus the lock-free candidate scans
 * and the §6.6 retry-eligibility predicate shared with the future 6D.6
 * retry endpoint.
 *
 * Every verdict/claim protocol is fenced, idempotent and single-winner;
 * state transition + audit INSERT are atomic inside the caller-supplied
 * transaction (OD-10 / §6.11 — audit failure rolls back the transition).
 * Worker actor convention: actorUserId/actorCustomerId NULL,
 * metadata.workerId set (NBO-B / §11).
 *
 * Implementation form: parameterized raw SQL via Prisma, matching the
 * protocols.ts convention. These functions NEVER mutate
 * BusinessAttachmentUsage — scan never touches quota (§9.4).
 */

import { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { newCuid } from "./protocols";

export type Db = Prisma.TransactionClient | typeof prisma;

const rows = <T = Record<string, unknown>>(db: Db, q: Prisma.Sql) =>
  db.$queryRaw<T[]>(q);
const one = async <T = Record<string, unknown>>(db: Db, q: Prisma.Sql) =>
  (await rows<T>(db, q))[0] as T | undefined;
const exec = (db: Db, q: Prisma.Sql) => db.$executeRaw(q);

// ---------------------------------------------------------------------------
// §5.2/§6.6 — scan error classes and retry eligibility
// ---------------------------------------------------------------------------

/** Produced ScanErrorClass values (§5.2). CONNECT_TIMEOUT /
 *  SCANNER_UNAVAILABLE are reserved and never written. */
export type ScanErrorClass =
  | "SCAN_TIMEOUT"
  | "PROTOCOL_ERROR"
  | "MALFORMED_RESULT"
  | "SIZE_REJECTED"
  | "INTERNAL";

/** §6.6 — only these classes are manually retryable; SIZE_REJECTED is a
 *  deterministic rejection (the file can never pass). */
export const RECOVERABLE_SCAN_ERROR_CLASSES: ReadonlySet<string> = new Set([
  "SCAN_TIMEOUT",
  "PROTOCOL_ERROR",
  "MALFORMED_RESULT",
  "INTERNAL",
]);

/**
 * §6.6 auto-retry predicate — verbatim contract semantics:
 *   scanStatus='ERROR' AND scanAttempts<3 AND
 *   lastScannedAt <= now() - delay(scanAttempts), delay(1)=60s, delay(2)=300s.
 * The contract's explicit predicate carries no error-class filter; class
 * gating applies to MANUAL retry only (§6.6). Shared verbatim between the
 * SC1 claim UPDATE and the lock-free candidate scan.
 */
const ERROR_RETRY_PREDICATE = Prisma.sql`(
  "scanStatus"='ERROR' AND "scanAttempts"<3 AND "lastScannedAt" IS NOT NULL
  AND "lastScannedAt" <= now() - CASE WHEN "scanAttempts"=1
    THEN interval '60 seconds' ELSE interval '300 seconds' END
)`;

/** §6.6 — read-only manual-retry eligibility for the future 6D.6 endpoint.
 *  Class gate + ERROR status; the shared per-business 5-minute cooldown
 *  (D31) is enforced by that endpoint via ATTACHMENT_SCAN_RETRY_REQUESTED
 *  audit + lastScannedAt — not duplicated here. */
export async function manualRetryEligible(
  businessId: string,
  attachmentId: string
): Promise<boolean> {
  const row = await one<{ scanStatus: string; scanErrorClass: string | null }>(
    prisma,
    Prisma.sql`SELECT "scanStatus","scanErrorClass" FROM "Attachment"
      WHERE "id"=${attachmentId} AND "businessId"=${businessId}`
  );
  if (!row || row.scanStatus !== "ERROR") return false;
  return row.scanErrorClass !== null && RECOVERABLE_SCAN_ERROR_CLASSES.has(row.scanErrorClass);
}

// ---------------------------------------------------------------------------
// Worker-actor audit (§11, OD-10) — inside the caller's transaction.
// ---------------------------------------------------------------------------

type ScanAuditAction =
  | "ATTACHMENT_SCAN_STARTED"
  | "ATTACHMENT_SCAN_PASSED"
  | "ATTACHMENT_SCAN_FAILED"
  | "ATTACHMENT_SCAN_INFECTED";

async function scanAudit(
  db: Db,
  businessId: string,
  action: ScanAuditAction,
  attachmentId: string,
  workerId: string,
  metadata: Record<string, unknown> = {}
): Promise<void> {
  await (db as Prisma.TransactionClient).auditLog.create({
    data: {
      id: newCuid(),
      businessId,
      actorUserId: null,
      actorCustomerId: null,
      action,
      targetType: "ATTACHMENT",
      targetId: attachmentId,
      metadata: { workerId, ...metadata } as Prisma.InputJsonValue,
    },
  });
}

// ---------------------------------------------------------------------------
// §6.1 SC1 — scan claim (PENDING / ERROR-due / expired-lease reclaim)
// ---------------------------------------------------------------------------

export interface ScanClaimCandidate {
  id: string;
  businessId: string;
}

/**
 * Lock-free candidate scan for the claim driver (§6.1). Ordered oldest-first;
 * LIMIT bounded by the caller (contract D46: ≤5 per cycle). Does NOT mutate.
 * `db` defaults to the global client; Stage D passes the advisory-lock
 * transaction client so the SELECT runs on the lock's connection (v0.2 §2.1).
 */
export async function sc1Candidates(
  limit = 5,
  db: Db = prisma
): Promise<ScanClaimCandidate[]> {
  return rows<ScanClaimCandidate>(
    db,
    Prisma.sql`SELECT "id","businessId" FROM "Attachment"
      WHERE "deletedAt" IS NULL AND "storageStatus"='QUARANTINED' AND (
        "scanStatus"='PENDING'
        OR ${ERROR_RETRY_PREDICATE}
        OR ("scanStatus"='SCANNING' AND "scanLeaseExpiresAt"<=now())
      )
      ORDER BY "createdAt","id" LIMIT ${limit}`
  );
}

export interface ScanClaim {
  attachmentId: string;
  scanLeaseToken: string;
  scanLeaseExpiresAt: Date;
  scanAttempts: number;
  storageKey: string;
  sizeBytes: number;
  filename: string;
  mimeType: string;
}

/**
 * SC1 claim — MUST run inside prisma.$transaction (claim UPDATE +
 * ATTACHMENT_SCAN_STARTED audit are one atomic unit, §6.11).
 * Returns the claim row on win, null on rc=0 (lost race / ineligible).
 */
export async function sc1Claim(
  db: Db,
  p: { biz: string; aid: string; workerId: string }
): Promise<ScanClaim | null> {
  const claimed = await rows<{
    scanLeaseToken: string;
    scanLeaseExpiresAt: Date;
    scanAttempts: number;
    storageKey: string;
    sizeBytes: number;
    filename: string;
    mimeType: string;
  }>(
    db,
    Prisma.sql`UPDATE "Attachment"
      SET "scanStatus"='SCANNING',
          "scanLeaseToken"='scn_'||replace(gen_random_uuid()::text,'-',''),
          "scanLeaseExpiresAt"=now()+interval '5 minutes',
          "scanStartedAt"=now(),
          "scanAttempts"="scanAttempts"+1,
          "updatedAt"=now()
      WHERE "id"=${p.aid} AND "businessId"=${p.biz}
        AND "deletedAt" IS NULL
        AND "storageStatus"='QUARANTINED'
        AND (
          ("scanStatus"='PENDING')
          OR ${ERROR_RETRY_PREDICATE}
          OR ("scanStatus"='SCANNING' AND "scanLeaseExpiresAt"<=now())
        )
      RETURNING "scanLeaseToken","scanLeaseExpiresAt","scanAttempts","storageKey","sizeBytes","filename","mimeType"`
  );
  const c = claimed[0];
  if (!c) return null;
  await scanAudit(db, p.biz, "ATTACHMENT_SCAN_STARTED", p.aid, p.workerId, {
    attempt: c.scanAttempts,
  });
  return { attachmentId: p.aid, ...c };
}

// ---------------------------------------------------------------------------
// §6.7 SC0 — claim release (pre-scan abort only; refunds the attempt)
// ---------------------------------------------------------------------------

/**
 * SC0 — restores exact pre-claim state: lastScannedAt IS NULL ⇒ PENDING,
 * else ERROR (scanErrorClass/lastScannedAt preserved); attempt refunded.
 * NEVER used after the INSTREAM command is accepted (§6.7). rc=1 required.
 */
export async function sc0Release(
  db: Db,
  p: { aid: string; tok: string }
): Promise<boolean> {
  const rc = await exec(
    db,
    Prisma.sql`UPDATE "Attachment"
      SET "scanStatus"=(CASE WHEN "lastScannedAt" IS NULL THEN 'PENDING' ELSE 'ERROR' END)::"AttachmentScanStatus",
          "scanAttempts"=GREATEST("scanAttempts"-1,0),
          "scanLeaseToken"=NULL,"scanLeaseExpiresAt"=NULL,"updatedAt"=now()
      WHERE "id"=${p.aid} AND "scanStatus"='SCANNING'
        AND "scanLeaseToken"=${p.tok} AND "scanLeaseExpiresAt">now()
        AND "deletedAt" IS NULL`
  );
  return rc === 1;
}

// ---------------------------------------------------------------------------
// §6.2 SC2 — lease renewal (60 s heartbeat; covers SCANNING and
// CLEAN+PROMOTION_PENDING recovery)
// ---------------------------------------------------------------------------

export async function sc2Renew(db: Db, p: { aid: string; tok: string }): Promise<boolean> {
  const rc = await exec(
    db,
    Prisma.sql`UPDATE "Attachment"
      SET "scanLeaseExpiresAt"=now()+interval '5 minutes',"updatedAt"=now()
      WHERE "id"=${p.aid}
        AND ("scanStatus"='SCANNING'
             OR ("scanStatus"='CLEAN' AND "storageStatus"='PROMOTION_PENDING'))
        AND "scanLeaseToken"=${p.tok} AND "scanLeaseExpiresAt">now()`
  );
  return rc === 1;
}

// ---------------------------------------------------------------------------
// §6.4 SC4 — CLEAN verdict, two-phase (D64)
// ---------------------------------------------------------------------------

/**
 * SC4 Phase A — verdict + PROMOTION_PENDING in one tx with
 * ATTACHMENT_SCAN_PASSED audit (§6.11). Token retained; lease refreshed to
 * a full 5-minute window (NBO-C). rc=1 required else rollback.
 * MUST run inside prisma.$transaction.
 */
export async function sc4PhaseA(
  db: Db,
  p: { biz: string; aid: string; tok: string; workerId: string }
): Promise<boolean> {
  const done = await rows<{ id: string }>(
    db,
    Prisma.sql`UPDATE "Attachment"
      SET "scanStatus"='CLEAN',"storageStatus"='PROMOTION_PENDING',
          "scanLeaseExpiresAt"=now()+interval '5 minutes',
          "lastScannedAt"=now(),"updatedAt"=now()
      WHERE "id"=${p.aid} AND "scanStatus"='SCANNING'
        AND "scanLeaseToken"=${p.tok} AND "scanLeaseExpiresAt">now()
        AND "deletedAt" IS NULL
      RETURNING "id"`
  );
  if (done.length !== 1) return false;
  await scanAudit(db, p.biz, "ATTACHMENT_SCAN_PASSED", p.aid, p.workerId);
  return true;
}

/**
 * SC4 Phase C — promotion completion. Intentionally has NO lease-expiry
 * predicate (v0.3/NBO-1): an expired-but-unreclaimed worker may finish
 * already-verified promotion; only SC7 token rotation revokes authority.
 */
export async function sc4PhaseC(db: Db, p: { aid: string; tok: string }): Promise<boolean> {
  const rc = await exec(
    db,
    Prisma.sql`UPDATE "Attachment"
      SET "storageStatus"='CLEAN',"scanLeaseToken"=NULL,"scanLeaseExpiresAt"=NULL,"updatedAt"=now()
      WHERE "id"=${p.aid} AND "storageStatus"='PROMOTION_PENDING'
        AND "scanStatus"='CLEAN' AND "scanLeaseToken"=${p.tok}`
  );
  return rc === 1;
}

// ---------------------------------------------------------------------------
// §6.5 SC5 — INFECTED verdict (terminal)
// ---------------------------------------------------------------------------

/**
 * SC5 — scanStatus=INFECTED, tokens cleared, storageStatus stays
 * QUARANTINED. Terminal: SC1 never reclaims. MUST run inside
 * prisma.$transaction (verdict + ATTACHMENT_SCAN_INFECTED audit, §6.11).
 * Signature names are never persisted (§6.5).
 */
export async function sc5Infected(
  db: Db,
  p: { biz: string; aid: string; tok: string; workerId: string }
): Promise<boolean> {
  const done = await rows<{ id: string }>(
    db,
    Prisma.sql`UPDATE "Attachment"
      SET "scanStatus"='INFECTED',"scanLeaseToken"=NULL,"scanLeaseExpiresAt"=NULL,
          "lastScannedAt"=now(),"updatedAt"=now()
      WHERE "id"=${p.aid} AND "scanStatus"='SCANNING'
        AND "scanLeaseToken"=${p.tok} AND "scanLeaseExpiresAt">now()
        AND "deletedAt" IS NULL
      RETURNING "id"`
  );
  if (done.length !== 1) return false;
  await scanAudit(db, p.biz, "ATTACHMENT_SCAN_INFECTED", p.aid, p.workerId);
  return true;
}

// ---------------------------------------------------------------------------
// §6.6 SC6 — ERROR verdict + retry eligibility
// ---------------------------------------------------------------------------

/**
 * SC6 — scanStatus=ERROR + scanErrorClass, tokens cleared. MUST run inside
 * prisma.$transaction (verdict + ATTACHMENT_SCAN_FAILED audit {errorClass,
 * attempt}, §6.11/§11).
 */
export async function sc6Error(
  db: Db,
  p: { biz: string; aid: string; tok: string; errorClass: ScanErrorClass; workerId: string }
): Promise<boolean> {
  const done = await rows<{ id: string; scanAttempts: number }>(
    db,
    Prisma.sql`UPDATE "Attachment"
      SET "scanStatus"='ERROR',"scanErrorClass"=${p.errorClass},
          "scanLeaseToken"=NULL,"scanLeaseExpiresAt"=NULL,
          "lastScannedAt"=now(),"updatedAt"=now()
      WHERE "id"=${p.aid} AND "scanStatus"='SCANNING'
        AND "scanLeaseToken"=${p.tok} AND "scanLeaseExpiresAt">now()
        AND "deletedAt" IS NULL
      RETURNING "id","scanAttempts"`
  );
  const d = done[0];
  if (!d) return false;
  await scanAudit(db, p.biz, "ATTACHMENT_SCAN_FAILED", p.aid, p.workerId, {
    errorClass: p.errorClass,
    attempt: d.scanAttempts,
  });
  return true;
}

// ---------------------------------------------------------------------------
// §6.8 SC7 — PROMOTION_PENDING recovery claim (F-02)
// ---------------------------------------------------------------------------

export interface Sc7Candidate {
  id: string;
  businessId: string;
  storageKey: string;
  sizeBytes: number;
  filename: string;
  mimeType: string;
}

/** Lock-free SC7 candidate scan — CLEAN+PROMOTION_PENDING residue whose
 *  lease is absent or expired; ORDER BY updatedAt, bounded LIMIT.
 *  `db` defaults to the global client; Stage D passes the advisory-lock
 *  transaction client so the SELECT runs on the lock's connection (v0.2 §2.1). */
export async function sc7Candidates(
  limit = 5,
  db: Db = prisma
): Promise<Sc7Candidate[]> {
  return rows<Sc7Candidate>(
    db,
    Prisma.sql`SELECT "id","businessId","storageKey","sizeBytes","filename","mimeType"
      FROM "Attachment"
      WHERE "scanStatus"='CLEAN' AND "storageStatus"='PROMOTION_PENDING'
        AND "deletedAt" IS NULL
        AND ("scanLeaseExpiresAt" IS NULL OR "scanLeaseExpiresAt"<=now())
      ORDER BY "updatedAt" LIMIT ${limit}`
  );
}

export interface Sc7Claim {
  attachmentId: string;
  businessId: string;
  scanLeaseToken: string;
  scanLeaseExpiresAt: Date;
  storageKey: string;
  sizeBytes: number;
}

/**
 * SC7 claim — token rotation fences the previous worker; does NOT touch
 * scanStatus/scanAttempts/lastScannedAt/scanErrorClass. No audit event —
 * the caller logs an anomaly-level operational event
 * (metadata.recovery="promotion", §6.8). rc=1 ⇒ won.
 */
export async function sc7Claim(db: Db, p: { biz: string; aid: string }): Promise<Sc7Claim | null> {
  const claimed = await rows<{
    scanLeaseToken: string;
    scanLeaseExpiresAt: Date;
    storageKey: string;
    businessId: string;
    sizeBytes: number;
  }>(
    db,
    Prisma.sql`UPDATE "Attachment"
      SET "scanLeaseToken"='scn_'||replace(gen_random_uuid()::text,'-',''),
          "scanLeaseExpiresAt"=now()+interval '5 minutes',"updatedAt"=now()
      WHERE "id"=${p.aid} AND "businessId"=${p.biz}
        AND "scanStatus"='CLEAN' AND "storageStatus"='PROMOTION_PENDING'
        AND "deletedAt" IS NULL
        AND ("scanLeaseExpiresAt" IS NULL OR "scanLeaseExpiresAt"<=now())
      RETURNING "scanLeaseToken","scanLeaseExpiresAt","storageKey","businessId","sizeBytes"`
  );
  const c = claimed[0];
  if (!c) return null;
  return { attachmentId: p.aid, ...c };
}

/**
 * SC7 ambiguity outcome — byte-different clean object or missing source:
 * storageStatus='RECONCILIATION_REQUIRED', tokens RETAINED for
 * investigation (§6.8 step 2). Fenced on live claim token; never
 * force-completes unverified bytes.
 */
export async function sc7ReconciliationRequired(
  db: Db,
  p: { biz: string; aid: string; tok: string }
): Promise<boolean> {
  const rc = await exec(
    db,
    Prisma.sql`UPDATE "Attachment"
      SET "storageStatus"='RECONCILIATION_REQUIRED',"updatedAt"=now()
      WHERE "id"=${p.aid} AND "businessId"=${p.biz}
        AND "scanStatus"='CLEAN' AND "storageStatus"='PROMOTION_PENDING'
        AND "scanLeaseToken"=${p.tok} AND "deletedAt" IS NULL`
  );
  return rc === 1;
}
