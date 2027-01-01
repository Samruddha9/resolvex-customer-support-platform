/**
 * Phase 7A S2b-1 — NotificationOutboxEvent claim protocol.
 *
 * Head-of-line, lease/fencing claim primitives for the ticket outbox,
 * following the scan-protocols.ts conventions (parameterized raw SQL via
 * Prisma, conditional UPDATE ... RETURNING, caller-supplied transaction
 * client). Independently testable — no worker entrypoint, polling, or
 * processing lives here (S2c / S2b-2).
 *
 * Semantics:
 * - Head of line: the lowest `seq` whose status is non-terminal
 *   (PENDING or PROCESSING). DONE / SUPPRESSED / FAILED never block.
 * - Eligible claim states: PENDING with nextAttemptAt NULL or <= now(),
 *   or PROCESSING with leaseUntil <= now() (expired lease reclaim).
 *   A live PROCESSING lease is never eligible.
 * - Every successful claim/reclaim sets status=PROCESSING, claimedBy,
 *   leaseUntil = now() + leaseMs, increments fencingToken AND attempts
 *   (attempts counts claims; retry/backoff/exhaustion policy is S2b-2).
 * - Finalization is a conditional UPDATE fenced on id + status=PROCESSING
 *   + claimedBy + fencingToken; zero rows means lost ownership.
 * - Lease renewal extends only a LIVE lease held by the same
 *   claimedBy/fencingToken; an expired lease cannot be renewed — it must
 *   be reclaimed (which bumps fencingToken and strands the stale worker).
 * - Exhaustion bound (S2b-3): events with attempts >= maxAttempts are
 *   never claim-eligible; sweepExhaustedOutboxEvents() transitions them
 *   to FAILED once their lease has expired. This bounds crash-loops
 *   where a worker dies between claim and processing.
 *
 * TIMESTAMP RULE (mandatory, from the S2b-1 audit): all outbox timestamp
 * writes use SQL now() expressions; no JS Date values are ever written
 * to outbox columns and no clock math runs on Prisma-read timestamps.
 * This correctness relies on a consistent database session TimeZone
 * across all connections (TIMESTAMP columns have no absolute referent).
 *
 * S2c contract notes: the worker loop must call
 * sweepExhaustedOutboxEvents() periodically, must tolerate thrown
 * infrastructure exceptions from processOutboxClaim (a thrown error may
 * leave the claim held — lease expiry + reclaim is the recovery path),
 * and must supply a stable workerId.
 *
 * Future business-deactivation obligations (carried from S2b-2, binding
 * on whichever stage implements lifecycle transitions): deactivation
 * must atomically suppress PENDING + expired-PROCESSING outbox events,
 * gate new business mutations while inactive, coordinate with live
 * processing via the business→event lock order, and never replay
 * SUPPRESSED events after reactivation.
 *
 * No schema changes were required; all fields come from S1.
 */

import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";

export type Db = Prisma.TransactionClient | typeof prisma;

const rows = <T = Record<string, unknown>>(db: Db, q: Prisma.Sql) =>
  db.$queryRaw<T[]>(q);
const one = async <T = Record<string, unknown>>(db: Db, q: Prisma.Sql) =>
  (await rows<T>(db, q))[0] as T | undefined;

/** Default claim lease. Processing (recipient resolution + fan-out +
 *  finalize) is expected to be far shorter; S2c may tune per deployment. */
export const OUTBOX_DEFAULT_LEASE_MS = 60_000;

const TERMINAL: Prisma.Sql = Prisma.sql`('DONE','SUPPRESSED','FAILED')`;

// ---------------------------------------------------------------------------
// Candidate discovery — lock-free scan (claim re-verifies under row lock)
// ---------------------------------------------------------------------------

export interface OutboxClaimCandidate {
  id: string;
  businessId: string;
  ticketId: string;
  type: string;
  seq: number;
  status: "PENDING" | "PROCESSING";
  attempts: number;
  fencingToken: bigint;
}

/**
 * Lock-free candidate scan: events that are (a) claim-eligible by status
 * and (b) the lowest-seq non-terminal event for their ticket.
 *
 * Expired PROCESSING heads are discovered by the status predicate alone —
 * never by looking for a later event — so a crashed worker's last event
 * on a ticket is still reclaimable.
 *
 * A live-leased PROCESSING head makes later seqs ineligible via the
 * NOT EXISTS head check, even though they may themselves be PENDING-due.
 */
export async function outboxCandidates(
  limit: number,
  db: Db = prisma
): Promise<OutboxClaimCandidate[]> {
  return rows<OutboxClaimCandidate>(
    db,
    Prisma.sql`
      SELECT "id","businessId","ticketId","type","seq","status","attempts","fencingToken"
      FROM "NotificationOutboxEvent" e
      WHERE (
          (e."status"='PENDING'
            AND (e."nextAttemptAt" IS NULL OR e."nextAttemptAt" <= now()))
          OR (e."status"='PROCESSING' AND e."leaseUntil" <= now())
        )
        AND e."attempts" < e."maxAttempts"
        AND NOT EXISTS (
          SELECT 1 FROM "NotificationOutboxEvent" h
          WHERE h."ticketId" = e."ticketId"
            AND h."seq" < e."seq"
            AND h."status" NOT IN ${TERMINAL}
        )
      ORDER BY e."createdAt", e."id"
      LIMIT ${limit}`
  );
}

// ---------------------------------------------------------------------------
// Atomic claim / reclaim
// ---------------------------------------------------------------------------

export interface OutboxClaim extends OutboxClaimCandidate {
  payload: Prisma.JsonValue;
  claimedBy: string;
  leaseUntil: Date;
}

/**
 * Single-winner conditional claim. Re-verifies eligibility AND head-of-line
 * inside the UPDATE's WHERE, so a candidate that was overtaken between the
 * lock-free scan and this call simply returns null — no stale overwrite of
 * a newer claim is possible (row lock serializes concurrent claimants;
 * the loser's predicate no longer matches).
 */
export async function claimOutboxEvent(
  db: Db,
  params: { eventId: string; workerId: string; leaseMs?: number }
): Promise<OutboxClaim | null> {
  const leaseMs = params.leaseMs ?? OUTBOX_DEFAULT_LEASE_MS;
  const row = await one<OutboxClaim>(
    db,
    Prisma.sql`
      UPDATE "NotificationOutboxEvent" e
      SET "status"='PROCESSING',
          "claimedBy"=${params.workerId},
          "leaseUntil"=now() + ${leaseMs}::float8 * interval '1 millisecond',
          "fencingToken"=e."fencingToken" + 1,
          "attempts"=e."attempts" + 1,
          "nextAttemptAt"=NULL
      WHERE e."id"=${params.eventId}
        AND (
          (e."status"='PENDING'
            AND (e."nextAttemptAt" IS NULL OR e."nextAttemptAt" <= now()))
          OR (e."status"='PROCESSING' AND e."leaseUntil" <= now())
        )
        AND e."attempts" < e."maxAttempts"
        AND NOT EXISTS (
          SELECT 1 FROM "NotificationOutboxEvent" h
          WHERE h."ticketId" = e."ticketId"
            AND h."seq" < e."seq"
            AND h."status" NOT IN ${TERMINAL}
        )
      RETURNING e."id", e."businessId", e."ticketId", e."type", e."seq",
                e."payload", e."status", e."attempts", e."fencingToken",
                e."claimedBy", e."leaseUntil"`
  );
  return row ?? null;
}

// ---------------------------------------------------------------------------
// Lease renewal — live leases only, same claim identity
// ---------------------------------------------------------------------------

/**
 * Extend the lease on a claim the caller still owns. Returns the new
 * leaseUntil, or null when the claim was lost (reclaimed, finalized, or
 * lease already expired — an expired lease must be RECLAIMED so
 * fencingToken advances and stale workers are fenced out).
 */
export async function renewOutboxLease(
  db: Db,
  params: {
    eventId: string;
    workerId: string;
    fencingToken: bigint;
    leaseMs?: number;
  }
): Promise<Date | null> {
  const leaseMs = params.leaseMs ?? OUTBOX_DEFAULT_LEASE_MS;
  const row = await one<{ leaseUntil: Date }>(
    db,
    Prisma.sql`
      UPDATE "NotificationOutboxEvent"
      SET "leaseUntil"=now() + ${leaseMs}::float8 * interval '1 millisecond'
      WHERE "id"=${params.eventId}
        AND "status"='PROCESSING'
        AND "claimedBy"=${params.workerId}
        AND "fencingToken"=${params.fencingToken}
        AND "leaseUntil" > now()
      RETURNING "leaseUntil"`
  );
  return row?.leaseUntil ?? null;
}

// ---------------------------------------------------------------------------
// Fenced finalization — DONE / SUPPRESSED / FAILED
// ---------------------------------------------------------------------------

export type OutboxTerminalStatus = "DONE" | "SUPPRESSED" | "FAILED";

/**
 * Terminal transition fenced on claim ownership. Zero matching rows =
 * lost ownership (stale fencingToken or already finalized) → returns
 * false; the caller MUST treat that as failure, not success.
 * processedAt is stamped; claim fields are left as the audit record of
 * who last held the claim.
 */
export async function finalizeOutboxEvent(
  db: Db,
  params: {
    eventId: string;
    workerId: string;
    fencingToken: bigint;
    outcome: OutboxTerminalStatus;
  }
): Promise<boolean> {
  const row = await one<{ id: string }>(
    db,
    Prisma.sql`
      UPDATE "NotificationOutboxEvent"
      SET "status"=${params.outcome}::"OutboxStatus", "processedAt"=now()
      WHERE "id"=${params.eventId}
        AND "status"='PROCESSING'
        AND "claimedBy"=${params.workerId}
        AND "fencingToken"=${params.fencingToken}
      RETURNING "id"`
  );
  return row !== undefined;
}

// ---------------------------------------------------------------------------
// S2b-3 — crash-loop exhaustion sweep
// ---------------------------------------------------------------------------

/**
 * Transitions exhausted events to FAILED. An event is exhausted when
 * attempts >= maxAttempts AND it is no longer workable:
 *   - PENDING (retry budget already spent — releaseOutboxClaim only
 *     leaves PENDING while attempts < maxAttempts, so this is defensive),
 *   - PROCESSING with an EXPIRED lease (worker crashed after the final
 *     allowed claim and can never process it).
 *
 * A live-leased PROCESSING event is never swept — its owner may still
 * legitimately complete the attempt.
 *
 * Concurrency: the UPDATE row-locks each candidate; a concurrent claim
 * re-evaluates the predicate under EvalPlanQual — if the claim lands
 * first the lease becomes live and the row is skipped; if the sweep
 * lands first the claim's status/attempts predicates fail. Single
 * winner either way; FAILED is terminal and releases later seqs.
 * processedAt uses SQL now(); claim fields are retained as audit, same
 * convention as finalizeOutboxEvent.
 *
 * Returns the ids transitioned (bounded by `limit`, oldest first).
 */
export async function sweepExhaustedOutboxEvents(
  limit = 100,
  db: Db = prisma
): Promise<string[]> {
  const result = await rows<{ id: string }>(
    db,
    Prisma.sql`
      UPDATE "NotificationOutboxEvent" e
      SET "status"='FAILED'::"OutboxStatus", "processedAt"=now()
      WHERE e."id" IN (
        SELECT s."id" FROM "NotificationOutboxEvent" s
        WHERE s."attempts" >= s."maxAttempts"
          AND (
            s."status"='PENDING'
            OR (s."status"='PROCESSING' AND s."leaseUntil" <= now())
          )
        ORDER BY s."createdAt", s."id"
        LIMIT ${limit}
      )
      -- EPQ guard: the IN-subquery is materialized from the statement
      -- snapshot and is NOT re-evaluated after a lock wait. These outer
      -- predicates ARE re-evaluated against the newest committed row
      -- version, so an event finalized (DONE/SUPPRESSED/FAILED) or
      -- reclaimed while the sweep waited on its row lock is skipped.
      AND e."attempts" >= e."maxAttempts"
      AND (
        e."status"='PENDING'
        OR (e."status"='PROCESSING' AND e."leaseUntil" <= now())
      )
      RETURNING e."id"`
  );
  return result.map((r) => r.id);
}
