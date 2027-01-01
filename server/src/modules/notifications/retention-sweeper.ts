/**
 * Phase 7A S2d — notification retention sweeper.
 *
 * Deletes Notification rows strictly older than 90 days. Runs in the API
 * process alongside the upload-expiry sweeper and cleanup driver, using
 * the same lifecycle: periodic timer, single-runner advisory xact lock,
 * bounded work per cycle, per-cycle error isolation.
 *
 * Guarantees:
 * - Time comparison uses PostgreSQL now() normalized into the column's
 *   actual storage domain. Notification.createdAt rows are written by
 *   Prisma (processOutboxClaim createMany), which serializes the DB
 *   now() default client-side as UTC wall digits into the
 *   TIMESTAMP(3) column — NOT session-TimeZone digits. Comparing raw
 *   session-TZ now() against UTC-digit createdAt would make every row
 *   appear ~5.5h older and purge the 90-day boundary early.
 *   `(now() AT TIME ZONE 'UTC')::timestamp` yields the same instant's
 *   UTC wall digits, giving true "strictly older than 90 days"
 *   semantics for every production row. No JS Date is ever compared.
 * - Bounded: each cycle deletes at most BATCH_SIZE rows per statement
 *   and at most MAX_BATCHES_PER_CYCLE statements, so a large backlog
 *   drains over successive cycles instead of one giant transaction.
 * - Single-runner: pg_try_advisory_xact_lock(6_421_007) — a distinct key
 *   from expiry sweeper 6_421_004, cleanup driver 6_421_005 and scan
 *   worker 6_421_006. Lock loss ⇒ the whole cycle is skipped.
 * - Deletes Notification rows ONLY. NotificationOutboxEvent, Ticket,
 *   Message, AuditLog, EmailDelivery and all other data are untouched —
 *   the DELETE's WHERE clause can only match Notification.id values.
 * - A failed cycle is logged and the next interval retries; the sweeper
 *   never permanently stops on error.
 */

import { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { env } from "../../config/env";

/** Fixed advisory-lock key for the notification retention sweep. */
export const NOTIFICATION_RETENTION_LOCK_KEY = 6_421_007;

/** Retention window — strictly older than 90 days is deleted. */
const RETENTION_DAYS = 90;
/** Rows deleted per DELETE statement. */
const BATCH_SIZE = 500;
/** Max DELETE statements per sweep cycle (bounds cycle work). */
const MAX_BATCHES_PER_CYCLE = 20;

type Db = Prisma.TransactionClient | typeof prisma;

let timer: NodeJS.Timeout | null = null;
let running = false;

/**
 * Deletes up to `limit` expired Notification rows, oldest first.
 * Exported for tests; returns the number of rows deleted.
 */
export async function deleteExpiredNotificationBatch(
  limit: number = BATCH_SIZE,
  db: Db = prisma
): Promise<number> {
  return db.$executeRaw`
    DELETE FROM "Notification"
    WHERE "id" IN (
      SELECT "id" FROM "Notification"
      WHERE "createdAt" < (now() AT TIME ZONE 'UTC')::timestamp
        - ${RETENTION_DAYS}::float8 * interval '1 day'
      ORDER BY "createdAt", "id"
      LIMIT ${limit}
    )`;
}

async function sweepCycle(tx: Prisma.TransactionClient): Promise<void> {
  let deleted = 0;
  for (let i = 0; i < MAX_BATCHES_PER_CYCLE; i += 1) {
    const n = await deleteExpiredNotificationBatch(BATCH_SIZE, tx);
    deleted += n;
    if (n < BATCH_SIZE) break;
  }
  if (deleted > 0) {
    console.error(
      JSON.stringify({
        event: "notification_retention_sweep",
        deleted,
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
          SELECT pg_try_advisory_xact_lock(${NOTIFICATION_RETENTION_LOCK_KEY})
            AS "pg_try_advisory_xact_lock"`;
        if (!lock[0]?.pg_try_advisory_xact_lock) return;
        // Batches run on the transaction client so the advisory lock is
        // held for the whole bounded cycle.
        await sweepCycle(tx);
      },
      { timeout: 120_000, maxWait: 10_000 }
    );
  } catch (err) {
    console.error("[7A-S2d] notification retention sweep failed:", err);
  } finally {
    running = false;
  }
}

/** Single sweep cycle — exported for tests; production uses the timer. */
export async function runNotificationRetentionSweepOnce(): Promise<void> {
  await runSweep();
}

/** Start the periodic sweep. Idempotent; unref'd timer. */
export function startNotificationRetentionSweeper(): void {
  if (timer) return;
  const interval = env.notificationRetentionSweepIntervalMs;
  if (!Number.isFinite(interval) || interval <= 0) return;
  timer = setInterval(() => {
    void runSweep();
  }, interval);
  timer.unref?.();
}

/** Stop the sweeper (tests/shutdown). */
export function stopNotificationRetentionSweeper(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
