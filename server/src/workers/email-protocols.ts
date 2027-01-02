/**
 * Phase 7A S3b — EmailDelivery claim protocol (frozen contract §4, §8).
 *
 * Head-of-line, lease/fencing claim primitives mirroring the proven
 * outbox-protocols.ts patterns (parameterized raw SQL, conditional
 * UPDATE ... RETURNING, caller-supplied transaction client).
 * Independently testable — no provider calls, template rendering, or
 * worker polling lives here.
 *
 * Semantics:
 * - Head of line: per non-null orderingKey, the earliest non-terminal
 *   delivery (by createdAt,id) blocks later deliveries in the same
 *   group. NULL orderingKey deliveries are independent (contract §12).
 * - Eligible claim states: QUEUED with nextAttemptAt NULL or <= now(),
 *   or SENDING with leaseUntil <= now() (expired lease reclaim).
 *   A live SENDING lease is never eligible.
 * - Every successful claim/reclaim sets status=SENDING, claimedBy,
 *   leaseUntil = now() + leaseMs, increments fencingToken AND attempts
 *   (attempts counts CLAIMS; EmailDeliveryAttempt rows count provider
 *   intents — the distinction is contract-mandated).
 * - Ownership = fencing token alone (contract §4): leaseUntil governs
 *   only reclaim eligibility, never ownership validity. Finalization
 *   after lease expiry but before any reclaim still commits.
 * - Exhaustion bound: attempts >= maxAttempts are never claim-eligible;
 *   sweepExhaustedEmailDeliveries() transitions them to FAILED_PERMANENT
 *   once their lease has expired (or immediately when QUEUED).
 *
 * TIMESTAMP RULE (inherited, binding): all delivery timestamp writes use
 * SQL now() expressions; no JS Date values are written to delivery
 * columns and no clock math runs on Prisma-read timestamps. Correctness
 * relies on a consistent database session TimeZone.
 */

import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";

export type Db = Prisma.TransactionClient | typeof prisma;

const rows = <T = Record<string, unknown>>(db: Db, q: Prisma.Sql) =>
  db.$queryRaw<T[]>(q);
const one = async <T = Record<string, unknown>>(db: Db, q: Prisma.Sql) =>
  (await rows<T>(db, q))[0] as T | undefined;

/** Default claim lease. Op2+Op3 are bounded by EMAIL_SEND_TIMEOUT_MS plus
 *  transaction time; 60s matches the outbox lease convention. */
export const EMAIL_DEFAULT_LEASE_MS = 60_000;

const TERMINAL: Prisma.Sql = Prisma.sql`('SENT','FAILED_PERMANENT','SUPPRESSED')`;

// ---------------------------------------------------------------------------
// Candidate discovery — lock-free scan (claim re-verifies under row lock)
// ---------------------------------------------------------------------------

export interface EmailDeliveryClaimCandidate {
  id: string;
  businessId: string | null;
  ticketId: string | null;
  kind: string;
  status: "QUEUED" | "SENDING";
  attempts: number;
  fencingToken: bigint;
  orderingKey: string | null;
}

/**
 * Lock-free candidate scan: deliveries that are (a) claim-eligible by
 * status and (b) head-of-line within their orderingKey group.
 *
 * Head-of-line: for non-null orderingKey, no earlier non-terminal
 * delivery (createdAt,id ordering) may exist in the same group.
 * NULL orderingKey ⇒ NOT EXISTS clause does not apply (independent).
 */
export async function emailDeliveryCandidates(
  limit: number,
  db: Db = prisma
): Promise<EmailDeliveryClaimCandidate[]> {
  return rows<EmailDeliveryClaimCandidate>(
    db,
    Prisma.sql`
      SELECT "id","businessId","ticketId","kind","status","attempts",
             "fencingToken","orderingKey"
      FROM "EmailDelivery" e
      WHERE (
          (e."status"='QUEUED'
            AND (e."nextAttemptAt" IS NULL OR e."nextAttemptAt" <= now()))
          OR (e."status"='SENDING' AND e."leaseUntil" <= now())
        )
        AND e."attempts" < e."maxAttempts"
        AND (
          e."orderingKey" IS NULL
          OR NOT EXISTS (
            SELECT 1 FROM "EmailDelivery" h
            WHERE h."orderingKey" = e."orderingKey"
              AND h."status" NOT IN ${TERMINAL}
              AND (h."createdAt" < e."createdAt"
                   OR (h."createdAt" = e."createdAt" AND h."id" < e."id"))
          )
        )
      ORDER BY e."createdAt", e."id"
      LIMIT ${limit}`
  );
}

// ---------------------------------------------------------------------------
// Atomic claim / reclaim
// ---------------------------------------------------------------------------

export interface EmailDeliveryClaim extends EmailDeliveryClaimCandidate {
  idempotencyKey: string;
  recipientEmail: string;
  recipientUserId: string | null;
  recipientCustomerId: string | null;
  notificationId: string | null;
  templateId: string;
  templateVersion: string;
  templateData: Prisma.JsonValue;
  claimedBy: string;
  leaseUntil: Date;
}

/**
 * Single-winner conditional claim. Re-verifies eligibility AND
 * head-of-line inside the UPDATE's WHERE — a candidate overtaken between
 * the lock-free scan and this call returns null (no stale overwrite;
 * row lock serializes concurrent claimants; loser's predicate fails).
 */
export async function claimEmailDelivery(
  db: Db,
  params: { deliveryId: string; workerId: string; leaseMs?: number }
): Promise<EmailDeliveryClaim | null> {
  const leaseMs = params.leaseMs ?? EMAIL_DEFAULT_LEASE_MS;
  const row = await one<EmailDeliveryClaim>(
    db,
    Prisma.sql`
      UPDATE "EmailDelivery" e
      SET "status"='SENDING',
          "claimedBy"=${params.workerId},
          "leaseUntil"=now() + ${leaseMs}::float8 * interval '1 millisecond',
          "fencingToken"=e."fencingToken" + 1,
          "attempts"=e."attempts" + 1
          -- nextAttemptAt is NOT NULL; left untouched while SENDING
          -- (status predicate already excludes it from candidacy).
      WHERE e."id"=${params.deliveryId}
        AND (
          (e."status"='QUEUED'
            AND (e."nextAttemptAt" IS NULL OR e."nextAttemptAt" <= now()))
          OR (e."status"='SENDING' AND e."leaseUntil" <= now())
        )
        AND e."attempts" < e."maxAttempts"
        AND (
          e."orderingKey" IS NULL
          OR NOT EXISTS (
            SELECT 1 FROM "EmailDelivery" h
            WHERE h."orderingKey" = e."orderingKey"
              AND h."status" NOT IN ${TERMINAL}
              AND (h."createdAt" < e."createdAt"
                   OR (h."createdAt" = e."createdAt" AND h."id" < e."id"))
          )
        )
      RETURNING e."id", e."businessId", e."ticketId", e."kind", e."status",
                e."attempts", e."fencingToken", e."orderingKey",
                e."idempotencyKey", e."recipientEmail", e."recipientUserId",
                e."recipientCustomerId", e."notificationId",
                e."templateId", e."templateVersion", e."templateData",
                e."claimedBy", e."leaseUntil"`
  );
  return row ?? null;
}

// ---------------------------------------------------------------------------
// Lease renewal — live leases only, same claim identity
// ---------------------------------------------------------------------------

/**
 * Extend the lease on a claim the caller still owns. Returns the new
 * leaseUntil, or null when ownership was lost — an expired lease cannot
 * be renewed; it must be reclaimed so fencingToken advances.
 */
export async function renewEmailLease(
  db: Db,
  params: {
    deliveryId: string;
    workerId: string;
    fencingToken: bigint;
    leaseMs?: number;
  }
): Promise<Date | null> {
  const leaseMs = params.leaseMs ?? EMAIL_DEFAULT_LEASE_MS;
  const row = await one<{ leaseUntil: Date }>(
    db,
    Prisma.sql`
      UPDATE "EmailDelivery"
      SET "leaseUntil"=now() + ${leaseMs}::float8 * interval '1 millisecond'
      WHERE "id"=${params.deliveryId}
        AND "status"='SENDING'
        AND "claimedBy"=${params.workerId}
        AND "fencingToken"=${params.fencingToken}
        AND "leaseUntil" > now()
      RETURNING "leaseUntil"`
  );
  return row?.leaseUntil ?? null;
}

// ---------------------------------------------------------------------------
// Fenced release — retryable outcomes (RETRYABLE / THROTTLED / TIMEOUT)
// ---------------------------------------------------------------------------

/**
 * Releases a claim back to QUEUED with a SQL-time nextAttemptAt, or marks
 * FAILED_PERMANENT when attempts are exhausted. Fenced on claim identity —
 * a lost claim updates nothing and returns "LOST_OWNERSHIP".
 *
 * `minDelaySeconds` is the provider Retry-After floor (contract D2):
 * nextAttemptAt = now() + GREATEST(backoff, floor) — the provider hint
 * can only delay, never accelerate, a retry.
 */
export async function releaseEmailClaim(
  db: Db,
  claim: EmailDeliveryClaim,
  opts: { minDelaySeconds?: number } = {}
): Promise<"RETRY" | "FAILED" | "LOST_OWNERSHIP"> {
  const floor = Math.max(0, opts.minDelaySeconds ?? 0);
  const row = (
    await db.$queryRaw<{ status: string }[]>(
      Prisma.sql`
        UPDATE "EmailDelivery"
        SET "status" = CASE
              WHEN "attempts" >= "maxAttempts" THEN 'FAILED_PERMANENT'::"EmailDeliveryStatus"
              ELSE 'QUEUED'::"EmailDeliveryStatus" END,
            -- nextAttemptAt is NOT NULL; terminal rows keep their value
            -- (status predicate excludes them from candidacy).
            "nextAttemptAt" = CASE
              WHEN "attempts" >= "maxAttempts" THEN "nextAttemptAt"
              ELSE now() + make_interval(secs => GREATEST(${backoffSeconds(claim.attempts)}, ${floor})) END,
            "terminalAt" = CASE
              WHEN "attempts" >= "maxAttempts" THEN now() ELSE "terminalAt" END,
            "lastErrorClass" = 'WORKER_RELEASE',
            "claimedBy" = CASE
              WHEN "attempts" >= "maxAttempts" THEN "claimedBy" ELSE NULL END,
            "leaseUntil" = CASE
              WHEN "attempts" >= "maxAttempts" THEN "leaseUntil" ELSE NULL END
        WHERE "id"=${claim.id}
          AND "status"='SENDING'
          AND "claimedBy"=${claim.claimedBy}
          AND "fencingToken"=${claim.fencingToken}
        RETURNING "status"`
    )
  )[0];
  if (!row) return "LOST_OWNERSHIP";
  return row.status === "FAILED_PERMANENT" ? "FAILED" : "RETRY";
}

/**
 * Bounded exponential backoff with ±25% jitter — identical policy to the
 * outbox (owner decision D2): 30s base, 900s cap.
 * `attempts` is the post-claim count.
 */
export function emailRetryDelaySeconds(attempts: number): number {
  const backoff = Math.min(30 * 2 ** Math.max(0, attempts - 1), 900);
  return backoff * (0.75 + Math.random() * 0.5);
}

// JS-side jittered backoff must be computed BEFORE the SQL — the SQL
// GREATEST() applies the provider floor on top of it.
function backoffSeconds(attempts: number): number {
  return emailRetryDelaySeconds(attempts);
}

// ---------------------------------------------------------------------------
// S3b — crash-loop exhaustion sweep
// ---------------------------------------------------------------------------

/**
 * Transitions exhausted deliveries to FAILED_PERMANENT. A delivery is
 * exhausted when attempts >= maxAttempts AND it is no longer workable:
 *   - QUEUED (retry budget already spent — defensive),
 *   - SENDING with an EXPIRED lease (worker crashed after the final
 *     allowed claim and can never finalize it).
 *
 * A live-leased SENDING delivery is never swept. The outer EPQ-guarded
 * predicates are re-evaluated against the newest committed row version,
 * so a delivery reclaimed or finalized while the sweep waited on its
 * row lock is skipped. Single winner either way.
 *
 * Returns the ids transitioned (bounded by `limit`, oldest first).
 */
export async function sweepExhaustedEmailDeliveries(
  limit = 100,
  db: Db = prisma
): Promise<string[]> {
  const result = await rows<{ id: string }>(
    db,
    Prisma.sql`
      UPDATE "EmailDelivery" e
      SET "status"='FAILED_PERMANENT'::"EmailDeliveryStatus",
          "terminalAt"=now(),
          "lastErrorClass"='EXHAUSTED'
      WHERE e."id" IN (
        SELECT s."id" FROM "EmailDelivery" s
        WHERE s."attempts" >= s."maxAttempts"
          AND (
            s."status"='QUEUED'
            OR (s."status"='SENDING' AND s."leaseUntil" <= now())
          )
        ORDER BY s."createdAt", s."id"
        LIMIT ${limit}
      )
      AND e."attempts" >= e."maxAttempts"
      AND (
        e."status"='QUEUED'
        OR (e."status"='SENDING' AND e."leaseUntil" <= now())
      )
      RETURNING e."id"`
  );
  return result.map((r) => r.id);
}
