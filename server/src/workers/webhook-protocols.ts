/**
 * Phase 7A S3e — EmailWebhookEvent claim protocol (frozen contract
 * Rev 3.0 §15.1/§15.7).
 *
 * Mirrors the proven email-protocols.ts / outbox-protocols.ts patterns:
 * parameterized raw SQL, conditional UPDATE ... RETURNING,
 * caller-supplied transaction client. Independently testable — no
 * suppression writes or payload handling lives here.
 *
 * Semantics:
 * - Eligible claim states: RECEIVED with no live claim
 *   (claimedBy IS NULL OR leaseUntil <= now()), or FAILED whose
 *   nextAttemptAt has elapsed — both bounded by attempts < maxAttempts.
 *   A live lease is never eligible regardless of status.
 * - Claim does NOT change status: RECEIVED/FAILED are the only
 *   non-terminal states; claim identity = claimedBy + fencingToken +
 *   leaseUntil. fencingToken increments AND attempts increments on
 *   every successful claim (attempts counts CLAIMS).
 * - Ownership = fencing token alone (§15.1): leaseUntil governs only
 *   reclaim eligibility, never ownership validity.
 * - Fenced finalize marks PROCESSED/IGNORED (terminal) or FAILED
 *   (retryable with nextAttemptAt, or terminal when attempts exhausted).
 * - sweepExhaustedWebhookEvents() transitions attempts-exhausted rows
 *   stuck in RECEIVED (crash after final claim) to FAILED — they remain
 *   visible for operators, never silently dropped (§15.1).
 *
 * TIMESTAMP RULE (inherited, binding): all event timestamp writes use
 * SQL now() expressions; no JS Date values are written to event
 * columns and no clock math runs on Prisma-read timestamps.
 */

import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";

export type Db = Prisma.TransactionClient | typeof prisma;

const rows = <T = Record<string, unknown>>(db: Db, q: Prisma.Sql) =>
  db.$queryRaw<T[]>(q);
const one = async <T = Record<string, unknown>>(db: Db, q: Prisma.Sql) =>
  (await rows<T>(db, q))[0] as T | undefined;

/** Default claim lease — 60s matches the email/outbox lease convention. */
export const WEBHOOK_DEFAULT_LEASE_MS = 60_000;

/** Non-terminal statuses an event can be claimed from. */
const CLAIMABLE: Prisma.Sql = Prisma.sql`('RECEIVED','FAILED')`;

// ---------------------------------------------------------------------------
// Candidate discovery — lock-free scan (claim re-verifies under row lock)
// ---------------------------------------------------------------------------

export interface WebhookEventClaimCandidate {
  id: string;
  providerEventId: string;
  eventType: string;
  status: "RECEIVED" | "FAILED";
  attempts: number;
  fencingToken: bigint;
}

/**
 * Lock-free candidate scan: events that are claim-eligible by status,
 * retry schedule, and lease state. The claim re-verifies everything
 * under the row lock — a stale candidate simply fails to claim.
 */
export async function webhookEventCandidates(
  limit: number,
  db: Db = prisma
): Promise<WebhookEventClaimCandidate[]> {
  return rows<WebhookEventClaimCandidate>(
    db,
    Prisma.sql`
      SELECT "id","providerEventId","eventType","status","attempts",
             "fencingToken"
      FROM "EmailWebhookEvent" e
      WHERE e."status" IN ${CLAIMABLE}
        AND e."attempts" < e."maxAttempts"
        AND (e."claimedBy" IS NULL OR e."leaseUntil" <= now())
        AND (
          e."status" = 'RECEIVED'
          OR (e."status" = 'FAILED'
              AND e."nextAttemptAt" IS NOT NULL
              AND e."nextAttemptAt" <= now())
        )
      ORDER BY e."receivedAt", e."id"
      LIMIT ${limit}`
  );
}

// ---------------------------------------------------------------------------
// Atomic claim / reclaim
// ---------------------------------------------------------------------------

export interface WebhookEventClaim extends WebhookEventClaimCandidate {
  deliveryId: string | null;
  businessId: string | null;
  emailHash: string | null;
  providerMessageId: string | null;
  claimedBy: string;
  leaseUntil: Date;
  maxAttempts: number;
}

/**
 * Single-winner conditional claim. Re-verifies eligibility inside the
 * UPDATE's WHERE — a candidate overtaken between the lock-free scan and
 * this call returns null (row lock serializes concurrent claimants;
 * loser's predicate fails). Status is preserved (RECEIVED or FAILED).
 */
export async function claimWebhookEvent(
  db: Db,
  params: { eventId: string; workerId: string; leaseMs?: number }
): Promise<WebhookEventClaim | null> {
  const leaseMs = params.leaseMs ?? WEBHOOK_DEFAULT_LEASE_MS;
  const row = await one<WebhookEventClaim>(
    db,
    Prisma.sql`
      UPDATE "EmailWebhookEvent" e
      SET "claimedBy"=${params.workerId},
          "leaseUntil"=now() + ${leaseMs}::float8 * interval '1 millisecond',
          "fencingToken"=e."fencingToken" + 1,
          "attempts"=e."attempts" + 1
      WHERE e."id"=${params.eventId}
        AND e."status" IN ${CLAIMABLE}
        AND e."attempts" < e."maxAttempts"
        AND (e."claimedBy" IS NULL OR e."leaseUntil" <= now())
        AND (
          e."status" = 'RECEIVED'
          OR (e."status" = 'FAILED'
              AND e."nextAttemptAt" IS NOT NULL
              AND e."nextAttemptAt" <= now())
        )
      RETURNING e."id", e."providerEventId", e."eventType", e."status",
                e."attempts", e."fencingToken", e."deliveryId",
                e."businessId", e."emailHash", e."providerMessageId",
                e."claimedBy", e."leaseUntil", e."maxAttempts"`
  );
  return row ?? null;
}

// ---------------------------------------------------------------------------
// Fenced release — retryable failure (FAILED + backoff) or terminal FAILED
// ---------------------------------------------------------------------------

/**
 * Bounded exponential backoff with ±25% jitter — identical policy to the
 * email/outbox protocols (owner decision D2 lineage): 30s base, 900s cap.
 * `attempts` is the post-claim count.
 */
export function webhookRetryDelaySeconds(attempts: number): number {
  const backoff = Math.min(30 * 2 ** Math.max(0, attempts - 1), 900);
  return backoff * (0.75 + Math.random() * 0.5);
}

/**
 * Releases a claim after a processing failure: status=FAILED with a
 * SQL-time nextAttemptAt backoff, or terminal FAILED (nextAttemptAt
 * NULL) once attempts are exhausted. Fenced on claim identity — a lost
 * claim updates nothing and returns "LOST_OWNERSHIP".
 *
 * `errorSafe` is operator-facing diagnostic text only — callers MUST
 * pass sanitized values (no payloads, secrets, or key material).
 */
export async function releaseWebhookClaim(
  db: Db,
  claim: WebhookEventClaim,
  opts: { errorSafe?: string } = {}
): Promise<"RETRY" | "FAILED" | "LOST_OWNERSHIP"> {
  const errorSafe = (opts.errorSafe ?? "PROCESSING_ERROR").slice(0, 200);
  const row = (
    await db.$queryRaw<{ status: string }[]>(
      Prisma.sql`
        UPDATE "EmailWebhookEvent"
        SET "status"='FAILED'::"WebhookEventStatus",
            "nextAttemptAt" = CASE
              WHEN "attempts" >= "maxAttempts" THEN NULL
              ELSE now() + make_interval(secs => ${webhookRetryDelaySeconds(claim.attempts)}) END,
            "lastErrorSafe"=${errorSafe},
            "claimedBy"=NULL,
            "leaseUntil"=NULL
        WHERE "id"=${claim.id}
          AND "status" IN ${CLAIMABLE}
          AND "claimedBy"=${claim.claimedBy}
          AND "fencingToken"=${claim.fencingToken}
        RETURNING "status"`
    )
  )[0];
  if (!row) return "LOST_OWNERSHIP";
  return claim.attempts >= claim.maxAttempts ? "FAILED" : "RETRY";
}

// ---------------------------------------------------------------------------
// Crash-loop exhaustion sweep
// ---------------------------------------------------------------------------

/**
 * Transitions attempts-exhausted events to terminal FAILED. An event is
 * exhausted when attempts >= maxAttempts AND it is no longer workable:
 *   - RECEIVED with no live claim (worker crashed after the final
 *     allowed claim and can never finalize it), or
 *   - FAILED (already terminal-by-budget; sweep is idempotent).
 *
 * A live-leased row is never swept. Returns transitioned ids (bounded,
 * oldest first).
 */
export async function sweepExhaustedWebhookEvents(
  limit = 100,
  db: Db = prisma
): Promise<string[]> {
  const result = await rows<{ id: string }>(
    db,
    Prisma.sql`
      UPDATE "EmailWebhookEvent" e
      SET "status"='FAILED'::"WebhookEventStatus",
          "lastErrorSafe"='EXHAUSTED',
          "claimedBy"=NULL,
          "leaseUntil"=NULL
      WHERE e."id" IN (
        SELECT s."id" FROM "EmailWebhookEvent" s
        WHERE s."status" IN ${CLAIMABLE}
          AND s."attempts" >= s."maxAttempts"
          AND (s."claimedBy" IS NULL OR s."leaseUntil" <= now())
        ORDER BY s."receivedAt", s."id"
        LIMIT ${limit}
      )
      AND e."attempts" >= e."maxAttempts"
      AND (e."claimedBy" IS NULL OR e."leaseUntil" <= now())
      RETURNING e."id"`
  );
  return result.map((r) => r.id);
}
