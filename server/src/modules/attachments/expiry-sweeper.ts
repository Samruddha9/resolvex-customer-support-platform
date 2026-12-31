/**
 * Stage 6D.4 — upload-attempt expiry sweep driver (contract v0.1 §9, B-1).
 *
 * In-process scheduler inside the API server. Each cycle:
 *   1. pg_try_advisory_xact_lock — single-runner safety across replicas;
 *      lock loss ⇒ skip the cycle.
 *   2. S10 lock-free candidate scan (expired PROCESSING attempts +
 *      EXPIRED attempts with residual ACTIVE reservations).
 *   3. Per candidate: physical file presence check via StorageService.stat
 *      on each registered quarantine key —
 *        absent  → §14.8 S5 (atomic attempt→EXPIRED + reservation release)
 *        present → orphan charge (S6 when bytes consistent else S7 —
 *                  same Q3 dispatch as the inline path) THEN S5.
 *
 * Scan leases / worker lifecycle / periodic orphan enumeration are 6D.5 —
 * this driver ONLY covers upload-attempt expiry (S10 scope, O-5).
 */

import { prisma } from "../../lib/prisma";
import { env } from "../../config/env";
import {
  quarantinePath,
  isStorageError,
} from "../../integrations/storage";
import type { StorageService } from "../../integrations/storage";
import { newCuid, s5, s10Candidates, chargeOrphan, UploadProtocolError } from "./protocols";
import { getStorageService } from "./storage-runtime";

/** Fixed advisory-lock key for the upload-expiry sweep (single-runner). */
const SWEEP_LOCK_KEY = 6_421_004;

let timer: NodeJS.Timeout | null = null;
let running = false;

async function storageKeysForAttempt(attemptId: string): Promise<string[]> {
  const rows = await prisma.storageObjectKey.findMany({
    where: { attemptId },
    select: { key: true, businessId: true },
  });
  return rows.map((r) => r.key);
}

async function sweepCycle(storage: StorageService | null): Promise<void> {
  const candidates = await s10Candidates();
  if (candidates.length === 0) return;
  if (!storage) {
    // §14.13 precondition: S5 may run ONLY after positively establishing
    // physical absence. Without a storage service absence cannot be proven
    // — defer the whole cycle; candidates retry on the next interval.
    console.error("[6D.4] expiry sweep deferred: storage service unavailable");
    return;
  }
  for (const c of candidates) {
    try {
      const keys = await storageKeysForAttempt(c.id);
      let absenceProven = true;
      for (const key of keys) {
        let st;
        try {
          st = await storage.stat(quarantinePath(c.businessId, key));
        } catch (err) {
          // stat() failure is NOT absence — defer this candidate only.
          console.error(`[6D.4] sweep stat failed for attempt ${c.id}:`, err);
          absenceProven = false;
          break;
        }
        if (st.kind === "payload") {
          // Orphan charge — S6 preferred when reservation bytes equal the
          // physical bytes (single-file); S7 manual equivalent otherwise.
          const resRow = await prisma.attachmentStorageReservation
            .findUnique({ where: { attemptId: c.id }, select: { bytes: true } })
            .catch(() => null);
          const reservationBytes = resRow ? Number(resRow.bytes) : null;
          const chargeArgs = {
            biz: c.businessId,
            key,
            attemptId: c.id,
            provider: "local",
            bytes: st.bytes,
            cleanupId: newCuid(),
          };
          await chargeOrphan(chargeArgs, reservationBytes);
        } else if (st.kind !== "absent") {
          // tombstone / invalid-marker — physical state ambiguous; defer.
          console.error(
            `[6D.4] sweep: ambiguous storage state ${st.kind} for attempt ${c.id} — deferred`
          );
          absenceProven = false;
          break;
        }
      }
      if (!absenceProven) continue;
      // S5 — atomic attempt expiry + reservation release (idempotent).
      // Reached only when every registered key is confirmed absent OR was
      // charged as an orphan above (file-present path per §14.13 step 3).
      await prisma.$transaction((tx) =>
        s5(tx, { biz: c.businessId, kid: c.idempotencyKeyId, aid: c.id })
      );
    } catch (err) {
      // Per-candidate isolation — one bad row never stalls the sweep.
      if (err instanceof UploadProtocolError && err.code === "S5_NOT_EXPIRABLE") {
        continue; // lease was renewed between scan and dispatch — live again
      }
      console.error("[6D.4] sweep candidate failed:", err);
    }
  }
}

async function runSweep(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const storage = await getStorageService().catch(() => null);
    // Hold the advisory xact lock for the whole cycle; inner protocol work
    // runs in its own transactions on other connections (per §14.13 each
    // per-row step is its own transaction).
    await prisma.$transaction(
      async (tx) => {
        const lock = await tx.$queryRaw<[{ pg_try_advisory_xact_lock: boolean }]>`
          SELECT pg_try_advisory_xact_lock(${SWEEP_LOCK_KEY}) AS "pg_try_advisory_xact_lock"`;
        if (!lock[0]?.pg_try_advisory_xact_lock) return;
        await sweepCycle(storage);
      },
      { timeout: 120_000, maxWait: 10_000 }
    );
  } catch (err) {
    if (!isStorageError(err)) {
      console.error("[6D.4] expiry sweep cycle failed:", err);
    }
  } finally {
    running = false;
  }
}

/** Single sweep cycle — exported for tests; production uses the timer. */
export async function runUploadExpirySweepOnce(): Promise<void> {
  await runSweep();
}

/** Start the periodic sweep. Idempotent; unref'd timer. */
export function startUploadExpirySweeper(): void {
  if (timer) return;
  const interval = env.uploadExpirySweepIntervalMs;
  if (!Number.isFinite(interval) || interval <= 0) return;
  timer = setInterval(() => {
    void runSweep();
  }, interval);
  timer.unref?.();
}

/** Stop the sweeper (tests/shutdown). */
export function stopUploadExpirySweeper(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
