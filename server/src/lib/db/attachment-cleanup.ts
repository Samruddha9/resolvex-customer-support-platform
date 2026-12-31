/**
 * Stage 6D.3 — §15 cleanup-record requeue helper (contract §15, §13.7).
 *
 * The ONLY COMPLETED→PENDING transition and the REQUIRED first step when
 * reconciliation detects residue on a COMPLETED record. After commit the
 * record enters the standard v1.10 §14.11 claim predicate; the winning
 * claimant receives a fresh claimToken + 5-min lease and only then may
 * execute R7/R8.
 *
 * Exactly-once accounting preserved: both charge flags reset TOGETHER
 * (CHECK constraint), each subsequent charge claim/decrement pair remains
 * single-winner via the v1.10 flag predicates.
 */

import { randomInt } from "node:crypto";
import { prisma } from "../prisma";

/** Cuid-shaped id (grammar ^c[a-z0-9]{20,32}$) for raw-SQL inserts. */
function newCuid(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  let s = "c";
  for (let i = 0; i < 24; i++) s += alphabet[randomInt(36)];
  return s;
}

/**
 * §15 requeue — verbatim contract SQL semantics:
 *   status 'COMPLETED'→'PENDING', claim fields cleared,
 *   lastError='RECONCILE_RESIDUE', both charge flags=false.
 * rc-assert 1: returns the number of rows updated (0 or 1) —
 * single-winner; concurrent requeue ⇒ exactly one rc=1.
 */
export async function requeueCompletedCleanupRecord(
  cleanupRecordId: string
): Promise<number> {
  return prisma.$executeRaw`
    UPDATE "AttachmentCleanupRecord"
    SET "status"='PENDING', "claimToken"=NULL, "leaseExpiresAt"=NULL, "claimedBy"=NULL,
        "nextRetryAt"=NULL, "lastError"='RECONCILE_RESIDUE',
        "chargedToUsage"=false, "chargedFromReservation"=false, "updatedAt"=now()
    WHERE "id"=${cleanupRecordId} AND "status"='COMPLETED'
  `;
}

/**
 * Stage 6D.5 §8.6 — Committed-attachment cleanup record creation (CDP).
 *
 * INSERT...SELECT pre-charged record (`chargedToUsage=true`,
 * `chargedFromReservation=false` at INSERT — S3 already moved the bytes
 * into usedBytes); `ON CONFLICT ("storageKey") DO NOTHING` + identity
 * verification on conflict. Autocommit single statement — no partial
 * state; a failed INSERT leaves nothing.
 *
 * Shared by every committed-attachment deletion producer: 6D.6 staff
 * delete (`reason='STAFF_DELETED'`), the 6D.5 §8.5 class-2 backfill, and
 * the §8.7 INFECTED purge (`reason='INFECTED_RETENTION_EXPIRED'`).
 *
 * Throws on identity mismatch — caller decides whether to surface or
 * defer to the §8.5 class-2 backfill.
 */
export async function createCdpCleanupRecord(
  businessId: string,
  attachmentId: string,
  reason: string
): Promise<void> {
  const cid = newCuid();
  const inserted = await prisma.$queryRaw<
    { id: string; status: string; chargedToUsage: boolean; chargedFromReservation: boolean; bytes: bigint; attemptId: string }[]
  >`
    INSERT INTO "AttachmentCleanupRecord"
      ("id","businessId","storageKey","attemptId","storageProvider","bytes","reason",
       "status","attempts","chargedToUsage","chargedFromReservation","createdAt","updatedAt")
    SELECT ${cid}, a."businessId", a."storageKey", a."uploadAttemptId", a."storageProvider",
           a."sizeBytes", ${reason}, 'PENDING', 0, true, false, now(), now()
    FROM "Attachment" a
    WHERE a."id"=${attachmentId} AND a."businessId"=${businessId}
      AND a."deletedAt" IS NOT NULL
    ON CONFLICT ("storageKey") DO NOTHING
    RETURNING "id","status","chargedToUsage","chargedFromReservation","bytes","attemptId"
  `;
  if (inserted.length === 1) return;

  // Conflict path: verify identity of the existing record (§8.6).
  const att = await prisma.attachment.findUniqueOrThrow({
    where: { id: attachmentId },
    select: { businessId: true, storageKey: true, uploadAttemptId: true, sizeBytes: true, storageProvider: true },
  });
  const existing = await prisma.attachmentCleanupRecord.findUnique({
    where: { storageKey: att.storageKey },
    select: { businessId: true, attemptId: true, bytes: true, storageProvider: true, status: true },
  });
  const identityOk =
    existing !== null &&
    existing.businessId === att.businessId &&
    existing.attemptId === att.uploadAttemptId &&
    Number(existing.bytes) === att.sizeBytes &&
    existing.storageProvider === att.storageProvider;
  if (!identityOk) {
    // Anomaly + abort — never silently adopt a foreign record (§8.6).
    console.error(
      JSON.stringify({
        event: "attachment_cdp_identity_mismatch",
        attachmentId,
        businessId,
      })
    );
    throw new Error("CDP cleanup-record identity mismatch");
  }
  // COMPLETED ⇒ already-cleaned no-op; non-COMPLETED ⇒ standard chain owns it.
}
