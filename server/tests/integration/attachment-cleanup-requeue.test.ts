/**
 * Stage 6D.3 — §15 requeue helper tests (CR-12/CR-13 chain entry point).
 * Runs against resolvex_test only (tests/setup.ts guard).
 * No schema changes — uses existing 6D.2 tables exactly as defined.
 */

import { describe, it, expect, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import { prisma } from "../../src/lib/prisma";
import { requeueCompletedCleanupRecord } from "../../src/lib/db/attachment-cleanup";

const BIZ = "c" + "q".repeat(25);
const created: { idempotencyIds: string[]; cleanupIds: string[] } = {
  idempotencyIds: [],
  cleanupIds: [],
};

async function seedCleanupRecord(status: "PENDING" | "COMPLETED" | "RETRYING" | "FAILED") {
  const suffix = Math.random().toString(36).slice(2, 10);
  const actorUserId = `test-user-${suffix}`;
  const idem = await prisma.attachmentUploadIdempotency.create({
    data: {
      businessId: BIZ,
      actorKey: `STAFF:${actorUserId}`,
      actorUserId,
      parentType: "MESSAGE",
      parentId: `parent-${suffix}`,
      keyHash: `hash-${suffix}`,
      expiresAt: new Date(Date.now() + 60_000),
    },
  });
  created.idempotencyIds.push(idem.id);
  const attempt = await prisma.attachmentUploadAttempt.create({
    data: {
      idempotencyKeyId: idem.id,
      businessId: BIZ,
      attemptNo: 1,
      status: "FAILED",
      requestHash: `rh-${suffix}`,
    },
  });
  const key = randomBytes(24).toString("hex");
  await prisma.storageObjectKey.create({
    data: { key, businessId: BIZ, attemptId: attempt.id },
  });
  const rec = await prisma.attachmentCleanupRecord.create({
    data: {
      businessId: BIZ,
      storageKey: key,
      attemptId: attempt.id,
      bytes: BigInt(10),
      reason: "test",
      status,
      chargedToUsage: status === "COMPLETED" ? true : false,
      chargedFromReservation: status === "COMPLETED" ? true : false,
    },
  });
  created.cleanupIds.push(rec.id);
  return rec;
}

afterAll(async () => {
  // Exact-ID cleanup of mutable rows only. StorageObjectKey rows are
  // PERMANENT by 6D.2 design (DB trigger forbids DELETE), and the
  // attempt/idempotency rows are pinned by FK — test fixtures remain in
  // resolvex_test, consistent with the non-reuse invariant.
  for (const id of created.cleanupIds) {
    await prisma.attachmentCleanupRecord.deleteMany({ where: { id } });
  }
  await prisma.$disconnect();
});

describe("§15 requeueCompletedCleanupRecord", () => {
  it("CR-12: COMPLETED → PENDING rc=1; claim fields cleared; flags reset", async () => {
    const rec = await seedCleanupRecord("COMPLETED");
    const rc = await requeueCompletedCleanupRecord(rec.id);
    expect(rc).toBe(1);
    const after = await prisma.attachmentCleanupRecord.findUnique({ where: { id: rec.id } });
    expect(after!.status).toBe("PENDING");
    expect(after!.claimToken).toBeNull();
    expect(after!.leaseExpiresAt).toBeNull();
    expect(after!.claimedBy).toBeNull();
    expect(after!.nextRetryAt).toBeNull();
    expect(after!.lastError).toBe("RECONCILE_RESIDUE");
    expect(after!.chargedToUsage).toBe(false);
    expect(after!.chargedFromReservation).toBe(false);
    // second requeue ⇒ rc=0 (COMPLETED sole source)
    expect(await requeueCompletedCleanupRecord(rec.id)).toBe(0);
  });

  it("requeue on non-COMPLETED ⇒ rc=0 (PENDING/RETRYING/FAILED)", async () => {
    for (const st of ["PENDING", "RETRYING", "FAILED"] as const) {
      const rec = await seedCleanupRecord(st);
      expect(await requeueCompletedCleanupRecord(rec.id)).toBe(0);
      const after = await prisma.attachmentCleanupRecord.findUnique({ where: { id: rec.id } });
      expect(after!.status).toBe(st);
    }
  });

  it("concurrent requeue ⇒ single winner (rc-assert 1)", async () => {
    const rec = await seedCleanupRecord("COMPLETED");
    const [r1, r2] = await Promise.all([
      requeueCompletedCleanupRecord(rec.id),
      requeueCompletedCleanupRecord(rec.id),
    ]);
    expect([r1, r2].sort()).toEqual([0, 1]);
  });

  it("unknown id ⇒ rc=0", async () => {
    expect(await requeueCompletedCleanupRecord("c" + "x".repeat(25))).toBe(0);
  });
});
