/**
 * Phase 7A S3f — email retention sweeper (contract Rev 3.2 §16.4/§16.5;
 * D-S3f-2, D-S3f-3, D-S3f-6; audit constraints B/D).
 *
 * Purges, strictly older than 90 days (UTC wall-digit cutoff identical
 * to the S2d notification sweeper — see its header for the clock-domain
 * rationale):
 *
 *   1. EmailDelivery — terminal statuses only
 *      (SENT/FAILED_PERMANENT/SUPPRESSED), legalHold=false, no live
 *      worker claim/lease. Attempts and EmailDeliverySecret cascade.
 *      QUEUED/SENDING are NEVER purged for age — abandoned
 *      non-terminal rows remain visible for operators (§16.4).
 *   2. EmailWebhookEvent — ALL persisted statuses on receivedAt,
 *      excluding live-leased events. The 90-day boundary is
 *      unconditional; abandoned events are not preserved (§16.4).
 *   3. EmailDeliveryAttempt — independently when the parent delivery
 *      is absent or legalHold=false AND the parent has no live
 *      claim/lease (constraint B). legalHold deliveries retain their
 *      attempts; delivery deletion still cascades attempts (§16.4).
 *
 * EmailSuppression is NEVER touched (D-B3) — suppression rows survive
 * webhook-event purge via sourceEventId→SetNull and cross-business /
 * post-business-deletion matching is unaffected.
 *
 * Guarantees (mirroring the S2d precedent):
 * - Single-runner: pg_try_advisory_xact_lock(6_421_008) — dedicated key;
 *   notification sweeper 6_421_007 and all other sweep/worker keys are
 *   not reused. Lock loss ⇒ the whole cycle is skipped.
 * - Bounded: each DELETE statement removes at most BATCH_SIZE rows and
 *   a whole cycle performs at most MAX_BATCHES_PER_CYCLE statements
 *   TOTAL — the budget is shared across the delivery, attempt and
 *   webhook-event phases and does not reset between them, so a large
 *   backlog drains over successive cycles (max 10,000 rows/cycle).
 * - Eligibility predicates appear in BOTH the inner SELECT and the
 *   outer DELETE WHERE, so a worker claim committing between subquery
 *   evaluation and row delete (READ COMMITTED EPQ re-check) cannot be
 *   swept.
 * - leaseUntil liveness uses the workers' own clock domain
 *   (`leaseUntil <= now()`, SQL now() digits — claim protocols write
 *   leaseUntil via SQL now()+interval); createdAt/receivedAt cutoffs
 *   use the UTC wall-digit domain Prisma writes.
 * - Structured logs carry counts and the event name only — never
 *   recipient addresses, secrets, or erased personal data (constraint D).
 * - A failed cycle is logged and the next interval retries.
 */

import { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { env } from "../../config/env";

/** Fixed advisory-lock key for the email retention sweep (D-S3f-6). */
export const EMAIL_RETENTION_LOCK_KEY = 6_421_008;

/** Retention window — strictly older than 90 days is deleted. */
const RETENTION_DAYS = 90;
/** Rows deleted per DELETE statement. */
const BATCH_SIZE = 500;
/**
 * Max DELETE statements per sweep cycle — SHARED across all three purge
 * phases (contract §16.5 "maximum 20 batches per cycle" / §16.9
 * "500×20" = 10,000 rows). The budget does not reset between phases.
 */
const MAX_BATCHES_PER_CYCLE = 20;

type Db = Prisma.TransactionClient | typeof prisma;

let timer: NodeJS.Timeout | null = null;
let running = false;

/** UTC wall-digit cutoff — identical semantics to the S2d sweeper. */
const CUTOFF = Prisma.sql`(now() AT TIME ZONE 'UTC')::timestamp
  - ${RETENTION_DAYS}::float8 * interval '1 day'`;

/**
 * "Not live-leased" in the workers' clock domain: a row is live only
 * while claimedBy is set AND leaseUntil is still in the future.
 * Mirrors the claim protocols' `leaseUntil <= now()` reclaim test.
 */
const NOT_LIVE_LEASED = Prisma.sql`(
  "claimedBy" IS NULL
  OR "leaseUntil" IS NULL
  OR "leaseUntil" <= now()
)`;

const TERMINAL_STATUSES = Prisma.sql`('SENT','FAILED_PERMANENT','SUPPRESSED')`;

// ---------------------------------------------------------------------------
// Batch deletes — exported for tests
// ---------------------------------------------------------------------------

/**
 * Deletes up to `limit` purge-eligible EmailDelivery rows, oldest first.
 * Attempts and EmailDeliverySecret rows cascade via FK. Eligibility is
 * re-checked in the outer WHERE (EPQ safety — see header).
 */
export async function deleteExpiredEmailDeliveryBatch(
  limit: number = BATCH_SIZE,
  db: Db = prisma
): Promise<number> {
  return db.$executeRaw`
    DELETE FROM "EmailDelivery"
    WHERE "id" IN (
      SELECT "id" FROM "EmailDelivery"
      WHERE "createdAt" < ${CUTOFF}
        AND "status" IN ${TERMINAL_STATUSES}
        AND "legalHold" = false
        AND ${NOT_LIVE_LEASED}
      ORDER BY "createdAt", "id"
      LIMIT ${limit}
    )
    AND "createdAt" < ${CUTOFF}
    AND "status" IN ${TERMINAL_STATUSES}
    AND "legalHold" = false
    AND ${NOT_LIVE_LEASED}`;
}

/**
 * Deletes up to `limit` purge-eligible EmailWebhookEvent rows, oldest
 * receivedAt first. ALL persisted statuses are eligible; only a live
 * worker lease protects a row (§16.4 unconditional boundary).
 */
export async function deleteExpiredWebhookEventBatch(
  limit: number = BATCH_SIZE,
  db: Db = prisma
): Promise<number> {
  return db.$executeRaw`
    DELETE FROM "EmailWebhookEvent"
    WHERE "id" IN (
      SELECT "id" FROM "EmailWebhookEvent"
      WHERE "receivedAt" < ${CUTOFF}
        AND ${NOT_LIVE_LEASED}
      ORDER BY "receivedAt", "id"
      LIMIT ${limit}
    )
    AND "receivedAt" < ${CUTOFF}
    AND ${NOT_LIVE_LEASED}`;
}

/**
 * Deletes up to `limit` purge-eligible EmailDeliveryAttempt rows.
 * Eligible when older than 90 days AND the parent delivery is absent
 * (unreachable under FK cascade — kept for spec fidelity) or
 * legalHold=false with no live claim/lease (constraint B).
 */
export async function deleteExpiredEmailAttemptBatch(
  limit: number = BATCH_SIZE,
  db: Db = prisma
): Promise<number> {
  const parentEligible = Prisma.sql`(
    d."legalHold" = false
    AND (
      d."claimedBy" IS NULL
      OR d."leaseUntil" IS NULL
      OR d."leaseUntil" <= now()
    )
  )`;
  return db.$executeRaw`
    DELETE FROM "EmailDeliveryAttempt" a
    WHERE a."id" IN (
      SELECT a2."id"
      FROM "EmailDeliveryAttempt" a2
      LEFT JOIN "EmailDelivery" d ON d."id" = a2."deliveryId"
      WHERE a2."createdAt" < ${CUTOFF}
        AND (d."id" IS NULL OR ${parentEligible})
      ORDER BY a2."createdAt", a2."id"
      LIMIT ${limit}
    )
    AND a."createdAt" < ${CUTOFF}
    AND (
      a."deliveryId" NOT IN (SELECT "id" FROM "EmailDelivery")
      OR a."deliveryId" IN (
        SELECT d."id" FROM "EmailDelivery" d WHERE ${parentEligible}
      )
    )`;
}

// ---------------------------------------------------------------------------
// Sweep cycle
// ---------------------------------------------------------------------------

async function purgeBatches(
  tx: Prisma.TransactionClient,
  del: (limit: number, db: Db) => Promise<number>,
  budget: { remaining: number }
): Promise<number> {
  let total = 0;
  while (budget.remaining > 0) {
    const n = await del(BATCH_SIZE, tx);
    budget.remaining -= 1;
    total += n;
    if (n < BATCH_SIZE) break;
  }
  return total;
}

async function sweepCycle(tx: Prisma.TransactionClient): Promise<void> {
  // Single shared batch budget for the whole cycle (§16.5): deliveries
  // first — their cascade removes attempts/secrets, shrinking the
  // independent attempt sweep's work. If deliveries exhaust the budget,
  // later phases simply run fewer (or zero) batches this cycle.
  const budget = { remaining: MAX_BATCHES_PER_CYCLE };
  const deliveries = await purgeBatches(
    tx,
    deleteExpiredEmailDeliveryBatch,
    budget
  );
  const attempts = await purgeBatches(
    tx,
    deleteExpiredEmailAttemptBatch,
    budget
  );
  const webhookEvents = await purgeBatches(
    tx,
    deleteExpiredWebhookEventBatch,
    budget
  );
  if (deliveries + attempts + webhookEvents > 0) {
    // PII-free operational log (constraint D): counts only.
    console.error(
      JSON.stringify({
        event: "email_retention_sweep",
        deliveries,
        attempts,
        webhookEvents,
        ts: new Date().toISOString(),
      })
    );
  }
}

async function runSweep(): Promise<void> {
  if (running) return;
  running = true;
  try {
    await prisma.$transaction(
      async (tx) => {
        const lock = await tx.$queryRaw<
          [{ pg_try_advisory_xact_lock: boolean }]
        >`
          SELECT pg_try_advisory_xact_lock(${EMAIL_RETENTION_LOCK_KEY})
            AS "pg_try_advisory_xact_lock"`;
        if (!lock[0]?.pg_try_advisory_xact_lock) return;
        // Batches run on the transaction client so the advisory lock is
        // held for the whole bounded cycle.
        await sweepCycle(tx);
      },
      { timeout: 120_000, maxWait: 10_000 }
    );
  } catch (err) {
    console.error("[7A-S3f] email retention sweep failed:", err);
  } finally {
    running = false;
  }
}

/** Single sweep cycle — exported for tests; production uses the timer. */
export async function runEmailRetentionSweepOnce(): Promise<void> {
  await runSweep();
}

/** Start the periodic sweep. Idempotent; unref'd timer. */
export function startEmailRetentionSweeper(): void {
  if (timer) return;
  const interval = env.emailRetentionSweepIntervalMs;
  if (!Number.isFinite(interval) || interval <= 0) return;
  timer = setInterval(() => {
    void runSweep();
  }, interval);
  timer.unref?.();
}

/** Stop the sweeper (tests/shutdown). */
export function stopEmailRetentionSweeper(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
