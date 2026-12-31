/**
 * Stage 6D.5-B — cleanup driver tests (contract v0.4 §8.3–8.7, C-T matrix).
 * Real Postgres + real LocalFsProvider storage root. The driver runs via
 * runCleanupSweepOnce() — the same code path startCleanupDriver() timers.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { Prisma } from "@prisma/client";
import { mkdtemp, rm, mkdir, writeFile, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prisma } from "../../src/lib/prisma";
import {
  trackCreatedUser,
  trackCreatedBusiness,
  cleanupTrackedRecords,
  disconnectPrisma,
} from "../helpers/db";
import {
  LocalFsProvider,
  PrismaAuthorityResolver,
  StorageService,
  cleanPath,
  quarantinePath,
  stagingObjectPath,
  tombstoneTempPath,
  generateStorageKey,
  TOMBSTONE_V1_BYTES,
  TOMBSTONE_MAGIC,
} from "../../src/integrations/storage";
import { setStorageServiceForTests } from "../../src/modules/attachments/storage-runtime";
import { runCleanupSweepOnce } from "../../src/modules/attachments/cleanup-driver";
import { newCuid } from "../../src/modules/attachments/protocols";

const suffix = () => Math.random().toString(36).slice(2, 10);
const uid = (p: string) => `${p}_${suffix()}`;

let storageRoot: string;
let realStorageService: StorageService;

beforeAll(async () => {
  // Test-DB hygiene: earlier suites left driver-visible rows whose
  // storage files lived in since-deleted mkdtemp roots. Files run
  // serially (fileParallelism:false) so this is safe. Neutralize rather
  // than delete: StorageObjectKey rows are permanent by trigger, so
  // deleting cleanup records would resurrect them as §8.5 class-1
  // candidates. Parking records as FAILED with a far-future nextRetryAt
  // removes them from the S8 due predicate, the requeue scan (not
  // COMPLETED) and the S9R/reset scans (lastError cleared) while keeping
  // NOT EXISTS satisfied for orphan keys.
  await prisma.$executeRaw`
    UPDATE "AttachmentCleanupRecord"
    SET "status"='FAILED', "nextRetryAt"=now()+interval '100 years',
        "lastError"=NULL, "claimToken"=NULL, "leaseExpiresAt"=NULL,
        "chargedToUsage"=false, "chargedFromReservation"=false, "updatedAt"=now()`;
  // Pre-create neutral records for current §8.5 class-1 candidates so
  // the bounded discovery budget isn't consumed by stale orphans.
  await prisma.$executeRaw`
    INSERT INTO "AttachmentCleanupRecord"
      ("id","businessId","storageKey","attemptId","storageProvider","bytes","reason","status","attempts","chargedToUsage","chargedFromReservation","nextRetryAt","createdAt","updatedAt")
    SELECT 'c'||substr(md5(random()::text||k."key"),1,24), k."businessId", k."key", k."attemptId",
           'local', 1, 'ORPHAN', 'FAILED', 0, false, false,
           now()+interval '100 years', now(), now()
    FROM "StorageObjectKey" k
    JOIN "AttachmentUploadAttempt" a ON a."id"=k."attemptId" AND a."businessId"=k."businessId"
    WHERE k."boundAttachmentId" IS NULL
      AND a."status" IN ('COMPLETED','FAILED','EXPIRED','SUPERSEDED')
      AND k."key" ~ '^[0-9a-f]{48}$'
      AND NOT EXISTS (
        SELECT 1 FROM "AttachmentCleanupRecord" c
        WHERE c."businessId"=k."businessId" AND c."storageKey"=k."key")
    ON CONFLICT ("storageKey") DO NOTHING`;
  // Same for §8.5 class-2 candidates (deleted attachments whose CDP
  // production was made to fail in earlier suites) — prevents zombie
  // S9R reconciliations against since-deleted businesses.
  await prisma.$executeRaw`
    INSERT INTO "AttachmentCleanupRecord"
      ("id","businessId","storageKey","attemptId","storageProvider","bytes","reason","status","attempts","chargedToUsage","chargedFromReservation","nextRetryAt","createdAt","updatedAt")
    SELECT 'c'||substr(md5(random()::text||a."id"),1,24), a."businessId", a."storageKey", a."uploadAttemptId",
           a."storageProvider", 1, 'STAFF_DELETED', 'FAILED', 0, false, false,
           now()+interval '100 years', now(), now()
    FROM "Attachment" a
    WHERE a."deletedAt" IS NOT NULL
      AND a."storageStatus" IN ('DELETE_PENDING','QUARANTINED','PROMOTION_PENDING','CLEAN','RECONCILIATION_REQUIRED')
      AND NOT EXISTS (
        SELECT 1 FROM "AttachmentCleanupRecord" c
        WHERE c."businessId"=a."businessId" AND c."storageKey"=a."storageKey")
    ON CONFLICT ("storageKey") DO NOTHING`;
  storageRoot = await mkdtemp(join(tmpdir(), "resolvex-6d5b-"));
  const provider = await LocalFsProvider.create(storageRoot, { opObservationIntervalMs: 1_000 });
  realStorageService = new StorageService(provider, new PrismaAuthorityResolver());
  setStorageServiceForTests(realStorageService);
}, 30_000);

afterEach(async () => {
  setStorageServiceForTests(realStorageService);
  await cleanupTrackedRecords();
});

afterAll(async () => {
  setStorageServiceForTests(null);
  await rm(storageRoot, { recursive: true, force: true }).catch(() => undefined);
  await disconnectPrisma();
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const rows = <T = Record<string, unknown>>(q: Prisma.Sql) => prisma.$queryRaw<T[]>(q);
const one = async <T = Record<string, unknown>>(q: Prisma.Sql) =>
  (await rows<T>(q))[0] as T | undefined;
const exec = (q: Prisma.Sql) => prisma.$executeRaw(q);

async function mkBusiness() {
  const b = await prisma.business.create({ data: { name: `Biz ${suffix()}`, slug: `biz-${suffix()}` } });
  trackCreatedBusiness(b.id);
  return b;
}
async function mkUser() {
  const u = await prisma.user.create({
    data: { email: `u-${suffix()}@resolvex.test`, name: "Test User", passwordHash: "x" },
  });
  trackCreatedUser(u.id);
  return u;
}
async function mkCustomer(businessId: string) {
  return prisma.customer.create({ data: { businessId, name: `Cust ${suffix()}` } });
}
async function mkTicket(businessId: string, customerId: string) {
  const s = suffix();
  return prisma.ticket.create({
    data: { businessId, customerId, reference: `T-${s.toUpperCase()}`, subject: "subj", description: "desc" },
  });
}
async function mkMessage(ticketId: string, userId: string) {
  return prisma.message.create({ data: { ticketId, senderType: "STAFF", userId, body: "hello" } });
}

interface AttFixture {
  biz: string;
  attachmentId: string;
  attemptId: string;
  storageKey: string;
  messageId: string;
  userId: string;
}

/** Committed attachment chain (same shape as attachment-scan.test.ts). */
async function mkAttachment(opts?: {
  biz?: string;
  scanStatus?: "PENDING" | "SCANNING" | "CLEAN" | "INFECTED" | "ERROR";
  storageStatus?: "QUARANTINED" | "PROMOTION_PENDING" | "CLEAN" | "DELETE_PENDING" | "DELETED" | "RECONCILIATION_REQUIRED";
  sizeBytes?: number;
}): Promise<AttFixture> {
  const bizId = opts?.biz ?? (await mkBusiness()).id;
  const user = await mkUser();
  const customer = await mkCustomer(bizId);
  const ticket = await mkTicket(bizId, customer.id);
  const message = await mkMessage(ticket.id, user.id);
  const idem = await prisma.attachmentUploadIdempotency.create({
    data: {
      businessId: bizId,
      actorKey: `STAFF:${user.id}`,
      actorUserId: user.id,
      parentType: "MESSAGE",
      parentId: message.id,
      keyHash: `kh_${suffix()}`,
      status: "COMPLETED",
      responseBody: {},
      expiresAt: new Date(Date.now() + 3600_000),
    },
  });
  const attempt = await prisma.attachmentUploadAttempt.create({
    data: {
      idempotencyKeyId: idem.id,
      businessId: bizId,
      attemptNo: 1,
      status: "PROCESSING",
      requestHash: `rh_${suffix()}`,
    },
  });
  await exec(
    Prisma.sql`UPDATE "AttachmentUploadAttempt"
      SET "leaseToken"=${`tok_${suffix()}`},"leaseExpiresAt"=now()+interval '10 minutes'
      WHERE "id"=${attempt.id}`
  );
  const key = generateStorageKey();
  await prisma.storageObjectKey.create({ data: { key, businessId: bizId, attemptId: attempt.id } });
  const att = await prisma.attachment.create({
    data: {
      businessId: bizId,
      ticketId: ticket.id,
      messageId: message.id,
      filename: "f.bin",
      mimeType: "application/octet-stream",
      sizeBytes: opts?.sizeBytes ?? 100,
      storageKey: key,
      storageProvider: "local",
      scanStatus: opts?.scanStatus ?? "PENDING",
      storageStatus: opts?.storageStatus ?? "QUARANTINED",
      uploadAttemptId: attempt.id,
      uploadedByUserId: user.id,
    },
  });
  return { biz: bizId, attachmentId: att.id, attemptId: attempt.id, storageKey: key, messageId: message.id, userId: user.id };
}

/** Unbound registry key + terminal attempt, NO attachment (class-1 orphan). */
async function mkOrphanKey(opts?: { biz?: string; attemptStatus?: "COMPLETED" | "FAILED" | "EXPIRED" | "SUPERSEDED" }) {
  const bizId = opts?.biz ?? (await mkBusiness()).id;
  const user = await mkUser();
  const customer = await mkCustomer(bizId);
  const ticket = await mkTicket(bizId, customer.id);
  const message = await mkMessage(ticket.id, user.id);
  const idem = await prisma.attachmentUploadIdempotency.create({
    data: {
      businessId: bizId,
      actorKey: `STAFF:${user.id}`,
      actorUserId: user.id,
      parentType: "MESSAGE",
      parentId: message.id,
      keyHash: `kh_${suffix()}`,
      status: "COMPLETED",
      responseBody: {},
      expiresAt: new Date(Date.now() + 3600_000),
    },
  });
  const attempt = await prisma.attachmentUploadAttempt.create({
    data: {
      idempotencyKeyId: idem.id,
      businessId: bizId,
      attemptNo: 1,
      status: opts?.attemptStatus ?? "FAILED",
      requestHash: `rh_${suffix()}`,
    },
  });
  const key = generateStorageKey();
  await prisma.storageObjectKey.create({ data: { key, businessId: bizId, attemptId: attempt.id } });
  return { biz: bizId, key, attemptId: attempt.id };
}

async function mkCleanupRecord(opts?: {
  biz?: string;
  attachment?: AttFixture;
  storageKey?: string;
  attemptId?: string;
  bytes?: number;
  chargedToUsage?: boolean;
  status?: "PENDING" | "RETRYING" | "COMPLETED" | "FAILED";
  lastError?: string | null;
  reason?: string;
}) {
  const biz = opts?.biz ?? (await mkBusiness()).id;
  const f = opts?.attachment ?? (await mkAttachment({ biz }));
  const bytes = opts?.bytes ?? 500;
  await exec(
    Prisma.sql`INSERT INTO "BusinessAttachmentUsage" ("businessId","usedBytes","reservedBytes","updatedAt")
      VALUES (${biz},${BigInt(bytes) * 4n},0,now())
      ON CONFLICT ("businessId") DO UPDATE SET "usedBytes"=GREATEST("BusinessAttachmentUsage"."usedBytes",${BigInt(bytes) * 4n})`
  );
  const cid = newCuid();
  await exec(
    Prisma.sql`INSERT INTO "AttachmentCleanupRecord"
      ("id","businessId","storageKey","attemptId","storageProvider","bytes","reason","status","attempts","chargedToUsage","chargedFromReservation","lastError","createdAt","updatedAt")
      VALUES (${cid},${biz},${opts?.storageKey ?? f.storageKey},${opts?.attemptId ?? f.attemptId},'local',${bytes},${opts?.reason ?? "STAFF_DELETED"},${(opts?.status ?? "PENDING")}::"AttachmentCleanupStatus",0,${opts?.chargedToUsage ?? true},false,${opts?.lastError ?? null},now(),now())`
  );
  return { biz, cid, bytes, storageKey: opts?.storageKey ?? f.storageKey, attemptId: opts?.attemptId ?? f.attemptId, attachment: f };
}

// -- physical file helpers ---------------------------------------------------

async function writePayload(relPath: string, content = "payload-bytes"): Promise<string> {
  const abs = join(storageRoot, ...relPath.split("/"));
  await mkdir(join(abs, ".."), { recursive: true });
  await writeFile(abs, Buffer.from(content));
  return abs;
}
async function writeTombstoneV1(relPath: string): Promise<string> {
  const abs = join(storageRoot, ...relPath.split("/"));
  await mkdir(join(abs, ".."), { recursive: true });
  await writeFile(abs, TOMBSTONE_V1_BYTES);
  return abs;
}
async function writeUnknownTombstone(relPath: string): Promise<string> {
  // magic prefix + v1 size + unknown version byte ⇒ tombstone-unknown-version
  const b = Buffer.alloc(52);
  TOMBSTONE_MAGIC.copy(b, 0);
  b[18] = 0x00;
  b[19] = 0x02;
  const abs = join(storageRoot, ...relPath.split("/"));
  await mkdir(join(abs, ".."), { recursive: true });
  await writeFile(abs, b);
  return abs;
}
const fileExists = async (relPath: string) =>
  stat(join(storageRoot, ...relPath.split("/"))).then(() => true).catch(() => false);

const cleanupRow = (cid: string) =>
  one<{
    status: string; claimToken: string | null; attempts: number;
    lastError: string | null; nextRetryAt: Date | null; chargedToUsage: boolean;
    chargedFromReservation: boolean; completedAt: Date | null;
  }>(
    Prisma.sql`SELECT "status","claimToken","attempts","lastError","nextRetryAt","chargedToUsage","chargedFromReservation","completedAt"
      FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`
  );
const usageRow = (biz: string) =>
  one<{ usedBytes: bigint; reservedBytes: bigint }>(
    Prisma.sql`SELECT "usedBytes","reservedBytes" FROM "BusinessAttachmentUsage" WHERE "businessId"=${biz}`
  );

// ---------------------------------------------------------------------------
// §8.3 step 1 + §8.4 — S8 dispatch & physical plan
// ---------------------------------------------------------------------------

describe("6D.5-B S8 dispatch + §8.4 physical plan", () => {
  it("C-T06: full residue plan — staging + quarantine payload + clean tombstone + tmp cln temp ⇒ COMPLETED, usedBytes released once", async () => {
    const r = await mkCleanupRecord({ bytes: 500 });
    const f = r.attachment;
    // Physical state: quarantine payload, clean tombstone-v1, staging
    // object + .part- temp, record-owned tmp tomb-temp.
    await writePayload(quarantinePath(r.biz, r.storageKey), "q-payload");
    await writeTombstoneV1(cleanPath(r.biz, r.storageKey));
    await writePayload(stagingObjectPath(r.biz, r.storageKey, r.attemptId), "staged");
    const partRel = `${stagingObjectPath(r.biz, r.storageKey, r.attemptId)}.part-${randomUUID()}`;
    await writePayload(partRel, "part");
    const tmpRel = tombstoneTempPath(r.biz, r.storageKey, "cln", r.cid);
    await writePayload(tmpRel, "tmp-temp");

    const before = (await usageRow(r.biz))!.usedBytes;
    await runCleanupSweepOnce();

    const row = await cleanupRow(r.cid);
    expect(row?.status).toBe("COMPLETED");
    expect(row?.completedAt).not.toBeNull();
    // Quarantine payload → tombstone-v1; clean untouched tombstone.
    expect(await fileExists(quarantinePath(r.biz, r.storageKey))).toBe(true);
    const qStat = await realStorageService.stat(quarantinePath(r.biz, r.storageKey));
    expect(qStat).toEqual({ kind: "tombstone", version: "v1" });
    // Staging boundary + tmp temp physically gone.
    expect(await fileExists(stagingObjectPath(r.biz, r.storageKey, r.attemptId))).toBe(false);
    expect(await fileExists(partRel)).toBe(false);
    expect(await fileExists(tmpRel)).toBe(false);
    // Exactly-once accounting: chargedToUsage ⇒ usedBytes decremented by bytes.
    const after = (await usageRow(r.biz))!.usedBytes;
    expect(before - after).toBe(BigInt(r.bytes));
    expect(f.attachmentId).toBeTruthy();
  });

  it("C-T07: ambiguous stat (tombstone-unknown-version) ⇒ FAILED + backoff, no mutation", async () => {
    const r = await mkCleanupRecord({ bytes: 500 });
    const qAbs = await writeUnknownTombstone(quarantinePath(r.biz, r.storageKey));
    const before = await usageRow(r.biz);

    await runCleanupSweepOnce();

    const row = await cleanupRow(r.cid);
    expect(row?.status).toBe("FAILED");
    expect(row?.attempts).toBe(1);
    expect(row?.nextRetryAt).not.toBeNull();
    expect(row?.lastError).toBeTruthy();
    // No mutation: ambiguous file untouched, no accounting change.
    expect(await fileExists(quarantinePath(r.biz, r.storageKey))).toBe(true);
    const after = await usageRow(r.biz);
    expect(after?.usedBytes).toBe(before?.usedBytes);
    void qAbs;
  });

  it("uncharged record (chargedToUsage=false) completes without usedBytes change", async () => {
    const r = await mkCleanupRecord({ bytes: 500, chargedToUsage: false });
    await writePayload(quarantinePath(r.biz, r.storageKey));
    const before = (await usageRow(r.biz))!.usedBytes;
    await runCleanupSweepOnce();
    expect((await cleanupRow(r.cid))?.status).toBe("COMPLETED");
    expect((await usageRow(r.biz))!.usedBytes).toBe(before);
  });

  it("due FAILED record with elapsed nextRetryAt is reclaimed; not-yet-due FAILED is skipped", async () => {
    const due = await mkCleanupRecord({ bytes: 100 });
    const notDue = await mkCleanupRecord({ bytes: 100 });
    await exec(
      Prisma.sql`UPDATE "AttachmentCleanupRecord" SET "status"='FAILED',"attempts"=1,
        "nextRetryAt"=now()-interval '1 second' WHERE "id"=${due.cid}`
    );
    await exec(
      Prisma.sql`UPDATE "AttachmentCleanupRecord" SET "status"='FAILED',"attempts"=1,
        "nextRetryAt"=now()+interval '1 hour' WHERE "id"=${notDue.cid}`
    );
    await writePayload(quarantinePath(due.biz, due.storageKey));
    await writePayload(quarantinePath(notDue.biz, notDue.storageKey));

    await runCleanupSweepOnce();
    expect((await cleanupRow(due.cid))?.status).toBe("COMPLETED");
    expect((await cleanupRow(notDue.cid))?.status).toBe("FAILED");
  });
});

// ---------------------------------------------------------------------------
// §8.2 — S9R dispatch + RECONCILING reset (driver level)
// ---------------------------------------------------------------------------

describe("6D.5-B S9R dispatch + RECONCILING reset", () => {
  it("ACCOUNTING_UNDERFLOW record reconciles via s9r when usage suffices", async () => {
    const r = await mkCleanupRecord({ bytes: 500, status: "COMPLETED", lastError: "ACCOUNTING_UNDERFLOW" });
    // usedBytes seeded at bytes*4 ⇒ decrement succeeds.
    await runCleanupSweepOnce();
    const row = await cleanupRow(r.cid);
    expect(row?.lastError).toBeNull();
    const usage = (await usageRow(r.biz))!.usedBytes;
    expect(usage).toBe(BigInt(r.bytes) * 3n);
  });

  it("RECONCILING stale >10min resets to ACCOUNTING_UNDERFLOW; fresh RECONCILING untouched", async () => {
    const stale = await mkCleanupRecord({ bytes: 100, status: "COMPLETED", lastError: "RECONCILING" });
    const fresh = await mkCleanupRecord({ bytes: 100, status: "COMPLETED", lastError: "RECONCILING" });
    await exec(
      Prisma.sql`UPDATE "AttachmentCleanupRecord" SET "updatedAt"=now()-interval '11 minutes' WHERE "id"=${stale.cid}`
    );
    await runCleanupSweepOnce();
    expect((await cleanupRow(stale.cid))?.lastError).toBe("ACCOUNTING_UNDERFLOW");
    expect((await cleanupRow(fresh.cid))?.lastError).toBe("RECONCILING");
  });
});

// ---------------------------------------------------------------------------
// §8.3 step 4 — requeue invocation
// ---------------------------------------------------------------------------

describe("6D.5-B requeue invocation", () => {
  it("C-T09: COMPLETED record with quarantine payload residue ⇒ requeue ⇒ next cycle re-claims and completes", async () => {
    const r = await mkCleanupRecord({ bytes: 500, status: "COMPLETED", chargedToUsage: true });
    // Simulate residue: payload reappeared at canonical path post-completion.
    await writePayload(quarantinePath(r.biz, r.storageKey), "resurrected");

    await runCleanupSweepOnce(); // cycle 1: requeue only (record was COMPLETED at S8 dispatch)
    let row = await cleanupRow(r.cid);
    expect(row?.status).toBe("PENDING");
    expect(row?.lastError).toBe("RECONCILE_RESIDUE");
    expect(row?.chargedToUsage).toBe(false);

    await runCleanupSweepOnce(); // cycle 2: S8 claim → plan → complete
    row = await cleanupRow(r.cid);
    expect(row?.status).toBe("COMPLETED");
    const qStat = await realStorageService.stat(quarantinePath(r.biz, r.storageKey));
    expect(qStat).toEqual({ kind: "tombstone", version: "v1" });
  });

  it("COMPLETED record with clean tombstones only is NOT requeued", async () => {
    const r = await mkCleanupRecord({ bytes: 100, status: "COMPLETED" });
    await writeTombstoneV1(quarantinePath(r.biz, r.storageKey));
    await runCleanupSweepOnce();
    expect((await cleanupRow(r.cid))?.status).toBe("COMPLETED");
    expect((await cleanupRow(r.cid))?.lastError).not.toBe("RECONCILE_RESIDUE");
  });
});

// ---------------------------------------------------------------------------
// §8.5 — orphan discovery, both classes
// ---------------------------------------------------------------------------

describe("6D.5-B §8.5 orphan discovery", () => {
  it("C-T08a class 1: terminal attempt + unbound key + quarantine payload ⇒ chargeOrphan record; next cycle S8 completes", async () => {
    const o = await mkOrphanKey({ attemptStatus: "FAILED" });
    await writePayload(quarantinePath(o.biz, o.key), "orphan-payload");
    const usageBefore = (await usageRow(o.biz))?.usedBytes ?? 0n;

    await runCleanupSweepOnce(); // cycle 1: orphan charge creates PENDING record
    const rec = await one<{ id: string; status: string; chargedToUsage: boolean; bytes: bigint }>(
      Prisma.sql`SELECT "id","status","chargedToUsage","bytes" FROM "AttachmentCleanupRecord"
        WHERE "businessId"=${o.biz} AND "storageKey"=${o.key}`
    );
    expect(rec).not.toBeNull();
    expect(rec!.status).toBe("PENDING");
    expect(rec!.chargedToUsage).toBe(true);
    // Orphan charge moved bytes into usedBytes (S6/S7 charge semantics).
    expect((await usageRow(o.biz))!.usedBytes).toBeGreaterThan(usageBefore);

    await runCleanupSweepOnce(); // cycle 2: S8 claim → tombstone → complete → decrement
    const row = await cleanupRow(rec!.id);
    expect(row?.status).toBe("COMPLETED");
    const qStat = await realStorageService.stat(quarantinePath(o.biz, o.key));
    expect(qStat).toEqual({ kind: "tombstone", version: "v1" });
  });

  it("class 1: absent quarantine ⇒ no record created", async () => {
    const o = await mkOrphanKey({ attemptStatus: "EXPIRED" });
    await runCleanupSweepOnce();
    const rec = await one<{ id: string }>(
      Prisma.sql`SELECT "id" FROM "AttachmentCleanupRecord" WHERE "businessId"=${o.biz} AND "storageKey"=${o.key}`
    );
    expect(rec).toBeUndefined();
  });

  it("class 1: non-terminal attempt is never a candidate", async () => {
    const o = await mkOrphanKey({ attemptStatus: "COMPLETED" });
    // Flip to PROCESSING — pipeline could still bind the key.
    await exec(Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "status"='PROCESSING' WHERE "id"=${o.attemptId}`);
    await writePayload(quarantinePath(o.biz, o.key));
    await runCleanupSweepOnce();
    const rec = await one<{ id: string }>(
      Prisma.sql`SELECT "id" FROM "AttachmentCleanupRecord" WHERE "businessId"=${o.biz} AND "storageKey"=${o.key}`
    );
    expect(rec).toBeUndefined();
  });

  it("C-T08b class 2: deleted attachment missing record ⇒ CDP backfill (chargedToUsage=true), quota released once at S8 complete", async () => {
    const f = await mkAttachment({ sizeBytes: 700 });
    await writePayload(quarantinePath(f.biz, f.storageKey), "deleted-payload");
    // Logical delete committed; CDP production "crashed" (no record).
    await exec(
      Prisma.sql`UPDATE "Attachment" SET "deletedAt"=now(),"deleteRequestedByUserId"=${f.userId},"storageStatus"='DELETE_PENDING' WHERE "id"=${f.attachmentId}`
    );
    // usedBytes reflects the committed attachment (S3 moved bytes in).
    await exec(
      Prisma.sql`INSERT INTO "BusinessAttachmentUsage" ("businessId","usedBytes","reservedBytes","updatedAt")
        VALUES (${f.biz},700,0,now()) ON CONFLICT ("businessId") DO UPDATE SET "usedBytes"=700`
    );

    await runCleanupSweepOnce(); // cycle 1: CDP backfill creates record
    const rec = await one<{
      id: string; status: string; chargedToUsage: boolean;
      chargedFromReservation: boolean; reason: string; bytes: bigint;
    }>(
      Prisma.sql`SELECT "id","status","chargedToUsage","chargedFromReservation","reason","bytes"
        FROM "AttachmentCleanupRecord" WHERE "businessId"=${f.biz} AND "storageKey"=${f.storageKey}`
    );
    expect(rec).not.toBeNull();
    expect(rec!.chargedToUsage).toBe(true);
    expect(rec!.chargedFromReservation).toBe(false);
    expect(rec!.reason).toBe("STAFF_DELETED"); // user-initiated delete
    // usedBytes UNCHANGED at creation — no double charge.
    expect((await usageRow(f.biz))!.usedBytes).toBe(700n);

    await runCleanupSweepOnce(); // cycle 2: S8 completes → exactly-once release
    expect((await cleanupRow(rec!.id))?.status).toBe("COMPLETED");
    expect((await usageRow(f.biz))!.usedBytes).toBe(0n);
    const qStat = await realStorageService.stat(quarantinePath(f.biz, f.storageKey));
    expect(qStat).toEqual({ kind: "tombstone", version: "v1" });
  });

  it("class 2: bound key with LIVE attachment is never a candidate", async () => {
    const f = await mkAttachment(); // deletedAt NULL
    await runCleanupSweepOnce();
    const rec = await one<{ id: string }>(
      Prisma.sql`SELECT "id" FROM "AttachmentCleanupRecord" WHERE "businessId"=${f.biz} AND "storageKey"=${f.storageKey}`
    );
    expect(rec).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// §8.7 — INFECTED purge scheduler
// ---------------------------------------------------------------------------

describe("6D.5-B §8.7 INFECTED purge", () => {
  it("C-T14: INFECTED >30d ⇒ fenced logical delete + worker audit + CDP once; re-run no-op; S8 releases quota", async () => {
    const f = await mkAttachment({ scanStatus: "INFECTED", storageStatus: "QUARANTINED", sizeBytes: 900 });
    await writePayload(quarantinePath(f.biz, f.storageKey), "infected");
    await exec(
      Prisma.sql`UPDATE "Attachment" SET "lastScannedAt"=now()-interval '31 days' WHERE "id"=${f.attachmentId}`
    );
    await exec(
      Prisma.sql`INSERT INTO "BusinessAttachmentUsage" ("businessId","usedBytes","reservedBytes","updatedAt")
        VALUES (${f.biz},900,0,now()) ON CONFLICT ("businessId") DO UPDATE SET "usedBytes"=900`
    );

    await runCleanupSweepOnce();

    const att = await one<{
      deletedAt: Date | null; deleteRequestedByUserId: string | null;
      storageStatus: string; scanStatus: string;
    }>(
      Prisma.sql`SELECT "deletedAt","deleteRequestedByUserId","storageStatus","scanStatus"
        FROM "Attachment" WHERE "id"=${f.attachmentId}`
    );
    expect(att?.deletedAt).not.toBeNull();
    expect(att?.deleteRequestedByUserId).toBeNull();
    expect(att?.storageStatus).toBe("DELETE_PENDING");
    expect(att?.scanStatus).toBe("INFECTED"); // scan verdict preserved (D61)

    // Worker-actor audit with purge reason.
    const audit = await one<{ action: string; actorUserId: string | null; metadata: unknown }>(
      Prisma.sql`SELECT "action","actorUserId","metadata" FROM "AuditLog"
        WHERE "targetId"=${f.attachmentId} AND "action"='ATTACHMENT_DELETION_REQUESTED'`
    );
    expect(audit).not.toBeNull();
    expect(audit!.actorUserId).toBeNull();
    expect((audit!.metadata as { reason?: string }).reason).toBe("INFECTED_RETENTION_EXPIRED");

    // CDP record with purge reason, pre-charged, usedBytes untouched yet.
    const rec = await one<{
      id: string; reason: string; chargedToUsage: boolean; chargedFromReservation: boolean;
    }>(
      Prisma.sql`SELECT "id","reason","chargedToUsage","chargedFromReservation"
        FROM "AttachmentCleanupRecord" WHERE "businessId"=${f.biz} AND "storageKey"=${f.storageKey}`
    );
    expect(rec).not.toBeNull();
    expect(rec!.reason).toBe("INFECTED_RETENTION_EXPIRED");
    expect(rec!.chargedToUsage).toBe(true);
    expect(rec!.chargedFromReservation).toBe(false);
    expect((await usageRow(f.biz))!.usedBytes).toBe(900n);

    // Idempotent re-run: no second delete transition, no second record.
    await runCleanupSweepOnce();
    const recs = await rows<{ id: string }>(
      Prisma.sql`SELECT "id" FROM "AttachmentCleanupRecord" WHERE "businessId"=${f.biz} AND "storageKey"=${f.storageKey}`
    );
    expect(recs.length).toBe(1);
    const audits = await rows<{ id: string }>(
      Prisma.sql`SELECT "id" FROM "AuditLog" WHERE "targetId"=${f.attachmentId} AND "action"='ATTACHMENT_DELETION_REQUESTED'`
    );
    expect(audits.length).toBe(1);

    // S8 chain releases quota exactly once.
    await runCleanupSweepOnce();
    expect((await cleanupRow(rec!.id))?.status).toBe("COMPLETED");
    expect((await usageRow(f.biz))!.usedBytes).toBe(0n);
  });

  it("INFECTED <30d is untouched; non-INFECTED old rows untouched", async () => {
    const young = await mkAttachment({ scanStatus: "INFECTED" });
    await exec(
      Prisma.sql`UPDATE "Attachment" SET "lastScannedAt"=now()-interval '29 days' WHERE "id"=${young.attachmentId}`
    );
    const clean = await mkAttachment({ scanStatus: "CLEAN", storageStatus: "CLEAN" });
    await exec(
      Prisma.sql`UPDATE "Attachment" SET "lastScannedAt"=now()-interval '60 days' WHERE "id"=${clean.attachmentId}`
    );
    await runCleanupSweepOnce();
    for (const id of [young.attachmentId, clean.attachmentId]) {
      const att = await one<{ deletedAt: Date | null; storageStatus: string }>(
        Prisma.sql`SELECT "deletedAt","storageStatus" FROM "Attachment" WHERE "id"=${id}`
      );
      expect(att?.deletedAt).toBeNull();
    }
  });
});

// ---------------------------------------------------------------------------
// Bounds + isolation
// ---------------------------------------------------------------------------

describe("6D.5-B bounds and isolation", () => {
  it("§8.5 discovery is bounded at 25 candidates per cycle", async () => {
    const biz = (await mkBusiness()).id;
    // 30 eligible orphan keys in one business.
    for (let i = 0; i < 30; i++) {
      const o = await mkOrphanKey({ biz });
      await writePayload(quarantinePath(o.biz, o.key), "p");
    }
    await runCleanupSweepOnce();
    const count = await one<{ n: bigint }>(
      Prisma.sql`SELECT count(*) AS n FROM "AttachmentCleanupRecord" WHERE "businessId"=${biz}`
    );
    // Bound proven: fewer than all 30 created in one cycle (a stale
    // absent-file candidate from an earlier test may occupy one slot).
    expect(Number(count!.n)).toBeLessThanOrEqual(25);
    expect(Number(count!.n)).toBeGreaterThan(0);
    // Second cycle drains the remainder.
    await runCleanupSweepOnce();
    const count2 = await one<{ n: bigint }>(
      Prisma.sql`SELECT count(*) AS n FROM "AttachmentCleanupRecord" WHERE "businessId"=${biz}`
    );
    expect(Number(count2!.n)).toBe(30);
  });
});
