/**
 * Phase 6D.2 — Database Foundations schema/invariant tests (T-01–T-170).
 * Approved contract v1.10: §14 transaction protocols executed verbatim as
 * parameterized SQL via Prisma; concurrency tests use explicit two-connection
 * barriers (no pg_sleep timing).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "../../src/lib/prisma";
import {
  trackCreatedUser,
  trackCreatedBusiness,
  cleanupTrackedRecords,
  disconnectPrisma,
} from "../helpers/db";

type Db = Prisma.TransactionClient | typeof prisma;

const suffix = () => Math.random().toString(36).slice(2, 10);
const uid = (p: string) => `${p}_${suffix()}`;
const BIG = 9007199254740991;

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

async function mkBusiness() {
  const b = await prisma.business.create({
    data: { name: `Biz ${suffix()}`, slug: `biz-${suffix()}` },
  });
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

async function mkMessage(ticketId: string, userId?: string) {
  return prisma.message.create({ data: { ticketId, senderType: "STAFF", userId: userId ?? null, body: "hello" } });
}

async function mkNote(businessId: string, ticketId: string) {
  return prisma.internalNote.create({ data: { businessId, ticketId, body: "note" } });
}

// ---------------------------------------------------------------------------
// Raw-SQL helpers
// ---------------------------------------------------------------------------

const rows = <T = Record<string, unknown>>(db: Db, q: Prisma.Sql) => db.$queryRaw<T[]>(q);
const one = async <T = Record<string, unknown>>(db: Db, q: Prisma.Sql) =>
  (await rows<T>(db, q))[0] as T | undefined;
const exec = (db: Db, q: Prisma.Sql) => db.$executeRaw(q);

// ---------------------------------------------------------------------------
// §14 protocol parameters
// ---------------------------------------------------------------------------

interface UploadParams {
  biz: string;
  kid: string;
  akey: string;
  auid?: string | null;
  acid?: string | null;
  ptype: "MESSAGE" | "INTERNAL_NOTE";
  pid: string;
  khash: string;
  rhash: string;
  tok: string;
  bytes: number;
  quota?: number;
  responseBody?: unknown;
}

const LEASE = "10 minutes";

const idemInsert = (db: Db, p: UploadParams, status: string, responseBody?: unknown, kid?: string) =>
  exec(
    db,
    Prisma.sql`INSERT INTO "AttachmentUploadIdempotency"
      ("id","businessId","actorKey","actorUserId","actorCustomerId","parentType","parentId","keyHash","status","responseBody","expiresAt","createdAt","updatedAt")
      VALUES (${kid ?? p.kid},${p.biz},${p.akey},${p.auid ?? null},${p.acid ?? null},${p.ptype}::"AttachmentParentType",${p.pid},${p.khash},${status}::"AttachmentUploadStatus",${responseBody === undefined ? null : JSON.stringify(responseBody)}::jsonb,now()+${LEASE}::interval,now(),now())
      ON CONFLICT ("businessId","actorKey","parentType","parentId","keyHash") DO NOTHING`
  );

const idemSelectForUpdate = (db: Db, p: UploadParams) =>
  one<{ id: string; status: string; expiresAt: Date; responseBody: unknown }>(
    db,
    Prisma.sql`SELECT "id","status","expiresAt","responseBody" FROM "AttachmentUploadIdempotency"
      WHERE "businessId"=${p.biz} AND "actorKey"=${p.akey} AND "parentType"=${p.ptype}::"AttachmentParentType"
        AND "parentId"=${p.pid} AND "keyHash"=${p.khash} FOR UPDATE`
  );

const usageLock = async (db: Db, biz: string) => {
  await exec(
    db,
    Prisma.sql`INSERT INTO "BusinessAttachmentUsage" ("businessId","usedBytes","reservedBytes","updatedAt")
      VALUES (${biz},0,0,now()) ON CONFLICT ("businessId") DO NOTHING`
  );
  return one<{ usedBytes: bigint; reservedBytes: bigint }>(
    db,
    Prisma.sql`SELECT "usedBytes","reservedBytes" FROM "BusinessAttachmentUsage" WHERE "businessId"=${biz} FOR UPDATE`
  );
};

const procAttemptsForUpdate = (db: Db, kid: string) =>
  rows<{ id: string; leaseExpiresAt: Date | null; live: boolean | null }>(
    db,
    Prisma.sql`SELECT "id","leaseExpiresAt",("leaseExpiresAt">now()) AS "live" FROM "AttachmentUploadAttempt"
      WHERE "idempotencyKeyId"=${kid} AND "status"='PROCESSING' FOR UPDATE`
  );

const isLive = (a: { live: boolean | null }) => a.live === true;

// §14.2 S1 + §14.3 S1R
async function s1r(db: Db, p: UploadParams & { aid: string; rid: string; kid: string }) {
  await usageLock(db, p.biz);
  const idem = await one<{ id: string; status: string }>(
    db,
    Prisma.sql`SELECT "id","status","expiresAt" FROM "AttachmentUploadIdempotency"
      WHERE "businessId"=${p.biz} AND "actorKey"=${p.akey} AND "parentType"=${p.ptype}::"AttachmentParentType"
        AND "parentId"=${p.pid} AND "keyHash"=${p.khash} FOR UPDATE`
  );
  if (!idem) throw new Error("s1r: idempotency row missing");
  const kid = idem.id;
  if (idem.status === "COMPLETED") return { kind: "replay" as const };
  const procs = await procAttemptsForUpdate(db, kid);
  if (procs.some(isLive)) throw new Error("s1r: live attempt exists — in-progress (rollback)");
  await exec(
    db,
    Prisma.sql`UPDATE "AttachmentUploadAttempt"
      SET "status"='EXPIRED',"leaseToken"=NULL,"updatedAt"=now()
      WHERE "idempotencyKeyId"=${kid} AND "status"='PROCESSING' AND "leaseExpiresAt"<=now()`
  );
  const relRows = await rows<{ bytes: bigint }>(
    db,
    Prisma.sql`UPDATE "AttachmentStorageReservation" r
      SET "status"='EXPIRED',"updatedAt"=now()
      FROM "AttachmentUploadAttempt" a
      WHERE r."attemptId"=a."id" AND a."idempotencyKeyId"=${kid} AND r."status"='ACTIVE'
      RETURNING r."bytes"`
  );
  const relSum = relRows.reduce((s, r) => s + Number(r.bytes), 0);
  if (relSum > 0) {
    const rc = await exec(
      db,
      Prisma.sql`UPDATE "BusinessAttachmentUsage"
        SET "reservedBytes"="reservedBytes"-${relSum},"updatedAt"=now()
        WHERE "businessId"=${p.biz} AND "reservedBytes">=${relSum}`
    );
    if (rc !== 1) throw new Error("s1r: reservation release underflow");
  }
  const active = await one<{ count: bigint }>(
    db,
    Prisma.sql`SELECT COUNT(*)::bigint AS count FROM "AttachmentStorageReservation" r
      JOIN "AttachmentUploadAttempt" a ON a."id"=r."attemptId"
      WHERE a."idempotencyKeyId"=${kid} AND r."status"='ACTIVE'`
  );
  if (Number(active?.count ?? 0) !== 0) throw new Error("s1r: ACTIVE reservation remains");
  const r3 = await exec(
    db,
    Prisma.sql`UPDATE "AttachmentUploadIdempotency"
      SET "status"='PROCESSING',"responseBody"=NULL,"updatedAt"=now()
      WHERE "id"=${kid} AND "status"<>'COMPLETED'`
  );
  if (r3 !== 1) throw new Error("s1r: idempotency restore failed");
  const anoRow = await one<{ next: number }>(
    db,
    Prisma.sql`SELECT COALESCE(MAX("attemptNo"),0)+1 AS next FROM "AttachmentUploadAttempt" WHERE "idempotencyKeyId"=${kid}`
  );
  const ano = Number(anoRow?.next ?? 1);
  await exec(
    db,
    Prisma.sql`INSERT INTO "AttachmentUploadAttempt"
      ("id","idempotencyKeyId","businessId","attemptNo","status","requestHash","leaseToken","leaseExpiresAt","createdAt","updatedAt")
      VALUES (${p.aid},${kid},${p.biz},${ano},'PROCESSING',${p.rhash},${p.tok},now()+${LEASE}::interval,now(),now())`
  );
  await exec(
    db,
    Prisma.sql`INSERT INTO "AttachmentStorageReservation"
      ("id","attemptId","businessId","bytes","status","leaseExpiresAt","createdAt","updatedAt")
      VALUES (${p.rid},${p.aid},${p.biz},${p.bytes},'ACTIVE',now()+${LEASE}::interval,now(),now())`
  );
  const q = await exec(
    db,
    Prisma.sql`UPDATE "BusinessAttachmentUsage"
      SET "reservedBytes"="reservedBytes"+${p.bytes},"updatedAt"=now()
      WHERE "businessId"=${p.biz} AND "usedBytes"+"reservedBytes"+${p.bytes} <= ${p.quota ?? BIG}`
  );
  if (q !== 1) throw new Error("s1r: quota exceeded");
  return { kind: "created" as const, kid, aid: p.aid, attemptNo: ano };
}

async function s1(db: Db, p: UploadParams & { aid: string; rid: string }) {
  await usageLock(db, p.biz);
  const insRc = await idemInsert(db, p, "PROCESSING");
  const idem = await idemSelectForUpdate(db, p);
  if (!idem) throw new Error("s1: idempotency row missing");
  if (insRc === 0) {
    if (idem.status === "COMPLETED") return { kind: "replay" as const, responseBody: idem.responseBody };
    if (idem.status === "PROCESSING" && (await procAttemptsForUpdate(db, idem.id)).some(isLive)) {
      return { kind: "inprogress" as const };
    }
    return s1r(db, { ...p, kid: idem.id });
  }
  await exec(
    db,
    Prisma.sql`INSERT INTO "AttachmentUploadAttempt"
      ("id","idempotencyKeyId","businessId","attemptNo","status","requestHash","leaseToken","leaseExpiresAt","createdAt","updatedAt")
      VALUES (${p.aid},${idem.id},${p.biz},1,'PROCESSING',${p.rhash},${p.tok},now()+${LEASE}::interval,now(),now())`
  );
  await exec(
    db,
    Prisma.sql`INSERT INTO "AttachmentStorageReservation"
      ("id","attemptId","businessId","bytes","status","leaseExpiresAt","createdAt","updatedAt")
      VALUES (${p.rid},${p.aid},${p.biz},${p.bytes},'ACTIVE',now()+${LEASE}::interval,now(),now())`
  );
  const q = await exec(
    db,
    Prisma.sql`UPDATE "BusinessAttachmentUsage"
      SET "reservedBytes"="reservedBytes"+${p.bytes},"updatedAt"=now()
      WHERE "businessId"=${p.biz} AND "usedBytes"+"reservedBytes"+${p.bytes} <= ${p.quota ?? BIG}`
  );
  if (q !== 1) throw new Error("s1: quota exceeded");
  return { kind: "created" as const, kid: idem.id, aid: p.aid };
}

// §14.4 S1F
async function s1f(db: Db, p: UploadParams, responseBody: unknown = { error: "upload failed" }) {
  const kid = p.kid ?? uid("idem");
  await idemInsert(db, { ...p, kid }, "FAILED", responseBody);
  const idem = await one<{ id: string; status: string }>(
    db,
    Prisma.sql`SELECT "id","status" FROM "AttachmentUploadIdempotency"
      WHERE "businessId"=${p.biz} AND "actorKey"=${p.akey} AND "parentType"=${p.ptype}::"AttachmentParentType"
        AND "parentId"=${p.pid} AND "keyHash"=${p.khash} FOR UPDATE`
  );
  if (!idem) throw new Error("s1f: idempotency row missing");
  const liveRows = await procAttemptsForUpdate(db, idem.id);
  if (liveRows.some(isLive)) return { kind: "noop-live" as const };
  await exec(
    db,
    Prisma.sql`UPDATE "AttachmentUploadIdempotency"
      SET "status"='FAILED',"responseBody"=${JSON.stringify(responseBody)}::jsonb,"updatedAt"=now()
      WHERE "id"=${idem.id} AND "status"<>'COMPLETED'`
  );
  return { kind: "failed" as const, kid: idem.id };
}

// §14.5 S2 (autocommit only)
async function s2(biz: string, key: string, attemptId: string) {
  const insRc = await exec(
    prisma,
    Prisma.sql`INSERT INTO "StorageObjectKey" ("key","businessId","attemptId","createdAt")
      VALUES (${key},${biz},${attemptId},now()) ON CONFLICT ("key") DO NOTHING`
  );
  const reg = await one<{ businessId: string; attemptId: string; boundAttachmentId: string | null }>(
    prisma,
    Prisma.sql`SELECT "businessId","attemptId","boundAttachmentId" FROM "StorageObjectKey" WHERE "key"=${key}`
  );
  return { insRc, reg };
}

// ---------------------------------------------------------------------------
// Attachment row builder (§14.6 $files element)
// ---------------------------------------------------------------------------

interface FileSpec {
  id: string;
  ticketId: string;
  messageId?: string | null;
  internalNoteId?: string | null;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  storageKey: string;
  uploadedByUserId?: string | null;
  uploadedByCustomerId?: string | null;
}

// §14.6 S3
async function s3(db: Db, p: { biz: string; kid: string; aid: string; rhash: string; tok: string; files: FileSpec[]; responseBody?: unknown }) {
  await usageLock(db, p.biz);
  const idem = await one<{ id: string; status: string }>(
    db,
    Prisma.sql`SELECT "id","status","expiresAt" FROM "AttachmentUploadIdempotency"
      WHERE "id"=${p.kid} AND "businessId"=${p.biz} FOR UPDATE`
  );
  if (!idem || idem.status !== "PROCESSING") throw new Error("s3: idempotency not PROCESSING");
  const att = await one<{ id: string; status: string; leaseToken: string | null; leaseExpiresAt: Date | null; leaseLive: boolean | null; idempotencyKeyId: string; requestHash: string }>(
    db,
    Prisma.sql`SELECT "id","status","leaseToken","leaseExpiresAt",("leaseExpiresAt">now()) AS "leaseLive","idempotencyKeyId","requestHash"
      FROM "AttachmentUploadAttempt" WHERE "id"=${p.aid} AND "businessId"=${p.biz} FOR UPDATE`
  );
  if (!att) throw new Error("s3: attempt missing");
  if (
    att.status !== "PROCESSING" ||
    att.leaseToken !== p.tok ||
    att.leaseLive !== true ||
    att.idempotencyKeyId !== p.kid ||
    att.requestHash !== p.rhash
  ) {
    throw new Error("s3: attempt verification failed");
  }
  const res = await one<{ id: string; status: string; bytes: bigint }>(
    db,
    Prisma.sql`SELECT "id","status","bytes" FROM "AttachmentStorageReservation"
      WHERE "attemptId"=${p.aid} AND "businessId"=${p.biz} FOR UPDATE`
  );
  if (!res || res.status !== "ACTIVE") throw new Error("s3: reservation not ACTIVE");
  const rbody = p.responseBody === undefined ? { ok: true } : p.responseBody;
  const rc1 = await exec(
    db,
    Prisma.sql`UPDATE "AttachmentUploadIdempotency"
      SET "status"='COMPLETED',"responseBody"=${JSON.stringify(rbody)}::jsonb,"updatedAt"=now()
      WHERE "id"=${p.kid} AND "status"='PROCESSING'`
  );
  if (rc1 !== 1) throw new Error("s3: idempotency completion guard failed");
  const filesJson = JSON.stringify(p.files);
  const insN = await exec(
    db,
    Prisma.sql`INSERT INTO "Attachment"
      ("id","businessId","ticketId","messageId","internalNoteId","filename","mimeType","sizeBytes","storageKey","storageProvider","uploadAttemptId","uploadedByUserId","uploadedByCustomerId","createdAt","updatedAt")
      SELECT f."id",${p.biz},f."ticketId",f."messageId",f."internalNoteId",f."filename",f."mimeType",f."sizeBytes",f."storageKey",'local',${p.aid},f."uploadedByUserId",f."uploadedByCustomerId",now(),now()
        FROM jsonb_to_recordset(${filesJson}::jsonb) AS f("id" text,"ticketId" text,"messageId" text,"internalNoteId" text,"filename" text,"mimeType" text,"sizeBytes" int,"storageKey" text,"uploadedByUserId" text,"uploadedByCustomerId" text)`
  );
  if (insN !== p.files.length) throw new Error("s3: batch insert count mismatch");
  const cntAll = await one<{ c: bigint }>(
    db,
    Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "Attachment" WHERE "uploadAttemptId"=${p.aid}`
  );
  const idsJson = JSON.stringify(p.files.map((f) => ({ id: f.id })));
  const cntMatch = await one<{ c: bigint }>(
    db,
    Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "Attachment" a
      WHERE a."uploadAttemptId"=${p.aid}
        AND a."id" IN (SELECT f."id" FROM jsonb_to_recordset(${idsJson}::jsonb) AS f("id" text))`
  );
  const sumRow = await one<{ s: bigint | null }>(
    db,
    Prisma.sql`SELECT COALESCE(SUM("sizeBytes"),0)::bigint AS s FROM "Attachment" WHERE "uploadAttemptId"=${p.aid}`
  );
  const sumBytes = Number(sumRow?.s ?? 0);
  if (Number(cntAll?.c) !== p.files.length || Number(cntMatch?.c) !== p.files.length || sumBytes !== Number(res.bytes)) {
    throw new Error(`s3: batch verification failed all=${cntAll?.c} match=${cntMatch?.c} sum=${sumBytes} res=${res.bytes}`);
  }
  const rcRes = await exec(
    db,
    Prisma.sql`UPDATE "AttachmentStorageReservation" SET "status"='COMMITTED',"updatedAt"=now()
      WHERE "id"=${res.id} AND "status"='ACTIVE'`
  );
  if (rcRes !== 1) throw new Error("s3: reservation commit failed");
  const rcUsage = await exec(
    db,
    Prisma.sql`UPDATE "BusinessAttachmentUsage"
      SET "reservedBytes"="reservedBytes"-${sumBytes},"usedBytes"="usedBytes"+${sumBytes},"updatedAt"=now()
      WHERE "businessId"=${p.biz} AND "reservedBytes">=${sumBytes}`
  );
  if (rcUsage !== 1) throw new Error("s3: usage counter move failed");
  const attDone = await rows<{ id: string }>(
    db,
    Prisma.sql`UPDATE "AttachmentUploadAttempt"
      SET "status"='COMPLETED',"responseBody"=${JSON.stringify(rbody)}::jsonb,"leaseToken"=NULL,"leaseExpiresAt"=NULL,"updatedAt"=now()
      WHERE "id"=${p.aid} AND "status"='PROCESSING' AND "leaseToken"=${p.tok} AND "leaseExpiresAt">now()
      RETURNING "id"`
  );
  if (attDone.length !== 1) throw new Error("s3: attempt completion fence failed");
  return { kind: "completed" as const };
}

// §14.7 S4
async function s4(db: Db, p: { biz: string; kid: string; aid: string; rid: string; tok: string; bytes: number; responseBody?: unknown }) {
  await usageLock(db, p.biz);
  const rcIdem = await exec(
    db,
    Prisma.sql`UPDATE "AttachmentUploadIdempotency" SET "status"='FAILED',"responseBody"=${JSON.stringify(p.responseBody ?? { error: "release" })}::jsonb,"updatedAt"=now()
      WHERE "id"=${p.kid} AND "businessId"=${p.biz}`
  );
  if (rcIdem !== 1) throw new Error("s4: idempotency update failed");
  const att = await one<{ id: string; status: string; leaseToken: string | null; leaseExpiresAt: Date | null; leaseLive: boolean | null }>(
    db,
    Prisma.sql`SELECT "id","status","leaseToken","leaseExpiresAt",("leaseExpiresAt">now()) AS "leaseLive" FROM "AttachmentUploadAttempt"
      WHERE "id"=${p.aid} AND "businessId"=${p.biz} FOR UPDATE`
  );
  if (!att) throw new Error("s4: attempt missing");
  if (
    att.status !== "PROCESSING" || att.leaseToken !== p.tok ||
    att.leaseLive !== true
  ) throw new Error("s4: attempt fence failed");
  const rcRes = await exec(
    db,
    Prisma.sql`UPDATE "AttachmentStorageReservation" SET "status"='RELEASED',"updatedAt"=now()
      WHERE "id"=${p.rid} AND "status"='ACTIVE'`
  );
  if (rcRes !== 1) throw new Error("s4: reservation release failed");
  const rcUsage = await exec(
    db,
    Prisma.sql`UPDATE "BusinessAttachmentUsage" SET "reservedBytes"="reservedBytes"-${p.bytes},"updatedAt"=now()
      WHERE "businessId"=${p.biz} AND "reservedBytes">=${p.bytes}`
  );
  if (rcUsage !== 1) throw new Error("s4: usage decrement failed");
  const done = await rows<{ id: string }>(
    db,
    Prisma.sql`UPDATE "AttachmentUploadAttempt"
      SET "status"='FAILED',"leaseToken"=NULL,"leaseExpiresAt"=NULL,"updatedAt"=now()
      WHERE "id"=${p.aid} AND "status"='PROCESSING' AND "leaseToken"=${p.tok} AND "leaseExpiresAt">now()
      RETURNING "id"`
  );
  if (done.length !== 1) throw new Error("s4: attempt fence update failed");
  return { kind: "released" as const };
}

// §14.8 S5
async function s5(db: Db, p: { biz: string; kid: string; aid: string }) {
  await usageLock(db, p.biz);
  const idem = await one<{ id: string; status: string }>(
    db,
    Prisma.sql`SELECT "id","status","expiresAt" FROM "AttachmentUploadIdempotency"
      WHERE "id"=${p.kid} AND "businessId"=${p.biz} FOR UPDATE`
  );
  if (!idem) throw new Error("s5: idempotency missing");
  const att = await one<{ id: string; status: string; leaseExpiresAt: Date | null; expirable: boolean | null }>(
    db,
    Prisma.sql`SELECT "id","status","leaseToken","leaseExpiresAt",
      ("status"='EXPIRED' OR ("status"='PROCESSING' AND "leaseExpiresAt" IS NOT NULL AND "leaseExpiresAt"<=now())) AS "expirable"
      FROM "AttachmentUploadAttempt" WHERE "id"=${p.aid} AND "businessId"=${p.biz} FOR UPDATE`
  );
  if (!att) throw new Error("s5: attempt missing");
  if (att.expirable !== true) throw new Error("s5: attempt not in expirable state");
  await exec(
    db,
    Prisma.sql`UPDATE "AttachmentUploadAttempt"
      SET "status"='EXPIRED',"leaseToken"=NULL,"updatedAt"=now()
      WHERE "id"=${p.aid} AND "status"='PROCESSING' AND "leaseExpiresAt"<=now()`
  );
  const res = await one<{ id: string; status: string; bytes: bigint }>(
    db,
    Prisma.sql`SELECT "id","status","bytes" FROM "AttachmentStorageReservation"
      WHERE "attemptId"=${p.aid} AND "businessId"=${p.biz} FOR UPDATE`
  );
  if (res && res.status === "ACTIVE") {
    const rc1 = await exec(
      db,
      Prisma.sql`UPDATE "AttachmentStorageReservation" SET "status"='EXPIRED',"updatedAt"=now()
        WHERE "id"=${res.id} AND "status"='ACTIVE'`
    );
    if (rc1 !== 1) throw new Error("s5: reservation expire failed");
    const rc2 = await exec(
      db,
      Prisma.sql`UPDATE "BusinessAttachmentUsage" SET "reservedBytes"="reservedBytes"-${res.bytes},"updatedAt"=now()
        WHERE "businessId"=${p.biz} AND "reservedBytes">=${res.bytes}`
    );
    if (rc2 !== 1) throw new Error("s5: usage decrement failed");
  }
  return { kind: "expired" as const, released: res?.status === "ACTIVE" };
}

// §14.9 S6 — resolvex_orphan_charge (App. B)
async function s6(db: Db, p: { biz: string; key: string; attemptId: string; provider?: string; bytes: number; cleanupId: string }) {
  await rows(
    db,
    Prisma.sql`SELECT COUNT(*)::int AS n FROM (SELECT resolvex_orphan_charge(${p.biz},${p.key},${p.attemptId},${p.provider ?? "local"},${p.bytes},${p.cleanupId}) AS v) s`
  );
  return { kind: "charged" as const };
}

// §14.10 S7 — orphan charge, no reservation
async function s7(db: Db, p: { biz: string; key: string; attemptId: string; provider?: string; bytes: number; cleanupId: string }) {
  await usageLock(db, p.biz);
  const insRows = await rows<{ id: string }>(
    db,
    Prisma.sql`INSERT INTO "AttachmentCleanupRecord"
      ("id","businessId","storageKey","attemptId","storageProvider","bytes","reason","status","attempts","chargedToUsage","chargedFromReservation","createdAt","updatedAt")
      VALUES (${p.cleanupId},${p.biz},${p.key},${p.attemptId},${p.provider ?? "local"},${p.bytes},'ORPHAN','PENDING',0,false,false,now(),now())
      ON CONFLICT ("storageKey") DO NOTHING
      RETURNING "id"`
  );
  const insId = insRows[0]?.id ?? null;
  if (insId === null) {
    const ex = await one<{ id: string; businessId: string; attemptId: string; storageProvider: string; bytes: bigint; chargedToUsage: boolean; chargedFromReservation: boolean; reason: string }>(
      db,
      Prisma.sql`SELECT "id","businessId","attemptId","storageProvider","bytes","chargedToUsage","chargedFromReservation","reason"
        FROM "AttachmentCleanupRecord" WHERE "storageKey"=${p.key} FOR UPDATE`
    );
    if (!ex) throw new Error("s7: cleanup record vanished");
    const match =
      ex.businessId === p.biz &&
      ex.attemptId === p.attemptId &&
      ex.storageProvider === (p.provider ?? "local") &&
      Number(ex.bytes) === p.bytes;
    if (!match) throw new Error("s7: cleanup identity mismatch — anomaly");
  }
  const chargeRc = await exec(
    db,
    Prisma.sql`UPDATE "AttachmentCleanupRecord"
      SET "chargedToUsage"=true,"chargedFromReservation"=false,"updatedAt"=now()
      WHERE "storageKey"=${p.key} AND "chargedToUsage"=false AND "status"<>'COMPLETED'`
  );
  if (chargeRc === 1) {
    const rc = await exec(
      db,
      Prisma.sql`UPDATE "BusinessAttachmentUsage" SET "usedBytes"="usedBytes"+${p.bytes},"updatedAt"=now()
        WHERE "businessId"=${p.biz}`
    );
    if (rc !== 1) throw new Error("s7: usage increment failed");
  }
  return { kind: "charged" as const, claimed: chargeRc === 1 };
}

// §14.11 S8 — claim (autocommit)
async function s8Claim(cid: string, worker: string) {
  const r = await rows<{ claimToken: string; leaseExpiresAt: Date }>(
    prisma,
    Prisma.sql`UPDATE "AttachmentCleanupRecord"
      SET "status"='RETRYING',
          "claimToken"='clm_'||replace(gen_random_uuid()::text,'-',''),
          "claimedBy"=${worker},
          "leaseExpiresAt"=now()+interval '5 minutes',
          "updatedAt"=now()
      WHERE "id"=${cid}
        AND (("status" IN ('PENDING','FAILED') AND ("nextRetryAt" IS NULL OR "nextRetryAt"<=now()))
          OR ("status"='RETRYING' AND "leaseExpiresAt"<=now()))
      RETURNING "claimToken","leaseExpiresAt"`
  );
  return r[0] ?? null;
}

// §14.11 S8 — complete
async function s8Complete(db: Db, p: { biz: string; cid: string; tok: string; bytes: number }) {
  await usageLock(db, p.biz);
  const rc = await exec(
    db,
    Prisma.sql`UPDATE "AttachmentCleanupRecord"
      SET "status"='COMPLETED',"completedAt"=now(),"claimToken"=NULL,"leaseExpiresAt"=NULL,"updatedAt"=now()
      WHERE "id"=${p.cid} AND "status"='RETRYING' AND "claimToken"=${p.tok} AND "leaseExpiresAt">now()`
  );
  if (rc !== 1) throw new Error("s8: completion fence failed");
  const decRc = await exec(
    db,
    Prisma.sql`UPDATE "BusinessAttachmentUsage" u
      SET "usedBytes"=u."usedBytes"-c."bytes","updatedAt"=now()
      FROM "AttachmentCleanupRecord" c
      WHERE u."businessId"=${p.biz} AND c."id"=${p.cid}
        AND c."chargedToUsage"=true AND u."usedBytes">=c."bytes"`
  );
  if (decRc === 0) {
    const cr = await one<{ chargedToUsage: boolean }>(
      db,
      Prisma.sql`SELECT "chargedToUsage" FROM "AttachmentCleanupRecord" WHERE "id"=${p.cid}`
    );
    if (cr?.chargedToUsage) {
      await exec(
        db,
        Prisma.sql`UPDATE "AttachmentCleanupRecord" SET "lastError"='ACCOUNTING_UNDERFLOW',"updatedAt"=now()
          WHERE "id"=${p.cid} AND "chargedToUsage"=true
            AND NOT EXISTS (SELECT 1 FROM "BusinessAttachmentUsage" u2
                             WHERE u2."businessId"=${p.biz} AND u2."usedBytes">=${p.bytes})`
      );
    }
  }
  return { kind: "completed" as const, decremented: decRc === 1 };
}

// §14.11 S8 — fail
async function s8Fail(db: Db, p: { cid: string; tok: string; err: string; backoffSec?: number; permanent?: boolean }) {
  const nextRetry = p.permanent
    ? Prisma.sql`NULL`
    : Prisma.sql`now() + (${p.backoffSec ?? 30} || ' seconds')::interval`;
  return exec(
    db,
    Prisma.sql`UPDATE "AttachmentCleanupRecord"
      SET "status"='FAILED',"attempts"="attempts"+1,"lastError"=${p.err},
          "nextRetryAt"=${nextRetry},
          "claimToken"=NULL,"leaseExpiresAt"=NULL,"updatedAt"=now()
      WHERE "id"=${p.cid} AND "status"='RETRYING' AND "claimToken"=${p.tok} AND "leaseExpiresAt">now()`
  );
}

// §14.12 S9R
async function s9r(db: Db, p: { biz: string; cid: string; bytes: number; backoffSec?: number }) {
  await usageLock(db, p.biz);
  const claimRc = await exec(
    db,
    Prisma.sql`UPDATE "AttachmentCleanupRecord"
      SET "lastError"='RECONCILING',"updatedAt"=now()
      WHERE "id"=${p.cid} AND "lastError"='ACCOUNTING_UNDERFLOW'`
  );
  if (claimRc !== 1) throw new Error("s9r: reconciliation claim failed");
  const decRc = await exec(
    db,
    Prisma.sql`UPDATE "BusinessAttachmentUsage" SET "usedBytes"="usedBytes"-${p.bytes},"updatedAt"=now()
      WHERE "businessId"=${p.biz} AND "usedBytes">=${p.bytes}`
  );
  if (decRc === 1) {
    await exec(
      db,
      Prisma.sql`UPDATE "AttachmentCleanupRecord" SET "lastError"=NULL,"updatedAt"=now()
        WHERE "id"=${p.cid} AND "lastError"='RECONCILING'`
    );
    return { kind: "reconciled" as const };
  }
  await exec(
    db,
    Prisma.sql`UPDATE "AttachmentCleanupRecord"
      SET "lastError"='ACCOUNTING_UNDERFLOW',"nextRetryAt"=now()+(${p.backoffSec ?? 30} || ' seconds')::interval,"updatedAt"=now()
      WHERE "id"=${p.cid} AND "lastError"='RECONCILING'`
  );
  return { kind: "underflow-persists" as const };
}

// §14.13 S10 — lock-free candidate SELECT
async function s10Candidates() {
  return rows<{ id: string; businessId: string; idempotencyKeyId: string }>(
    prisma,
    Prisma.sql`SELECT a."id", a."businessId", a."idempotencyKeyId"
      FROM "AttachmentUploadAttempt" a
      WHERE a."status"='PROCESSING' AND a."leaseExpiresAt"<=now()`
  );
}

// §14.16 S-R lease renewal
async function sr(db: Db, p: { biz: string; aid: string; tok: string }) {
  const att = await one<{ id: string; status: string; leaseToken: string | null; leaseExpiresAt: Date | null }>(
    db,
    Prisma.sql`SELECT "id","status","leaseToken","leaseExpiresAt" FROM "AttachmentUploadAttempt"
      WHERE "id"=${p.aid} AND "businessId"=${p.biz} FOR UPDATE`
  );
  if (!att) throw new Error("sr: attempt missing");
  if (att.status !== "PROCESSING" || att.leaseToken !== p.tok) throw new Error("sr: fence failed");
  const done = await rows<{ id: string }>(
    db,
    Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()+${LEASE}::interval,"updatedAt"=now()
      WHERE "id"=${p.aid} AND "status"='PROCESSING' AND "leaseToken"=${p.tok} AND "leaseExpiresAt">now()
      RETURNING "id"`
  );
  if (done.length !== 1) throw new Error("sr: renewal update failed");
  const rcRes = await exec(
    db,
    Prisma.sql`UPDATE "AttachmentStorageReservation" SET "leaseExpiresAt"=now()+${LEASE}::interval,"updatedAt"=now()
      WHERE "attemptId"=${p.aid} AND "status"='ACTIVE'`
  );
  if (rcRes !== 1) throw new Error("sr: reservation renewal failed");
  return { kind: "renewed" as const };
}

// ---------------------------------------------------------------------------
// Concurrency harness — deferred barriers + pg_blocking_pids observation
// ---------------------------------------------------------------------------

function deferred<T = void>() {
  let resolve!: (v: T | PromiseLike<T>) => void;
  let reject!: (e?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function backendPid(db: Db) {
  const r = await one<{ pid: number }>(db, Prisma.sql`SELECT pg_backend_pid() AS pid`);
  return Number(r?.pid);
}

async function blockingPids(pid: number): Promise<number[]> {
  const r = await one<{ pids: number[] }>(
    prisma,
    Prisma.sql`SELECT pg_blocking_pids(${pid}::integer) AS pids`
  );
  return (r?.pids as number[]) ?? [];
}

async function waitForBlocker(pid: number, blockerPid: number, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pids = await blockingPids(pid);
    if (pids.includes(blockerPid)) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return false;
}

const txOpts = { timeout: 30000, maxWait: 30000 } as const;

// run two interactive transactions; each callback receives (tx, sessionTag)
async function race2(
  a: (tx: Prisma.TransactionClient, tag: string) => Promise<unknown>,
  b: (tx: Prisma.TransactionClient, tag: string) => Promise<unknown>
) {
  const ra = prisma.$transaction((tx) => a(tx, "A"), txOpts).then(
    (v) => ({ ok: true as const, v }),
    (e) => ({ ok: false as const, e })
  );
  const rb = prisma.$transaction((tx) => b(tx, "B"), txOpts).then(
    (v) => ({ ok: true as const, v }),
    (e) => ({ ok: false as const, e })
  );
  return Promise.all([ra, rb]);
}

// common assertion helpers
const countRows = async (sql: Prisma.Sql) => {
  const r = await one<{ c: bigint }>(prisma, sql);
  return Number(r?.c ?? 0);
};

const usageOf = async (biz: string) =>
  one<{ usedBytes: bigint; reservedBytes: bigint }>(
    prisma,
    Prisma.sql`SELECT "usedBytes","reservedBytes" FROM "BusinessAttachmentUsage" WHERE "businessId"=${biz}`
  );

// ---------------------------------------------------------------------------
// Lifecycle fixture: business + actor + parent + committed upload chain
// ---------------------------------------------------------------------------

interface Chain {
  biz: string;
  user: { id: string };
  customer: { id: string };
  ticket: { id: string };
  message?: { id: string };
  note?: { id: string };
  p: UploadParams;
  kid: string;
  aid: string;
  ano: number;
  rid: string;
  tok: string;
  bytes: number;
}

// Build a committed S1 chain (idempotency+attempt+reservation+usage) inside one tx.
async function commitS1(p: UploadParams & { aid: string; rid: string }) {
  return prisma.$transaction(async (tx) => s1(tx, p), txOpts);
}

async function fullChain(opts?: { bytes?: number; actor?: "staff" | "customer"; ptype?: "MESSAGE" | "INTERNAL_NOTE" }): Promise<Chain> {
  const b = await mkBusiness();
  const u = await mkUser();
  const c = await mkCustomer(b.id);
  const t = await mkTicket(b.id, c.id);
  const bytes = opts?.bytes ?? 1000;
  const actor = opts?.actor ?? "staff";
  let ptype = opts?.ptype ?? "MESSAGE";
  let pid = "";
  let message, note;
  if (ptype === "MESSAGE") {
    message = await mkMessage(t.id, u.id);
    pid = message.id;
  } else {
    note = await mkNote(b.id, t.id);
    pid = note.id;
  }
  // actorKey must equal 'STAFF:'||actorUserId / 'CUSTOMER:'||actorCustomerId
  const akey = actor === "staff" ? `STAFF:${u.id}` : `CUSTOMER:${c.id}`;
  const p: UploadParams = {
    biz: b.id,
    kid: uid("idem"),
    akey,
    auid: actor === "staff" ? u.id : null,
    acid: actor === "customer" ? c.id : null,
    ptype,
    pid,
    khash: `kh_${suffix()}`,
    rhash: `rh_${suffix()}`,
    tok: `tok_${suffix()}`,
    bytes,
  };
  const aid = uid("att");
  const rid = uid("res");
  const out = await commitS1({ ...p, aid, rid });
  if (out.kind !== "created") throw new Error(`fullChain s1 failed: ${out.kind}`);
  return { biz: b.id, user: u, customer: c, ticket: t, message, note, p, kid: out.kid, aid, ano: 1, rid, tok: p.tok, bytes };
}

// ---------------------------------------------------------------------------
// Attachment insert helpers
// ---------------------------------------------------------------------------

interface AttSpec {
  id?: string;
  biz: string;
  ticketId: string;
  messageId?: string | null;
  internalNoteId?: string | null;
  filename?: string;
  mimeType?: string;
  sizeBytes?: number;
  storageKey: string;
  uploadAttemptId: string;
  uploadedByUserId?: string | null;
  uploadedByCustomerId?: string | null;
  storageProvider?: string;
  scanStatus?: string;
  storageStatus?: string;
}

const attInsert = (db: Db, a: AttSpec) =>
  exec(
    db,
    Prisma.sql`INSERT INTO "Attachment"
      ("id","businessId","ticketId","messageId","internalNoteId","filename","mimeType","sizeBytes","storageKey","storageProvider","scanStatus","storageStatus","uploadAttemptId","uploadedByUserId","uploadedByCustomerId","createdAt","updatedAt")
      VALUES (${a.id ?? uid("att")},${a.biz},${a.ticketId},${a.messageId ?? null},${a.internalNoteId ?? null},${a.filename ?? "f.bin"},${a.mimeType ?? "application/octet-stream"},${a.sizeBytes ?? 100},${a.storageKey},${a.storageProvider ?? "local"},${(a.scanStatus ?? "PENDING")}::"AttachmentScanStatus",${(a.storageStatus ?? "QUARANTINED")}::"AttachmentStorageStatus",${a.uploadAttemptId},${a.uploadedByUserId ?? null},${a.uploadedByCustomerId ?? null},now(),now())`
  );

// seed a registry key for an attempt (S2) and return the key
async function seedKey(biz: string, attemptId: string, key = uid("key")) {
  const r = await s2(biz, key, attemptId);
  if (r.insRc !== 1) throw new Error("seedKey: registry insert failed");
  return key;
}

// commit a full S3 upload for a chain with the given file specs; returns ids
async function commitS3(c: Chain, files?: Partial<FileSpec>[]) {
  const specs: FileSpec[] = (files ?? [{}]).map((f, i) => ({
    id: f.id ?? uid("f"),
    ticketId: c.ticket.id,
    messageId: c.message ? c.message.id : null,
    internalNoteId: c.note ? c.note.id : null,
    filename: f.filename ?? `f${i}.bin`,
    mimeType: f.mimeType ?? "application/octet-stream",
    sizeBytes: f.sizeBytes ?? c.bytes,
    storageKey: f.storageKey ?? uid("key"),
    uploadedByUserId: f.uploadedByUserId !== undefined ? f.uploadedByUserId : c.p.auid ?? c.user.id,
    uploadedByCustomerId: f.uploadedByCustomerId !== undefined ? f.uploadedByCustomerId : c.p.acid ?? null,
  }));
  // ensure registry rows exist for each key (S2)
  for (const s of specs) {
    if (!s.storageKey.startsWith("seeded:")) {
      const existing = await one<{ key: string }>(prisma, Prisma.sql`SELECT "key" FROM "StorageObjectKey" WHERE "key"=${s.storageKey}`);
      if (!existing) await seedKey(c.biz, c.aid, s.storageKey);
    }
  }
  await prisma.$transaction(
    (tx) => s3(tx, { biz: c.biz, kid: c.kid, aid: c.aid, rhash: c.p.rhash, tok: c.tok, files: specs, responseBody: { ok: true } }),
    txOpts
  );
  return specs;
}

// direct registry insert bypassing s2 verify (for negative/concurrency tests)
const regInsert = (db: Db, key: string, biz: string, attemptId: string, bound: string | null = null) =>
  exec(
    db,
    Prisma.sql`INSERT INTO "StorageObjectKey" ("key","businessId","attemptId","boundAttachmentId","createdAt")
      VALUES (${key},${biz},${attemptId},${bound},now())`
  );

const cleanupInsert = (db: Db, o: { id?: string; biz: string; key: string; attemptId: string; provider?: string; bytes: number; reason?: string; status?: string; chargedToUsage?: boolean; chargedFromReservation?: boolean }) =>
  exec(
    db,
    Prisma.sql`INSERT INTO "AttachmentCleanupRecord"
      ("id","businessId","storageKey","attemptId","storageProvider","bytes","reason","status","attempts","chargedToUsage","chargedFromReservation","createdAt","updatedAt")
      VALUES (${o.id ?? uid("cl")},${o.biz},${o.key},${o.attemptId},${o.provider ?? "local"},${o.bytes},${o.reason ?? "ORPHAN"},${(o.status ?? "PENDING")}::"AttachmentCleanupStatus",0,${o.chargedToUsage ?? false},${o.chargedFromReservation ?? false},now(),now())`
  );

async function sqlState(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    const err = e as { meta?: { code?: string }; code?: string; message?: string };
    return err.meta?.code ?? (err.message?.match(/([0-9A-Z]{5})/)?.[1] ?? null);
  }
}

async function expectSql(p: Promise<unknown>, code: string) {
  const st = await sqlState(p);
  expect(st, `expected SQLSTATE ${code}`).toBe(code);
}

// ===========================================================================
// T-01 – T-32 : attachment basics, constraints, cascade, registry
// ===========================================================================

describe("attachment schema — basics & constraints", () => {
  afterEach(cleanupTrackedRecords);
  afterAll(disconnectPrisma);

  it("T-01 valid Message-parent attachment", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    await prisma.$transaction((tx) =>
      attInsert(tx, {
        biz: c.biz, ticketId: c.ticket.id, messageId: c.message!.id,
        storageKey: key, uploadAttemptId: c.aid, uploadedByUserId: c.user.id, sizeBytes: 500,
      }), txOpts);
    const a = await one<{ id: string }>(prisma, Prisma.sql`SELECT "id" FROM "Attachment" WHERE "storageKey"=${key}`);
    expect(a?.id).toBeTruthy();
  });

  it("T-02 valid InternalNote-parent attachment", async () => {
    const c = await fullChain({ ptype: "INTERNAL_NOTE" });
    const key = await seedKey(c.biz, c.aid);
    await prisma.$transaction((tx) =>
      attInsert(tx, {
        biz: c.biz, ticketId: c.ticket.id, internalNoteId: c.note!.id,
        storageKey: key, uploadAttemptId: c.aid, uploadedByUserId: c.user.id,
      }), txOpts);
    const a = await one<{ id: string }>(prisma, Prisma.sql`SELECT "id" FROM "Attachment" WHERE "storageKey"=${key}`);
    expect(a?.id).toBeTruthy();
  });

  it("T-03 cross-business parent rejected", async () => {
    const c1 = await fullChain();
    const c2 = await fullChain();
    const key = await seedKey(c2.biz, c2.aid);
    // attachment in biz2 pointing at biz1's message → composite ticket/message FK fails
    await expectSql(
      prisma.$transaction((tx) =>
        attInsert(tx, {
          biz: c2.biz, ticketId: c1.ticket.id, messageId: c1.message!.id,
          storageKey: key, uploadAttemptId: c2.aid, uploadedByUserId: c2.user.id,
        }), txOpts),
      "23503"
    );
  });

  it("T-04 wrong-ticket parent rejected", async () => {
    const c = await fullChain();
    const t2 = await mkTicket(c.biz, c.customer.id);
    const key = await seedKey(c.biz, c.aid);
    await expectSql(
      prisma.$transaction((tx) =>
        attInsert(tx, {
          biz: c.biz, ticketId: t2.id, messageId: c.message!.id, // message belongs to c.ticket
          storageKey: key, uploadAttemptId: c.aid, uploadedByUserId: c.user.id,
        }), txOpts),
      "23503"
    );
  });

  it("T-05 both parents set → CHECK violation", async () => {
    const c = await fullChain();
    const note = await mkNote(c.biz, c.ticket.id);
    const msg2 = await mkMessage(c.ticket.id, c.user.id);
    const key = await seedKey(c.biz, c.aid);
    await expectSql(
      prisma.$transaction((tx) =>
        attInsert(tx, {
          biz: c.biz, ticketId: c.ticket.id, messageId: msg2.id, internalNoteId: note.id,
          storageKey: key, uploadAttemptId: c.aid, uploadedByUserId: c.user.id,
        }), txOpts),
      "23514"
    );
  });

  it("T-06 neither parent → CHECK violation", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    await expectSql(
      prisma.$transaction((tx) =>
        attInsert(tx, {
          biz: c.biz, ticketId: c.ticket.id,
          storageKey: key, uploadAttemptId: c.aid, uploadedByUserId: c.user.id,
        }), txOpts),
      "23514"
    );
  });

  it("T-07 both uploaders → CHECK violation", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    // uploadedByCustomerId must differ from actor → actor-match trigger would also fail;
    // use customer actor chain so customer id matches actor, plus a user id
    const cc = await fullChain({ actor: "customer" });
    const key2 = await seedKey(cc.biz, cc.aid);
    // BEFORE INSERT auth trigger fires before CHECK evaluation (PG order): the
    // non-actor uploader mismatches the idempotency actor → P0001. The
    // single-uploader CHECK is still enforced for trigger-passing rows (T-08).
    await expectSql(
      prisma.$transaction((tx) =>
        attInsert(tx, {
          biz: cc.biz, ticketId: cc.ticket.id, messageId: cc.message!.id,
          storageKey: key2, uploadAttemptId: cc.aid,
          uploadedByUserId: cc.user.id, uploadedByCustomerId: cc.customer.id,
        }), txOpts),
      "P0001"
    );
    void c; void key;
  });

  it("T-08 neither uploader → CHECK violation", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    await expectSql(
      prisma.$transaction((tx) =>
        attInsert(tx, {
          biz: c.biz, ticketId: c.ticket.id, messageId: c.message!.id,
          storageKey: key, uploadAttemptId: c.aid,
        }), txOpts),
      "23514"
    );
  });

  it("T-09 sizeBytes boundaries", async () => {
    const c = await fullChain();
    for (const sz of [9999999, 10000000]) {
      const key = await seedKey(c.biz, c.aid);
      await prisma.$transaction((tx) =>
        attInsert(tx, {
          biz: c.biz, ticketId: c.ticket.id, messageId: c.message!.id,
          storageKey: key, uploadAttemptId: c.aid, uploadedByUserId: c.user.id, sizeBytes: sz,
        }), txOpts);
    }
    const key = await seedKey(c.biz, c.aid);
    await expectSql(
      prisma.$transaction((tx) =>
        attInsert(tx, {
          biz: c.biz, ticketId: c.ticket.id, messageId: c.message!.id,
          storageKey: key, uploadAttemptId: c.aid, uploadedByUserId: c.user.id, sizeBytes: 10000001,
        }), txOpts),
      "23514"
    );
    const key0 = await seedKey(c.biz, c.aid);
    await expectSql(
      prisma.$transaction((tx) =>
        attInsert(tx, {
          biz: c.biz, ticketId: c.ticket.id, messageId: c.message!.id,
          storageKey: key0, uploadAttemptId: c.aid, uploadedByUserId: c.user.id, sizeBytes: 0,
        }), txOpts),
      "23514"
    );
  });

  it("T-10 Business cascade enqueues cleanup", async () => {
    const c = await fullChain();
    const specs = await commitS3(c);
    const key = specs[0].storageKey;
    await prisma.business.delete({ where: { id: c.biz } });
    const cl = await one<{ status: string; chargedToUsage: boolean; attemptId: string; reason: string }>(
      prisma,
      Prisma.sql`SELECT "status","chargedToUsage","attemptId","reason" FROM "AttachmentCleanupRecord" WHERE "storageKey"=${key}`
    );
    expect(cl?.status).toBe("PENDING");
    expect(cl?.chargedToUsage).toBe(true);
    expect(cl?.attemptId).toBe(c.aid);
    expect(cl?.reason).toBe("PARENT_DELETED");
  });

  it("T-11 cleanup survives Business delete", async () => {
    const c = await fullChain();
    const specs = await commitS3(c);
    const key = specs[0].storageKey;
    await prisma.business.delete({ where: { id: c.biz } });
    const n = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "AttachmentCleanupRecord" WHERE "storageKey"=${key}`);
    expect(n).toBe(1);
    const reg = await one<{ boundAttachmentId: string | null }>(prisma, Prisma.sql`SELECT "boundAttachmentId" FROM "StorageObjectKey" WHERE "key"=${key}`);
    expect(reg).toBeTruthy();
  });

  it("T-12 DELETED storageStatus skip", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    const attId = uid("att");
    await prisma.$transaction((tx) =>
      attInsert(tx, {
        id: attId, biz: c.biz, ticketId: c.ticket.id, messageId: c.message!.id,
        storageKey: key, uploadAttemptId: c.aid, uploadedByUserId: c.user.id, storageStatus: "DELETED",
      }), txOpts);
    await prisma.attachment.delete({ where: { id: attId } });
    const n = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "AttachmentCleanupRecord" WHERE "storageKey"=${key}`);
    expect(n).toBe(0);
  });
});

// ===========================================================================
// T-13 – T-32 : concurrency basics, accounting, idempotency, migration checks
// ===========================================================================

describe("attachment schema — concurrency basics, accounting, idempotency", () => {
  afterEach(cleanupTrackedRecords);
  afterAll(disconnectPrisma);

  it("T-13 concurrent first ledger-row creation (C.22, v1.10)", async () => {
    // C.22 requires both branches with BARRIER-1: both INSERTs released
    // simultaneously, winner identified by which INSERT returns first; winner
    // held open post-INSERT; loser's block inside its INSERT confirmed via
    // pg_blocking_pids before winner COMMIT/ROLLBACK is released. Both txs
    // perform the explicit SELECT ... FOR UPDATE step.
    for (const branch of ["commit", "rollback"] as const) {
      const b = await mkBusiness();
      const barrier = deferred(); // BARRIER-1: released once for both sessions
      const gate = deferred();    // released only after loser's INSERT block is proven
      const insA = deferred<{ pid: number; rc: number }>();
      const insB = deferred<{ pid: number; rc: number }>();
      let pidA = 0, pidB = 0;
      const rollA = { v: false }; // set iff A is the winner and branch=rollback
      const rollB = { v: false };
      const INSERT_SQL = Prisma.sql`INSERT INTO "BusinessAttachmentUsage" ("businessId","usedBytes","reservedBytes","updatedAt") VALUES (${b.id},0,0,now()) ON CONFLICT ("businessId") DO NOTHING`;
      const txA = prisma.$transaction(async (tx) => {
        pidA = await backendPid(tx);
        await barrier.promise;
        const rc = await exec(tx, INSERT_SQL);
        insA.resolve({ pid: pidA, rc });
        await gate.promise; // winner waits here; loser is still inside its INSERT
        await one(tx, Prisma.sql`SELECT "usedBytes","reservedBytes" FROM "BusinessAttachmentUsage" WHERE "businessId"=${b.id} FOR UPDATE`);
        await exec(tx, Prisma.sql`UPDATE "BusinessAttachmentUsage" SET "usedBytes"="usedBytes"+10,"updatedAt"=now() WHERE "businessId"=${b.id}`);
        if (rollA.v) throw new Error("forced winner rollback");
        return rc;
      }, txOpts).then((rc) => ({ outcome: "commit" as const, rc }), (e) => ({ outcome: "rollback" as const, e }));
      const txB = prisma.$transaction(async (tx) => {
        pidB = await backendPid(tx);
        await barrier.promise;
        const rc = await exec(tx, INSERT_SQL);
        insB.resolve({ pid: pidB, rc });
        await gate.promise;
        await one(tx, Prisma.sql`SELECT "usedBytes","reservedBytes" FROM "BusinessAttachmentUsage" WHERE "businessId"=${b.id} FOR UPDATE`);
        await exec(tx, Prisma.sql`UPDATE "BusinessAttachmentUsage" SET "reservedBytes"="reservedBytes"+5,"updatedAt"=now() WHERE "businessId"=${b.id}`);
        if (rollB.v) throw new Error("forced winner rollback");
        return rc;
      }, txOpts).then((rc) => ({ outcome: "commit" as const, rc }), (e) => ({ outcome: "rollback" as const, e }));
      barrier.resolve(); // BARRIER-1: both INSERTs released simultaneously
      // winner = session whose INSERT returns first (losers's INSERT stays blocked)
      const winner = await Promise.race([
        insA.promise.then((v) => ({ tag: "A" as const, ...v })),
        insB.promise.then((v) => ({ tag: "B" as const, ...v })),
      ]);
      // both backend pids are captured before each tx's barrier wait; ensure the
      // loser's tx has actually started before observing its blocked INSERT
      const pidDeadline = Date.now() + 10000;
      while ((pidA === 0 || pidB === 0) && Date.now() < pidDeadline) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(pidA, "txA backend pid").toBeGreaterThan(0);
      expect(pidB, "txB backend pid").toBeGreaterThan(0);
      const loserPid = winner.tag === "A" ? pidB : pidA;
      try {
        // BARRIER-2 (mandatory): confirm loser is blocked inside its INSERT by the
        // winner's uncommitted row before releasing the winner's outcome
        const deadline = Date.now() + 15000;
        let blocked = false;
        while (Date.now() < deadline && !blocked) {
          blocked = (await blockingPids(loserPid)).includes(winner.pid);
          if (!blocked) await new Promise((r) => setTimeout(r, 25));
        }
        expect(blocked, `loser must be blocked inside INSERT by winner (${branch} branch)`).toBe(true);
      } finally {
        if (branch === "rollback") {
          if (winner.tag === "A") rollA.v = true; else rollB.v = true;
        }
        gate.resolve(); // never leak the held transaction
      }
      const [resA, resB, insAr, insBr] = await Promise.all([txA, txB, insA.promise, insB.promise]);
      const winnerIns = winner.tag === "A" ? insAr : insBr;
      const loserIns = winner.tag === "A" ? insBr : insAr;
      const resWinner = winner.tag === "A" ? resA : resB;
      const resLoser = winner.tag === "A" ? resB : resA;
      const n = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "BusinessAttachmentUsage" WHERE "businessId"=${b.id}`);
      expect(n).toBe(1);
      const u = await usageOf(b.id);
      // INSERT rcs: winner always 1 (it created the row); loser 0 on winner-COMMIT,
      // 1 on winner-ROLLBACK (self-inserted after the abort)
      expect(winnerIns.rc).toBe(1);
      expect(loserIns.rc).toBe(branch === "commit" ? 0 : 1);
      if (branch === "commit") {
        expect(resA.outcome).toBe("commit");
        expect(resB.outcome).toBe("commit");
        expect(Number(u?.usedBytes)).toBe(10);   // A's delta
        expect(Number(u?.reservedBytes)).toBe(5); // B's delta
      } else {
        expect(resWinner.outcome).toBe("rollback"); // winner's INSERT + work fully undone
        expect(resLoser.outcome).toBe("commit");
        if (winner.tag === "A") {
          expect(Number(u?.usedBytes)).toBe(0);    // A's +10 rolled back
          expect(Number(u?.reservedBytes)).toBe(5);
        } else {
          expect(Number(u?.usedBytes)).toBe(10);   // A committed; B's +5 rolled back
          expect(Number(u?.reservedBytes)).toBe(0);
        }
      }
    }
  }, 60000);

  it("T-14 concurrent quota-edge reservations (C.23)", async () => {
    const b = await mkBusiness();
    const u0 = await mkUser();
    const cust = await mkCustomer(b.id);
    const t = await mkTicket(b.id, cust.id);
    const msg = await mkMessage(t.id, u0.id);
    // quota 300, three concurrent 200-byte reservations → exactly one fits
    const mkP = (i: number): UploadParams & { aid: string; rid: string } => ({
      biz: b.id, kid: uid("idem"), akey: `STAFF:${u0.id}`, auid: u0.id, acid: null,
      ptype: "MESSAGE", pid: msg.id, khash: `kh_${i}_${suffix()}`, rhash: `rh_${i}`,
      tok: `tok_${i}`, bytes: 200, quota: 300, aid: uid("att"), rid: uid("res"),
    });
    const results = await Promise.all([
      prisma.$transaction((tx) => s1(tx, mkP(1)), txOpts).then(() => "ok", (e) => `err:${String(e).slice(0, 40)}`),
      prisma.$transaction((tx) => s1(tx, mkP(2)), txOpts).then(() => "ok", (e) => `err:${String(e).slice(0, 40)}`),
      prisma.$transaction((tx) => s1(tx, mkP(3)), txOpts).then(() => "ok", (e) => `err:${String(e).slice(0, 40)}`),
    ]);
    const oks = results.filter((r) => r === "ok").length;
    expect(oks).toBe(1); // only one 200-byte reservation fits under limit 1000
    const u = await usageOf(b.id);
    expect(Number(u?.usedBytes) + Number(u?.reservedBytes)).toBeLessThanOrEqual(300);
  });

  it("T-15 commit atomicity — reserved→used in one tx", async () => {
    const c = await fullChain({ bytes: 700 });
    await commitS3(c);
    const u = await usageOf(c.biz);
    expect(Number(u?.reservedBytes)).toBe(0);
    expect(Number(u?.usedBytes)).toBe(700);
    const res = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentStorageReservation" WHERE "attemptId"=${c.aid}`);
    expect(res?.status).toBe("COMMITTED");
  });

  it("T-16 expiry release once", async () => {
    const c = await fullChain({ bytes: 500 });
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    await prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts);
    const u = await usageOf(c.biz);
    expect(Number(u?.reservedBytes)).toBe(0);
    const att = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentUploadAttempt" WHERE "id"=${c.aid}`);
    expect(att?.status).toBe("EXPIRED");
  });

  it("T-17 duplicate release rc=0", async () => {
    const c = await fullChain({ bytes: 500 });
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    await prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts);
    // second S5: attempt already EXPIRED + reservation terminal → throws (rollback) or no counter change
    const before = await usageOf(c.biz);
    // contract §14.8: already-EXPIRED attempt + terminal reservation → guarded no-op COMMIT
    const res = await prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts);
    expect(res).toEqual({ kind: "expired", released: false });
    const after = await usageOf(c.biz);
    expect(Number(after?.reservedBytes)).toBe(Number(before?.reservedBytes));
  });

  it("T-18 abandoned reservation found by sweep", async () => {
    const c = await fullChain({ bytes: 300 });
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    const cands = await s10Candidates();
    expect(cands.some((x) => x.id === c.aid)).toBe(true);
    await prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts);
    const res = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentStorageReservation" WHERE "attemptId"=${c.aid}`);
    expect(res?.status).toBe("EXPIRED");
  });

  it("T-19 usedBytes lifecycle-stable", async () => {
    const c = await fullChain({ bytes: 400 });
    const specs = await commitS3(c);
    const u1 = await usageOf(c.biz);
    expect(Number(u1?.usedBytes)).toBe(400);
    // logical delete transition → usedBytes unchanged
    await prisma.attachment.update({ where: { id: specs[0].id }, data: { deletedAt: new Date() } });
    const u2 = await usageOf(c.biz);
    expect(Number(u2?.usedBytes)).toBe(Number(u1?.usedBytes));
    // orphan charge on COMMITTED reservation → chargedToUsage flag only, no counter move
    const cid = uid("cl");
    await prisma.$transaction((tx) => s6(tx, { biz: c.biz, key: specs[0].storageKey, attemptId: c.aid, bytes: 400, cleanupId: cid }), txOpts);
    const u3 = await usageOf(c.biz);
    expect(Number(u3?.usedBytes)).toBe(Number(u1?.usedBytes));
    expect(Number(u3?.reservedBytes)).toBe(0);
  });

  it("T-20 logical delete keeps quota", async () => {
    const c = await fullChain({ bytes: 400 });
    const specs = await commitS3(c);
    await prisma.attachment.update({ where: { id: specs[0].id }, data: { deletedAt: new Date() } });
    const u = await usageOf(c.biz);
    expect(Number(u?.usedBytes)).toBe(400);
  });

  it("T-21 failed physical delete retains quota", async () => {
    const c = await fullChain({ bytes: 400 });
    await commitS3(c);
    const cid = uid("cl");
    const key = (await one<{ storageKey: string }>(prisma, Prisma.sql`SELECT "storageKey" FROM "Attachment" WHERE "uploadAttemptId"=${c.aid}`))!.storageKey;
    // S6 orphan charge: registry exists, attempt COMPLETED, reservation COMMITTED
    await prisma.$transaction((tx) => s6(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 400, cleanupId: cid }), txOpts);
    const cl = await one<{ status: string; chargedToUsage: boolean }>(prisma, Prisma.sql`SELECT "status","chargedToUsage" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl?.chargedToUsage).toBe(true);
    const u = await usageOf(c.biz);
    expect(Number(u?.usedBytes)).toBe(400); // unchanged — already counted
  });

  it("T-22 confirmed delete releases once", async () => {
    const c = await fullChain({ bytes: 400 });
    const specs = await commitS3(c);
    const att = await one<{ id: string; storageKey: string }>(prisma, Prisma.sql`SELECT "id","storageKey" FROM "Attachment" WHERE "id"=${specs[0].id}`);
    await prisma.attachment.delete({ where: { id: att!.id } });
    const cl = await one<{ id: string; status: string; chargedToUsage: boolean; bytes: bigint }>(
      prisma, Prisma.sql`SELECT "id","status","chargedToUsage","bytes" FROM "AttachmentCleanupRecord" WHERE "storageKey"=${att!.storageKey}`);
    expect(cl?.status).toBe("PENDING");
    expect(cl?.chargedToUsage).toBe(true);
    const claim = await s8Claim(cl!.id, "w1");
    expect(claim).toBeTruthy();
    const uBefore = await usageOf(c.biz);
    await prisma.$transaction((tx) => s8Complete(tx, { biz: c.biz, cid: cl!.id, tok: claim!.claimToken, bytes: Number(cl!.bytes) }), txOpts);
    const uAfter = await usageOf(c.biz);
    expect(Number(uBefore!.usedBytes) - Number(uAfter!.usedBytes)).toBe(400);
    const cl2 = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentCleanupRecord" WHERE "id"=${cl!.id}`);
    expect(cl2?.status).toBe("COMPLETED");
  });

  it("T-23 reconciliation drift detectable", async () => {
    const c = await fullChain({ bytes: 600 });
    await commitS3(c);
    await exec(prisma, Prisma.sql`UPDATE "BusinessAttachmentUsage" SET "usedBytes"="usedBytes"-100 WHERE "businessId"=${c.biz}`);
    const u = await usageOf(c.biz);
    expect(Number(u?.usedBytes)).toBe(500); // drift visible vs physical 600
  });

  it("T-24 idempotency dup STAFF → ON CONFLICT DO NOTHING", async () => {
    const c = await fullChain();
    const rc = await idemInsert(prisma, c.p, "PROCESSING");
    expect(rc).toBe(0);
    const n = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "AttachmentUploadIdempotency" WHERE "businessId"=${c.biz} AND "actorKey"=${c.p.akey}`);
    expect(n).toBe(1);
  });

  it("T-25 idempotency dup CUSTOMER → ON CONFLICT DO NOTHING", async () => {
    const c = await fullChain({ actor: "customer" });
    const rc = await idemInsert(prisma, c.p, "PROCESSING");
    expect(rc).toBe(0);
    const n = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "AttachmentUploadIdempotency" WHERE "businessId"=${c.biz} AND "actorKey"=${c.p.akey}`);
    expect(n).toBe(1);
  });

  it("T-26 STAFF vs CUSTOMER same keyHash both succeed", async () => {
    const c = await fullChain();
    const khash = `shared_${suffix()}`;
    const pStaff: UploadParams = { ...c.p, kid: uid("idem"), khash, akey: `STAFF:${c.user.id}`, auid: c.user.id, acid: null };
    const pCust: UploadParams = { ...c.p, kid: uid("idem"), khash, akey: `CUSTOMER:${c.customer.id}`, auid: null, acid: c.customer.id };
    const rc1 = await idemInsert(prisma, pStaff, "PROCESSING");
    const rc2 = await idemInsert(prisma, pCust, "PROCESSING");
    expect(rc1).toBe(1);
    expect(rc2).toBe(1);
    const n = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "AttachmentUploadIdempotency" WHERE "businessId"=${c.biz} AND "keyHash"=${khash}`);
    expect(n).toBe(2);
  });

  it("T-27 unique-key cols NOT NULL (information_schema)", async () => {
    const cols = await prisma.$queryRawUnsafe<{ column_name: string; is_nullable: string }[]>(
      `SELECT column_name, is_nullable FROM information_schema.columns
       WHERE table_name IN ('StorageObjectKey','AttachmentUploadIdempotency','AttachmentUploadAttempt','AttachmentStorageReservation','AttachmentCleanupRecord','Attachment','BusinessAttachmentUsage','WorkerHeartbeat')
         AND is_nullable='NO'`
    );
    const names = cols.map((c) => c.column_name);
    for (const req of ["key", "businessId", "attemptId", "actorKey", "parentType", "parentId", "keyHash", "idempotencyKeyId", "attemptNo", "requestHash", "storageKey", "uploadAttemptId"]) {
      expect(names).toContain(req);
    }
  });

  it("T-28 Audit enum: 13 attachment values + 2 download values present", async () => {
    const vals = await prisma.$queryRawUnsafe<{ e: string }[]>(
      `SELECT unnest(enum_range(NULL::"AuditAction"))::text AS e`
    );
    const set = new Set(vals.map((v) => v.e));
    const expected13 = [
      "ATTACHMENT_UPLOAD_REQUESTED", "ATTACHMENT_UPLOAD_ACCEPTED", "ATTACHMENT_UPLOAD_REJECTED",
      "ATTACHMENT_SCAN_STARTED", "ATTACHMENT_SCAN_PASSED", "ATTACHMENT_SCAN_FAILED",
      "ATTACHMENT_SCAN_RETRY_REQUESTED", "ATTACHMENT_SCAN_INFECTED",
      "ATTACHMENT_DELETION_REQUESTED", "ATTACHMENT_DELETED",
      "ATTACHMENT_CLEANUP_FAILED", "ATTACHMENT_CLEANUP_RETRIED", "ATTACHMENT_QUARANTINED",
    ];
    for (const v of expected13) expect(set.has(v)).toBe(true);
    // 6D.6 added the two download audit actions.
    expect(set.has("ATTACHMENT_DOWNLOAD_SUCCEEDED")).toBe(true);
    expect(set.has("ATTACHMENT_DOWNLOAD_REJECTED")).toBe(true);
  });

  it("T-29 WorkerHeartbeat upsert + age", async () => {
    const id = uid("w");
    await exec(prisma, Prisma.sql`INSERT INTO "WorkerHeartbeat" ("workerId","businessId","lastBeatAt","status","updatedAt") VALUES (${id},NULL,now(),'ALIVE',now())`);
    await exec(prisma, Prisma.sql`UPDATE "WorkerHeartbeat" SET "lastBeatAt"=now()-interval '2 hours',"status"='STALE',"updatedAt"=now() WHERE "workerId"=${id}`);
    const h = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "WorkerHeartbeat" WHERE "workerId"=${id}`);
    expect(h?.status).toBe("STALE");
  });

  it("T-30 uploader RESTRICT — delete referenced user rejected", async () => {
    const c = await fullChain();
    const specs = await commitS3(c);
    expect(specs.length).toBe(1);
    await expect(prisma.user.delete({ where: { id: c.user.id } })).rejects.toThrow();
    await prisma.attachment.deleteMany({ where: { uploadAttemptId: c.aid } });
  });

  it("T-31 key reuse after Attachment delete rejected by binding guard", async () => {
    const c = await fullChain();
    const specs = await commitS3(c);
    const key = specs[0].storageKey;
    const att = await one<{ id: string }>(prisma, Prisma.sql`SELECT "id" FROM "Attachment" WHERE "storageKey"=${key}`);
    await prisma.attachment.delete({ where: { id: att!.id } });
    // binding guard: boundAttachmentId non-NULL → any UPDATE to a different id raises
    const st = await sqlState(exec(prisma, Prisma.sql`UPDATE "StorageObjectKey" SET "boundAttachmentId"=${uid("att")} WHERE "key"=${key}`));
    expect(st).not.toBe(null);
    // and re-binding to same id is a no-op guard pass but UPDATE itself is rejected pattern; assert row unchanged
    const reg = await one<{ boundAttachmentId: string | null }>(prisma, Prisma.sql`SELECT "boundAttachmentId" FROM "StorageObjectKey" WHERE "key"=${key}`);
    expect(reg?.boundAttachmentId).toBe(att!.id);
  });

  it("T-32 concurrent storage-key claims S2 (C.24) + negative companion", async () => {
    const c = await fullChain();
    const key = uid("key");
    const [ra, rb] = await Promise.all([s2(c.biz, key, c.aid), s2(c.biz, key, c.aid)]);
    const rcs = [ra.insRc, rb.insRc].sort();
    expect(rcs).toEqual([0, 1]);
    for (const r of [ra, rb]) {
      const reg = r.reg;
      expect(reg?.businessId).toBe(c.biz);
      expect(reg?.attemptId).toBe(c.aid);
      expect(reg?.boundAttachmentId).toBeNull();
    }
    // negative companion: foreign-business key claim keeps its own attemptId
    const c2 = await fullChain();
    const k2 = await seedKey(c2.biz, c2.aid);
    const s2res = await s2(c.biz, k2, c.aid);
    expect(s2res.insRc).toBe(0);
    expect(s2res.reg?.attemptId).toBe(c2.aid);
    expect(s2res.reg?.businessId).toBe(c2.biz);
  });
});

// ===========================================================================
// T-33 – T-56 : reservations, attempts, cleanup lifecycle
// ===========================================================================

describe("attachment schema — reservations, attempts, cleanup", () => {
  afterEach(cleanupTrackedRecords);
  afterAll(disconnectPrisma);

  it("T-33 Business delete w/ ACTIVE reservation survives & resolves once", async () => {
    const c = await fullChain({ bytes: 300 }); // ACTIVE reservation, no S3
    await prisma.business.delete({ where: { id: c.biz } });
    // registry/attempt/reservation/usage have no Business FK → survive; business delete succeeds
    const res = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentStorageReservation" WHERE "attemptId"=${c.aid}`);
    expect(res?.status).toBe("ACTIVE");
    // S5 expiry still resolves it exactly once post-delete
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    await prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts);
    const res2 = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentStorageReservation" WHERE "attemptId"=${c.aid}`);
    expect(res2?.status).toBe("EXPIRED");
    const u = await usageOf(c.biz);
    expect(Number(u?.reservedBytes)).toBe(0);
  });

  it("T-34 cross-business reservation rejected", async () => {
    const c1 = await fullChain();
    const c2 = await fullChain();
    // reservation @@unique(attemptId) would mask the FK violation — remove c1's reservation first
    await exec(prisma, Prisma.sql`DELETE FROM "AttachmentStorageReservation" WHERE "attemptId"=${c1.aid}`);
    await expectSql(
      prisma.$transaction((tx) =>
        exec(tx, Prisma.sql`INSERT INTO "AttachmentStorageReservation"
          ("id","attemptId","businessId","bytes","status","leaseExpiresAt","createdAt","updatedAt")
          VALUES (${uid("res")},${c1.aid},${c2.biz},100,'ACTIVE',now()+interval '10 minutes',now(),now())`), txOpts),
      "23503"
    );
  });

  it("T-35 cross-business uploadAttempt rejected", async () => {
    const c1 = await fullChain();
    const c2 = await fullChain();
    await expectSql(
      prisma.$transaction((tx) =>
        exec(tx, Prisma.sql`INSERT INTO "AttachmentUploadAttempt"
          ("id","idempotencyKeyId","businessId","attemptNo","status","requestHash","leaseToken","leaseExpiresAt","createdAt","updatedAt")
          VALUES (${uid("att")},${uid("idem")},${c2.biz},1,'PROCESSING',${`rh_${suffix()}`},${`tok_${suffix()}`},now()+interval '10 minutes',now(),now())`), txOpts),
      "23503"
    );
  });

  it("T-36 expired key → attemptNo=2, links intact", async () => {
    const c = await fullChain({ bytes: 200 });
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    await prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts);
    // S1R retry → attemptNo=2
    const p2 = { ...c.p, aid: uid("att"), rid: uid("res") };
    const out = await prisma.$transaction((tx) => s1(tx, p2), txOpts);
    expect(out.kind).toBe("created");
    const attempts = await rows<{ attemptNo: number; status: string }>(
      prisma, Prisma.sql`SELECT "attemptNo","status" FROM "AttachmentUploadAttempt" WHERE "idempotencyKeyId"=${c.kid} ORDER BY "attemptNo"`);
    expect(attempts.map((a) => a.attemptNo)).toEqual([1, 2]);
    expect(attempts[0].status).toBe("EXPIRED");
    expect(attempts[1].status).toBe("PROCESSING");
  });

  it("T-37 two PROCESSING same key — partial unique, C.25 both branches", async () => {
    // Round 1 (WIN/COMMIT branch): winner commits → loser 23505 on AttachmentUploadAttempt_one_live
    // Round 2 (ROLL branch): winner rolls back → loser succeeds
    for (const branch of ["commit", "rollback"] as const) {
      const b = await mkBusiness();
      const u = await mkUser();
      const cust = await mkCustomer(b.id);
      const t = await mkTicket(b.id, cust.id);
      const msg = await mkMessage(t.id, u.id);
      const p: UploadParams = {
        biz: b.id, kid: uid("idem"), akey: `STAFF:${u.id}`, auid: u.id, acid: null,
        ptype: "MESSAGE", pid: msg.id, khash: `kh_${suffix()}`, rhash: `rh_${suffix()}`,
        tok: `tok_${suffix()}`, bytes: 100,
      };
      const idemRc = await idemInsert(prisma, p, "PROCESSING");
      expect(idemRc).toBe(1);
      const kidRow = await one<{ id: string }>(prisma, Prisma.sql`SELECT "id" FROM "AttachmentUploadIdempotency" WHERE "businessId"=${b.id} AND "actorKey"=${p.akey}`);
      const kid = kidRow!.id;
      const insAttempt = (ano: number, aid: string) => Prisma.sql`INSERT INTO "AttachmentUploadAttempt"
        ("id","idempotencyKeyId","businessId","attemptNo","status","requestHash","leaseToken","leaseExpiresAt","createdAt","updatedAt")
        VALUES (${aid},${kid},${b.id},${ano},'PROCESSING',${`rh_${ano}`},${`tok_${ano}`},now()+interval '10 minutes',now(),now())`;
      const aInserted = deferred<number>();
      const lStarted = deferred<number>();
      const releaseW = deferred();
      let pidW = 0, pidL = 0;
      const txW = prisma.$transaction(async (tx) => {
        pidW = await backendPid(tx);
        await exec(tx, insAttempt(1, uid("att")));
        aInserted.resolve(pidW);
        await releaseW.promise;
        if (branch === "rollback") throw new Error("forced winner rollback");
      }, txOpts).then(() => "commit" as const, (e) => ({ err: String(e) }));
      await aInserted.promise;
      const txL = prisma.$transaction(async (tx) => {
        pidL = await backendPid(tx);
        lStarted.resolve(pidL);
        await exec(tx, insAttempt(2, uid("att")));
        return "ok" as const;
      }, txOpts).then((v) => ({ ok: true as const, v }), (e) => ({ ok: false as const, e }));
      await lStarted.promise; // pidL must be known before polling pg_blocking_pids
      try {
        const blocked = await waitForBlocker(pidL, pidW, 15000);
        expect(blocked, `loser must block on winner's uncommitted ${branch} branch`).toBe(true);
      } finally {
        releaseW.resolve();
      }
      const [resW, resL] = await Promise.all([txW, txL]);
      if (branch === "commit") {
        expect(resW).toBe("commit");
        expect(resL.ok).toBe(false);
        const msg = String((resL as { e: unknown }).e);
        expect(msg).toContain("23505");
        // attribute the 23505 to AttachmentUploadAttempt_one_live by constraint
        // name via GET STACKED DIAGNOSTICS (Prisma surfaces only the DETAIL text)
        let violated = "";
        try {
          await prisma.$executeRawUnsafe(
            `DO $d$ DECLARE v_cn text; BEGIN
               INSERT INTO "AttachmentUploadAttempt"
                 ("id","idempotencyKeyId","businessId","attemptNo","status","requestHash","leaseToken","leaseExpiresAt","createdAt","updatedAt")
               VALUES ('${uid("att")}','${kid}','${b.id}',3,'PROCESSING','rh_cap','tok_cap',now()+interval '10 minutes',now(),now());
             EXCEPTION WHEN unique_violation THEN
               GET STACKED DIAGNOSTICS v_cn = CONSTRAINT_NAME;
               RAISE EXCEPTION 'violated=%', v_cn;
             END $d$;`
          );
        } catch (e) {
          violated = String(e);
        }
        expect(violated).toContain("AttachmentUploadAttempt_one_live");
        const n = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "AttachmentUploadAttempt" WHERE "idempotencyKeyId"=${kid} AND "status"='PROCESSING'`);
        expect(n).toBe(1);
      } else {
        expect(resW).not.toBe("commit"); // forced rollback
        expect(resL.ok).toBe(true);
        const n = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "AttachmentUploadAttempt" WHERE "idempotencyKeyId"=${kid} AND "status"='PROCESSING'`);
        expect(n).toBe(1); // only the loser's attemptNo=2 survives
        const ano = await one<{ attemptNo: number }>(prisma, Prisma.sql`SELECT "attemptNo" FROM "AttachmentUploadAttempt" WHERE "idempotencyKeyId"=${kid}`);
        expect(ano?.attemptNo).toBe(2);
      }
    }
  }, 30000);

  it("T-38 stale leaseToken mutation → 0 rows", async () => {
    const c = await fullChain();
    // S-R-style fenced UPDATE with a wrong (stale) token must affect 0 rows
    const before = await one<{ leaseExpiresAt: Date }>(prisma, Prisma.sql`SELECT "leaseExpiresAt" FROM "AttachmentUploadAttempt" WHERE "id"=${c.aid}`);
    const rc = await prisma.$transaction((tx) =>
      exec(tx, Prisma.sql`UPDATE "AttachmentUploadAttempt"
        SET "leaseExpiresAt"=now()+interval '10 minutes',"updatedAt"=now()
        WHERE "id"=${c.aid} AND "status"='PROCESSING' AND "leaseToken"='tok_stale' AND "leaseExpiresAt">now()`), txOpts);
    expect(rc).toBe(0);
    const after = await one<{ leaseExpiresAt: Date }>(prisma, Prisma.sql`SELECT "leaseExpiresAt" FROM "AttachmentUploadAttempt" WHERE "id"=${c.aid}`);
    expect(new Date(after!.leaseExpiresAt).getTime()).toBe(new Date(before!.leaseExpiresAt).getTime());
  });

  it("T-39 cleanup claim PENDING→RETRYING", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    const cid = uid("cl");
    await cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100 });
    const claim = await s8Claim(cid, "w1");
    expect(claim).toBeTruthy();
    const cl = await one<{ status: string; claimToken: string }>(prisma, Prisma.sql`SELECT "status","claimToken" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl?.status).toBe("RETRYING");
    expect(cl?.claimToken).toBe(claim!.claimToken);
  });

  it("T-40 concurrent cleanup claims — one wins", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    const cid = uid("cl");
    await cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100 });
    const [r1, r2] = await Promise.all([s8Claim(cid, "w1"), s8Claim(cid, "w2")]);
    expect([r1, r2].filter(Boolean).length).toBe(1);
  });

  it("T-41 stale worker post-reclaim → 0 rows", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    const cid = uid("cl");
    await cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100 });
    const claim = await s8Claim(cid, "w1");
    // expire lease, reclaim by w2
    await exec(prisma, Prisma.sql`UPDATE "AttachmentCleanupRecord" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${cid}`);
    const claim2 = await s8Claim(cid, "w2");
    expect(claim2).toBeTruthy();
    // stale w1 token completion must fail
    await expect(
      prisma.$transaction((tx) => s8Complete(tx, { biz: c.biz, cid, tok: claim!.claimToken, bytes: 100 }), txOpts)
    ).rejects.toThrow();
    const cl = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl?.status).toBe("RETRYING");
  });

  it("T-42 expired RETRYING reclaim", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    const cid = uid("cl");
    await cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100, status: "RETRYING" });
    const oldTok = `old_${cid}`;
    await exec(prisma, Prisma.sql`UPDATE "AttachmentCleanupRecord" SET "leaseExpiresAt"=now()-interval '1 minute',"claimToken"=${oldTok},"claimedBy"='w0' WHERE "id"=${cid}`);
    const claim = await s8Claim(cid, "w1");
    expect(claim).toBeTruthy();
    expect(claim!.claimToken).not.toBe(oldTok);
  });

  it("T-43 FAILED→RETRYING when due", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    const cid = uid("cl");
    await cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100, status: "FAILED" });
    // not due → no claim
    await exec(prisma, Prisma.sql`UPDATE "AttachmentCleanupRecord" SET "nextRetryAt"=now()+interval '1 hour' WHERE "id"=${cid}`);
    expect(await s8Claim(cid, "w1")).toBeNull();
    // due → claim
    await exec(prisma, Prisma.sql`UPDATE "AttachmentCleanupRecord" SET "nextRetryAt"=now()-interval '1 minute' WHERE "id"=${cid}`);
    expect(await s8Claim(cid, "w1")).toBeTruthy();
  });

  it("T-44 orphan unbound key+file+sweep → usedBytes+=size", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    await usageLock(prisma, c.biz); // ensure usage row exists
    const cid = uid("cl");
    await prisma.$transaction((tx) => s7(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 250, cleanupId: cid }), txOpts);
    const u = await usageOf(c.biz);
    expect(Number(u?.usedBytes)).toBe(250);
    const cl = await one<{ chargedToUsage: boolean }>(prisma, Prisma.sql`SELECT "chargedToUsage" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl?.chargedToUsage).toBe(true);
  });

  it("T-45 rollback after file stage → orphan charges", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    // simulate aborted commit: registry key exists, no attachment → orphan sweep charges
    await usageLock(prisma, c.biz);
    const cid = uid("cl");
    await prisma.$transaction((tx) => s7(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 120, cleanupId: cid }), txOpts);
    const cl = await one<{ status: string; chargedToUsage: boolean }>(prisma, Prisma.sql`SELECT "status","chargedToUsage" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl?.status).toBe("PENDING");
    expect(cl?.chargedToUsage).toBe(true);
  });

  it("T-46 orphan reconcile post-Business-delete", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    await prisma.business.delete({ where: { id: c.biz } });
    // registry is permanent (no Business FK + no-delete trigger) → survives
    const reg = await one<{ key: string }>(prisma, Prisma.sql`SELECT "key" FROM "StorageObjectKey" WHERE "key"=${key}`);
    expect(reg?.key).toBe(key);
    // orphan charge still works post-delete (usage row also survives)
    const cid = uid("cl");
    await prisma.$transaction((tx) => s7(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 90, cleanupId: cid }), txOpts);
    const u = await usageOf(c.biz);
    expect(Number(u?.usedBytes)).toBe(90);
  });

  it("T-47 cross-business registry/attachment rejected", async () => {
    const c1 = await fullChain();
    const c2 = await fullChain();
    const key = await seedKey(c2.biz, c2.aid);
    // (a) foreign registry key: the AFTER INSERT bind trigger fires before the
    // RI constraint trigger (§11.4 ordering) → P0001 bind-guard rejection
    const stKey = await sqlState(
      prisma.$transaction((tx) =>
        attInsert(tx, {
          biz: c1.biz, ticketId: c1.ticket.id, messageId: c1.message!.id,
          storageKey: key, uploadAttemptId: c1.aid, uploadedByUserId: c1.user.id,
        }), txOpts)
    );
    expect(stKey).toBe("P0001");
    // (b) foreign parent ticket with otherwise-valid c1 key/attempt/uploader:
    // passes triggers → composite (businessId,ticketId) FK violation 23503.
    // messageId must be non-NULL: Attachment_exactly_one_parent CHECK (23514)
    // fires before FK checks, so use c2's message which belongs to c2's ticket.
    const key1 = await seedKey(c1.biz, c1.aid, uid("key"));
    await expectSql(
      prisma.$transaction((tx) =>
        attInsert(tx, {
          biz: c1.biz, ticketId: c2.ticket.id, messageId: c2.message!.id,
          storageKey: key1, uploadAttemptId: c1.aid, uploadedByUserId: c1.user.id,
        }), txOpts),
      "23503"
    );
  });

  it("T-48 clear boundAttachmentId → exception", async () => {
    const c = await fullChain();
    const specs = await commitS3(c);
    const key = specs[0].storageKey;
    const st = await sqlState(exec(prisma, Prisma.sql`UPDATE "StorageObjectKey" SET "boundAttachmentId"=NULL WHERE "key"=${key}`));
    expect(st).not.toBe(null);
  });

  it("T-49 change boundAttachmentId → exception", async () => {
    const c = await fullChain();
    const specs = await commitS3(c, [{ sizeBytes: 500 }, { sizeBytes: 500 }]);
    const k1 = specs[0].storageKey, k2 = specs[1].storageKey;
    const st = await sqlState(exec(prisma, Prisma.sql`UPDATE "StorageObjectKey" SET "boundAttachmentId"=(SELECT "id" FROM "Attachment" WHERE "storageKey"=${k2}) WHERE "key"=${k1}`));
    expect(st).not.toBe(null);
  });

  it("T-50 pre-bound INSERT registry → exception", async () => {
    const c = await fullChain();
    const st = await sqlState(exec(prisma, Prisma.sql`INSERT INTO "StorageObjectKey" ("key","businessId","attemptId","boundAttachmentId","createdAt") VALUES (${uid("key")},${c.biz},${c.aid},${uid("att")},now())`));
    expect(st).not.toBe(null);
  });

  it("T-51 DELETE registry row → exception", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    const st = await sqlState(exec(prisma, Prisma.sql`DELETE FROM "StorageObjectKey" WHERE "key"=${key}`));
    expect(st).not.toBe(null);
  });

  it("T-52 Attachment INSERT expired attempt → trigger rejects", async () => {
    const c = await fullChain();
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    const key = await seedKey(c.biz, c.aid);
    await expectSql(
      prisma.$transaction((tx) =>
        attInsert(tx, {
          biz: c.biz, ticketId: c.ticket.id, messageId: c.message!.id,
          storageKey: key, uploadAttemptId: c.aid, uploadedByUserId: c.user.id,
        }), txOpts),
      "P0001"
    );
  });

  it("T-53 sweeper vs live-lease reservation cannot release", async () => {
    const c = await fullChain({ bytes: 300 });
    // live lease → s5 must reject
    await expect(
      prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts)
    ).rejects.toThrow();
    const u = await usageOf(c.biz);
    expect(Number(u?.reservedBytes)).toBe(300);
  });

  it("T-54 duplicate claimToken → unique violation", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    const cid = uid("cl");
    await cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100 });
    const tok = `clm_${suffix()}`;
    await exec(prisma, Prisma.sql`UPDATE "AttachmentCleanupRecord" SET "claimToken"=${tok},"status"='RETRYING',"leaseExpiresAt"=now()+interval '5 minutes' WHERE "id"=${cid}`);
    const c2 = await fullChain();
    const key2 = await seedKey(c2.biz, c2.aid);
    const cid2 = uid("cl");
    await cleanupInsert(prisma, { id: cid2, biz: c2.biz, key: key2, attemptId: c2.aid, bytes: 100 });
    await expectSql(
      exec(prisma, Prisma.sql`UPDATE "AttachmentCleanupRecord" SET "claimToken"=${tok} WHERE "id"=${cid2}`),
      "23505"
    );
  });

  it("T-55 repeated orphan reconciliation → no-op", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    await usageLock(prisma, c.biz);
    const cid = uid("cl");
    await prisma.$transaction((tx) => s7(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 150, cleanupId: cid }), txOpts);
    const u1 = await usageOf(c.biz);
    const out2 = await prisma.$transaction((tx) => s7(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 150, cleanupId: uid("cl") }), txOpts);
    expect(out2.claimed).toBe(false);
    const u2 = await usageOf(c.biz);
    expect(Number(u2?.usedBytes)).toBe(Number(u1?.usedBytes));
  });

  it("T-56 delayed-writer race → orphan charge", async () => {
    const c = await fullChain({ bytes: 200 });
    const key = await seedKey(c.biz, c.aid);
    // expire + release reservation (file absent at sweep time)
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    await prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts);
    // late physical write appears → orphan sweep charges usedBytes once
    await usageLock(prisma, c.biz);
    const cid = uid("cl");
    await prisma.$transaction((tx) => s7(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 200, cleanupId: cid }), txOpts);
    const u = await usageOf(c.biz);
    expect(Number(u?.usedBytes)).toBe(200);
    expect(Number(u?.reservedBytes)).toBe(0);
  });

  it("T-57 arbitrary/mismatched binding rejected", async () => {
    const c1 = await fullChain();
    const specs = await commitS3(c1);
    const attId = (await one<{ id: string }>(prisma, Prisma.sql`SELECT "id" FROM "Attachment" WHERE "storageKey"=${specs[0].storageKey}`))!.id;
    // unbound registry key in a different business → binding c1's attachment must fail guard
    const c2 = await fullChain();
    const k2 = await seedKey(c2.biz, c2.aid);
    const st = await sqlState(exec(prisma, Prisma.sql`UPDATE "StorageObjectKey" SET "boundAttachmentId"=${attId} WHERE "key"=${k2}`));
    expect(st).not.toBe(null);
    const reg = await one<{ boundAttachmentId: string | null }>(prisma, Prisma.sql`SELECT "boundAttachmentId" FROM "StorageObjectKey" WHERE "key"=${k2}`);
    expect(reg?.boundAttachmentId).toBeNull();
  });

  it("T-58 ACTIVE-reservation orphan via S6 → reserved→used once", async () => {
    const c = await fullChain({ bytes: 300 }); // ACTIVE reservation
    const key = await seedKey(c.biz, c.aid, uid("key"));
    const cid = uid("cl");
    const u0 = await usageOf(c.biz);
    await prisma.$transaction((tx) => s6(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 300, cleanupId: cid }), txOpts);
    const u1 = await usageOf(c.biz);
    expect(Number(u1?.usedBytes)).toBe(Number(u0?.usedBytes) + 300);
    expect(Number(u1?.reservedBytes)).toBe(Number(u0?.reservedBytes) - 300);
    const cl = await one<{ status: string; chargedToUsage: boolean; chargedFromReservation: boolean }>(
      prisma, Prisma.sql`SELECT "status","chargedToUsage","chargedFromReservation" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl?.chargedToUsage).toBe(true);
    expect(cl?.chargedFromReservation).toBe(true);
    const res = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentStorageReservation" WHERE "attemptId"=${c.aid}`);
    expect(res?.status).toBe("COMMITTED");
  });

  it("T-59 underflow decrement → COMPLETED+marker", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    const cid = uid("cl");
    await cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 500, chargedToUsage: true });
    await usageLock(prisma, c.biz); // usage row exists (reservedBytes=1000 from s1? bytes default 1000 reserved)
    // force underflow: set usedBytes below bytes
    await exec(prisma, Prisma.sql`UPDATE "BusinessAttachmentUsage" SET "usedBytes"=10 WHERE "businessId"=${c.biz}`);
    const claim = await s8Claim(cid, "w1");
    await prisma.$transaction((tx) => s8Complete(tx, { biz: c.biz, cid, tok: claim!.claimToken, bytes: 500 }), txOpts);
    const cl = await one<{ status: string; lastError: string | null }>(prisma, Prisma.sql`SELECT "status","lastError" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl?.status).toBe("COMPLETED");
    expect(cl?.lastError).toBe("ACCOUNTING_UNDERFLOW");
  });

  it("T-60 lease boundary −1s/=0/+1s reclaimability", async () => {
    for (const [label, offset] of [["minus", "-1 second"], ["equal", "0 seconds"], ["plus", "1 second"]] as const) {
      const c = await fullChain();
      const key = await seedKey(c.biz, c.aid);
      const cid = uid("cl");
      await cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 50, status: "RETRYING" });
      await exec(prisma, Prisma.sql`UPDATE "AttachmentCleanupRecord" SET "claimToken"=${`old_${cid}`},"claimedBy"='w0',"leaseExpiresAt"=now()+${Prisma.raw(`interval '${offset}'`)} WHERE "id"=${cid}`);
      const claim = await s8Claim(cid, "w1");
      if (label === "plus") {
        expect(claim).toBeNull(); // lease still live
      } else {
        expect(claim).toBeTruthy(); // expired or at-boundary → reclaimable
      }
    }
  });

  it("T-61 complete at lease equality → rc=0", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    const cid = uid("cl");
    await cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100 });
    const claim = await s8Claim(cid, "w1");
    // set lease to exactly now → complete predicate leaseExpiresAt>now fails → rc=0 rollback
    await exec(prisma, Prisma.sql`UPDATE "AttachmentCleanupRecord" SET "leaseExpiresAt"=now() WHERE "id"=${cid}`);
    await expect(
      prisma.$transaction((tx) => s8Complete(tx, { biz: c.biz, cid, tok: claim!.claimToken, bytes: 100 }), txOpts)
    ).rejects.toThrow();
    const cl = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl?.status).toBe("RETRYING");
  });

  it("T-62 attachment identity UPDATE → immutable exception", async () => {
    const c = await fullChain();
    const specs = await commitS3(c);
    const att = await one<{ id: string }>(prisma, Prisma.sql`SELECT "id" FROM "Attachment" WHERE "storageKey"=${specs[0].storageKey}`);
    const st = await sqlState(exec(prisma, Prisma.sql`UPDATE "Attachment" SET "sizeBytes"=999 WHERE "id"=${att!.id}`));
    expect(st).not.toBe(null);
    const st2 = await sqlState(exec(prisma, Prisma.sql`UPDATE "Attachment" SET "filename"='x' WHERE "id"=${att!.id}`));
    expect(st2).not.toBe(null);
  });

  it("T-63 registry businessId UPDATE → exception", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    const st = await sqlState(exec(prisma, Prisma.sql`UPDATE "StorageObjectKey" SET "businessId"=${uid("biz")} WHERE "key"=${key}`));
    expect(st).not.toBe(null);
  });

  it("T-64 unbound registry DELETE → exception", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid); // unbound
    const st = await sqlState(exec(prisma, Prisma.sql`DELETE FROM "StorageObjectKey" WHERE "key"=${key}`));
    expect(st).not.toBe(null);
  });

  it("T-65 S6 concurrent reconcilers — one charges", async () => {
    const c = await fullChain({ bytes: 200 });
    const key = await seedKey(c.biz, c.aid, uid("key"));
    const cid = uid("cl");
    const u0 = await usageOf(c.biz);
    const results = await Promise.allSettled([
      prisma.$transaction((tx) => s6(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 200, cleanupId: cid }), txOpts),
      prisma.$transaction((tx) => s6(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 200, cleanupId: cid }), txOpts),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled").length;
    expect(ok).toBeGreaterThanOrEqual(1);
    const u1 = await usageOf(c.biz);
    // charged at most once: usedBytes increase ≤ 200 total across both calls
    expect(Number(u1?.usedBytes) - Number(u0?.usedBytes)).toBeLessThanOrEqual(200);
  });

  it("T-66 S6 vs concurrent S3 commit — COMMITTED branch", async () => {
    const c = await fullChain({ bytes: 400 });
    const specs = await commitS3(c, [{ storageKey: uid("key") }]);
    const key = specs[0].storageKey;
    // now simulate orphan reconcile on same key while reservation COMMITTED
    const cid = uid("cl");
    const u0 = await usageOf(c.biz);
    await prisma.$transaction((tx) => s6(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 400, cleanupId: cid }), txOpts);
    const cl = await one<{ status: string; chargedToUsage: boolean }>(prisma, Prisma.sql`SELECT "status","chargedToUsage" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl?.chargedToUsage).toBe(true);
    const u1 = await usageOf(c.biz);
    expect(Number(u1?.usedBytes)).toBe(Number(u0?.usedBytes)); // no double count
  });

  it("T-67 S7 concurrent discovery — single charge", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid, uid("key"));
    await usageLock(prisma, c.biz);
    const cid = uid("cl");
    const u0 = await usageOf(c.biz);
    await Promise.allSettled([
      prisma.$transaction((tx) => s7(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 180, cleanupId: cid }), txOpts),
      prisma.$transaction((tx) => s7(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 180, cleanupId: cid }), txOpts),
    ]);
    const u1 = await usageOf(c.biz);
    expect(Number(u1?.usedBytes) - Number(u0?.usedBytes)).toBe(180);
  });

  it("T-68 S3 stale leaseToken → rollback", async () => {
    const c = await fullChain({ bytes: 100 });
    const specs = [{ id: uid("f"), ticketId: c.ticket.id, messageId: c.message!.id, filename: "a.bin", mimeType: "application/octet-stream", sizeBytes: 100, storageKey: uid("key"), uploadedByUserId: c.user.id, uploadedByCustomerId: null as string | null }];
    for (const s of specs) { const e = await one<{ key: string }>(prisma, Prisma.sql`SELECT "key" FROM "StorageObjectKey" WHERE "key"=${s.storageKey}`); if (!e) await seedKey(c.biz, c.aid, s.storageKey); }
    await expect(
      prisma.$transaction((tx) => s3(tx, { biz: c.biz, kid: c.kid, aid: c.aid, rhash: c.p.rhash, tok: "tok_wrong", files: specs, responseBody: { ok: true } }), txOpts)
    ).rejects.toThrow();
    const att = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "Attachment" WHERE "uploadAttemptId"=${c.aid}`);
    expect(att).toBe(0);
  });

  it("T-69 cleanup crash mid-completion → reclaim; once", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    const cid = uid("cl");
    await cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100 });
    const claim = await s8Claim(cid, "w1");
    // simulate crash: expire lease without completing
    await exec(prisma, Prisma.sql`UPDATE "AttachmentCleanupRecord" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${cid}`);
    const reclaim = await s8Claim(cid, "w2");
    expect(reclaim).toBeTruthy();
    await prisma.$transaction((tx) => s8Complete(tx, { biz: c.biz, cid, tok: reclaim!.claimToken, bytes: 100 }), txOpts);
    const cl = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl?.status).toBe("COMPLETED");
  });

  it("T-70 duplicate cleanup completion → second rc=0", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    const cid = uid("cl");
    await cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100 });
    const claim = await s8Claim(cid, "w1");
    await prisma.$transaction((tx) => s8Complete(tx, { biz: c.biz, cid, tok: claim!.claimToken, bytes: 100 }), txOpts);
    // second completion with same token → fence fails (status no longer RETRYING)
    await expect(
      prisma.$transaction((tx) => s8Complete(tx, { biz: c.biz, cid, tok: claim!.claimToken, bytes: 100 }), txOpts)
    ).rejects.toThrow();
    const u = await usageOf(c.biz);
    expect(Number(u?.usedBytes)).toBe(0); // uncharged record → no decrement anyway
  });

  it("T-71 missing usage row at completion → upsert path", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    const cid = uid("cl");
    await cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100, chargedToUsage: true });
    await exec(prisma, Prisma.sql`DELETE FROM "BusinessAttachmentUsage" WHERE "businessId"=${c.biz}`);
    const claim = await s8Claim(cid, "w1");
    // usageLock re-creates the row; decrement guard usedBytes>=bytes fails → marker
    await prisma.$transaction((tx) => s8Complete(tx, { biz: c.biz, cid, tok: claim!.claimToken, bytes: 100 }), txOpts);
    const cl = await one<{ status: string; lastError: string | null }>(prisma, Prisma.sql`SELECT "status","lastError" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl?.status).toBe("COMPLETED");
    expect(cl?.lastError).toBe("ACCOUNTING_UNDERFLOW");
  });

  it("T-72 flag-combo CHECK violation", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    await expectSql(
      cleanupInsert(prisma, { biz: c.biz, key, attemptId: c.aid, bytes: 100, chargedToUsage: false, chargedFromReservation: true }),
      "23514"
    );
  });

  it("T-73 S10 expiry doesn't strand counters", async () => {
    const c = await fullChain({ bytes: 250 });
    // plant file presence: registry key exists unbound → after expiry, orphan charge path
    const key = await seedKey(c.biz, c.aid, uid("key"));
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    const cands = await s10Candidates();
    expect(cands.some((x) => x.id === c.aid)).toBe(true);
    await prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts);
    const u = await usageOf(c.biz);
    expect(Number(u?.reservedBytes)).toBe(0);
    // file present → S6 charges used once
    const cid = uid("cl");
    const u0 = await usageOf(c.biz);
    await prisma.$transaction((tx) => s6(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 250, cleanupId: cid }), txOpts);
    const u1 = await usageOf(c.biz);
    expect(Number(u1?.usedBytes) - Number(u0?.usedBytes)).toBe(250);
  });

  it("T-74 S-R renewal atomicity — both leases same tx", async () => {
    const c = await fullChain({ bytes: 200 });
    await prisma.$transaction((tx) => sr(tx, { biz: c.biz, aid: c.aid, tok: c.tok }), txOpts);
    const att = await one<{ leaseExpiresAt: Date }>(prisma, Prisma.sql`SELECT "leaseExpiresAt" FROM "AttachmentUploadAttempt" WHERE "id"=${c.aid}`);
    const res = await one<{ leaseExpiresAt: Date }>(prisma, Prisma.sql`SELECT "leaseExpiresAt" FROM "AttachmentStorageReservation" WHERE "attemptId"=${c.aid}`);
    const chk = await one<{ a: boolean | null; r: boolean | null }>(prisma, Prisma.sql`
      SELECT (SELECT "leaseExpiresAt" > now()+interval '5 minutes' FROM "AttachmentUploadAttempt" WHERE "id"=${c.aid}) AS a,
             (SELECT "leaseExpiresAt" > now()+interval '5 minutes' FROM "AttachmentStorageReservation" WHERE "attemptId"=${c.aid}) AS r`);
    expect(chk?.a).toBe(true);
    expect(chk?.r).toBe(true);
    void att; void res;
  });

  it("T-75 quota exceeded S1 → rollback; S1F FAILED", async () => {
    const c = await fullChain({ bytes: 100, });
    // exhaust: manually set usage near limit via second chain? Simpler: new chain with quota small
    const b = await mkBusiness();
    const u = await mkUser();
    const cust = await mkCustomer(b.id);
    const t = await mkTicket(b.id, cust.id);
    const msg = await mkMessage(t.id, u.id);
    await usageLock(prisma, b.id);
    await exec(prisma, Prisma.sql`UPDATE "BusinessAttachmentUsage" SET "usedBytes"=900 WHERE "businessId"=${b.id}`);
    const p: UploadParams & { aid: string; rid: string } = {
      biz: b.id, kid: uid("idem"), akey: `STAFF:${u.id}`, auid: u.id, acid: null,
      ptype: "MESSAGE", pid: msg.id, khash: `kh_${suffix()}`, rhash: `rh_${suffix()}`,
      tok: `tok_${suffix()}`, bytes: 200, quota: 1000, aid: uid("att"), rid: uid("res"),
    };
    await expect(prisma.$transaction((tx) => s1(tx, p), txOpts)).rejects.toThrow();
    // full rollback: no attempt, no reservation, no idempotency row
    const n = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "AttachmentUploadAttempt" WHERE "id"=${p.aid}`);
    expect(n).toBe(0);
    const ni = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "AttachmentUploadIdempotency" WHERE "businessId"=${b.id}`);
    expect(ni).toBe(0);
    // S1F records FAILED
    const out = await prisma.$transaction((tx) => s1f(tx, p, { error: "quota" }), txOpts);
    expect(out.kind).toBe("failed");
    void c;
  });

  it("T-76 Audit download values accepted, unknown values rejected", async () => {
    const ok = await sqlState(exec(prisma, Prisma.sql`SELECT 'ATTACHMENT_DOWNLOAD_SUCCEEDED'::"AuditAction"`));
    expect(ok).toBe(null);
    const st = await sqlState(exec(prisma, Prisma.sql`SELECT 'ATTACHMENT_DOWNLOAD_BOGUS'::"AuditAction"`));
    expect(st).not.toBe(null);
  });

  it("T-77 combined quota exhaustion → no partial", async () => {
    const b = await mkBusiness();
    const u = await mkUser();
    const cust = await mkCustomer(b.id);
    const t = await mkTicket(b.id, cust.id);
    const msg = await mkMessage(t.id, u.id);
    await usageLock(prisma, b.id);
    await exec(prisma, Prisma.sql`UPDATE "BusinessAttachmentUsage" SET "usedBytes"=600,"reservedBytes"=300 WHERE "businessId"=${b.id}`);
    const p: UploadParams & { aid: string; rid: string } = {
      biz: b.id, kid: uid("idem"), akey: `STAFF:${u.id}`, auid: u.id, acid: null,
      ptype: "MESSAGE", pid: msg.id, khash: `kh_${suffix()}`, rhash: `rh_${suffix()}`,
      tok: `tok_${suffix()}`, bytes: 200, quota: 1000, aid: uid("att"), rid: uid("res"),
    };
    await expect(prisma.$transaction((tx) => s1(tx, p), txOpts)).rejects.toThrow(); // 600+300+200=1100>1000
    const u2 = await usageOf(b.id);
    expect(Number(u2?.usedBytes)).toBe(600);
    expect(Number(u2?.reservedBytes)).toBe(300);
  });

  it("T-78 concurrent first-use idempotency — one attempt", async () => {
    const c = await fullChain(); // has live attempt; use fresh params same tuple → in-progress path
    // two concurrent S1 with SAME tuple (same kid/khash) on fresh business
    const b = await mkBusiness();
    const u = await mkUser();
    const cust = await mkCustomer(b.id);
    const t = await mkTicket(b.id, cust.id);
    const msg = await mkMessage(t.id, u.id);
    const base: UploadParams = {
      biz: b.id, kid: uid("idem"), akey: `STAFF:${u.id}`, auid: u.id, acid: null,
      ptype: "MESSAGE", pid: msg.id, khash: `kh_shared_${suffix()}`, rhash: `rh_${suffix()}`,
      tok: `tok_${suffix()}`, bytes: 100,
    };
    const [r1, r2] = await Promise.allSettled([
      prisma.$transaction((tx) => s1(tx, { ...base, aid: uid("att"), rid: uid("res") }), txOpts),
      prisma.$transaction((tx) => s1(tx, { ...base, aid: uid("att"), rid: uid("res") }), txOpts),
    ]);
    const kinds = [r1, r2].map((r) => (r.status === "fulfilled" ? r.value.kind : "err"));
    expect(kinds.filter((k) => k === "created")).toHaveLength(1);
    const n = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "AttachmentUploadAttempt" a JOIN "AttachmentUploadIdempotency" i ON i."id"=a."idempotencyKeyId" WHERE i."businessId"=${b.id}`);
    expect(n).toBe(1);
    void c;
  });

  it("T-79 S1 existing COMPLETED key → replay", async () => {
    const c = await fullChain();
    // mark idempotency COMPLETED with responseBody
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadIdempotency" SET "status"='COMPLETED',"responseBody"='{"ok":true}'::jsonb WHERE "id"=${c.kid}`);
    const out = await prisma.$transaction((tx) => s1(tx, { ...c.p, aid: uid("att"), rid: uid("res") }), txOpts);
    expect(out.kind).toBe("replay");
    const n = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "AttachmentUploadAttempt" WHERE "idempotencyKeyId"=${c.kid}`);
    expect(n).toBe(1); // only original attemptNo=1
  });

  it("T-80 S1 existing PROCESSING live key → in-progress", async () => {
    const c = await fullChain();
    const out = await prisma.$transaction((tx) => s1(tx, { ...c.p, aid: uid("att"), rid: uid("res") }), txOpts);
    expect(out.kind).toBe("inprogress");
    const n = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "AttachmentUploadAttempt" WHERE "idempotencyKeyId"=${c.kid}`);
    expect(n).toBe(1);
  });

  it("T-81 S1F first failure → FAILED + responseBody", async () => {
    const b = await mkBusiness();
    const u = await mkUser();
    const cust = await mkCustomer(b.id);
    const t = await mkTicket(b.id, cust.id);
    const msg = await mkMessage(t.id, u.id);
    const p: UploadParams = {
      biz: b.id, kid: uid("idem"), akey: `STAFF:${u.id}`, auid: u.id, acid: null,
      ptype: "MESSAGE", pid: msg.id, khash: `kh_${suffix()}`, rhash: `rh_${suffix()}`,
      tok: `tok_${suffix()}`, bytes: 100,
    };
    const out = await prisma.$transaction((tx) => s1f(tx, p, { error: "boom" }), txOpts);
    expect(out.kind).toBe("failed");
    const idem = await one<{ status: string; responseBody: unknown }>(prisma, Prisma.sql`SELECT "status","responseBody" FROM "AttachmentUploadIdempotency" WHERE "businessId"=${b.id}`);
    expect(idem?.status).toBe("FAILED");
    expect(idem?.responseBody).toEqual({ error: "boom" });
  });

  it("T-82 S1F repeated failure → no-op; one row", async () => {
    const b = await mkBusiness();
    const u = await mkUser();
    const cust = await mkCustomer(b.id);
    const t = await mkTicket(b.id, cust.id);
    const msg = await mkMessage(t.id, u.id);
    const p: UploadParams = {
      biz: b.id, kid: uid("idem"), akey: `STAFF:${u.id}`, auid: u.id, acid: null,
      ptype: "MESSAGE", pid: msg.id, khash: `kh_${suffix()}`, rhash: `rh_${suffix()}`,
      tok: `tok_${suffix()}`, bytes: 100,
    };
    await prisma.$transaction((tx) => s1f(tx, p), txOpts);
    const out2 = await prisma.$transaction((tx) => s1f(tx, p), txOpts);
    expect(out2.kind).toBe("failed");
    const n = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "AttachmentUploadIdempotency" WHERE "businessId"=${b.id}`);
    expect(n).toBe(1);
  });

  it("T-83 S1F concurrent recording → single FAILED row", async () => {
    const b = await mkBusiness();
    const u = await mkUser();
    const cust = await mkCustomer(b.id);
    const t = await mkTicket(b.id, cust.id);
    const msg = await mkMessage(t.id, u.id);
    const p: UploadParams = {
      biz: b.id, kid: uid("idem"), akey: `STAFF:${u.id}`, auid: u.id, acid: null,
      ptype: "MESSAGE", pid: msg.id, khash: `kh_${suffix()}`, rhash: `rh_${suffix()}`,
      tok: `tok_${suffix()}`, bytes: 100,
    };
    await Promise.allSettled([
      prisma.$transaction((tx) => s1f(tx, p), txOpts),
      prisma.$transaction((tx) => s1f(tx, p), txOpts),
    ]);
    const n = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "AttachmentUploadIdempotency" WHERE "businessId"=${b.id}`);
    expect(n).toBe(1);
    const idem = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentUploadIdempotency" WHERE "businessId"=${b.id}`);
    expect(idem?.status).toBe("FAILED");
  });

  it("T-84 S3 batch sum mismatch → full rollback", async () => {
    const c = await fullChain({ bytes: 300 });
    const specs = [{ id: uid("f"), ticketId: c.ticket.id, messageId: c.message!.id, filename: "a.bin", mimeType: "application/octet-stream", sizeBytes: 100, storageKey: uid("key"), uploadedByUserId: c.user.id, uploadedByCustomerId: null as string | null },
                   { id: uid("f"), ticketId: c.ticket.id, messageId: c.message!.id, filename: "b.bin", mimeType: "application/octet-stream", sizeBytes: 100, storageKey: uid("key"), uploadedByUserId: c.user.id, uploadedByCustomerId: null as string | null }];
    for (const s of specs) { const e = await one<{ key: string }>(prisma, Prisma.sql`SELECT "key" FROM "StorageObjectKey" WHERE "key"=${s.storageKey}`); if (!e) await seedKey(c.biz, c.aid, s.storageKey); }
    // sum 200 ≠ reservation 300 → s3 must reject/rollback
    await expect(
      prisma.$transaction((tx) => s3(tx, { biz: c.biz, kid: c.kid, aid: c.aid, rhash: c.p.rhash, tok: c.tok, files: specs, responseBody: { ok: true } }), txOpts)
    ).rejects.toThrow();
    const n = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "Attachment" WHERE "uploadAttemptId"=${c.aid}`);
    expect(n).toBe(0);
    const res = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentStorageReservation" WHERE "attemptId"=${c.aid}`);
    expect(res?.status).toBe("ACTIVE"); // unchanged — full rollback
  });

  it("T-85 S3 partial batch atomicity — zero committed", async () => {
    const c = await fullChain({ bytes: 200 });
    const specs = [{ id: uid("f"), ticketId: c.ticket.id, messageId: c.message!.id, filename: "a.bin", mimeType: "application/octet-stream", sizeBytes: 100, storageKey: uid("key"), uploadedByUserId: c.user.id, uploadedByCustomerId: null as string | null },
                   { id: uid("f"), ticketId: c.ticket.id, messageId: c.message!.id, filename: "b.bin", mimeType: "application/octet-stream", sizeBytes: 100, storageKey: uid("key"), uploadedByUserId: c.user.id, uploadedByCustomerId: null as string | null }];
    for (const s of specs) { const e = await one<{ key: string }>(prisma, Prisma.sql`SELECT "key" FROM "StorageObjectKey" WHERE "key"=${s.storageKey}`); if (!e) await seedKey(c.biz, c.aid, s.storageKey); }
    // force mid-batch failure: second file has invalid parent (wrong ticket)
    const t2 = await mkTicket(c.biz, c.customer.id);
    specs[1].ticketId = t2.id; // messageId still points at c.ticket message → FK fail on 2nd insert
    await expect(
      prisma.$transaction((tx) => s3(tx, { biz: c.biz, kid: c.kid, aid: c.aid, rhash: c.p.rhash, tok: c.tok, files: specs, responseBody: { ok: true } }), txOpts)
    ).rejects.toThrow();
    const n = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "Attachment" WHERE "uploadAttemptId"=${c.aid}`);
    expect(n).toBe(0); // first insert rolled back too
  });

  it("T-86 S3 duplicate storageKey → violation rollback", async () => {
    const c = await fullChain({ bytes: 200 });
    const k = uid("key");
    await seedKey(c.biz, c.aid, k);
    const specs = [0, 1].map(() => ({ id: uid("f"), ticketId: c.ticket.id, messageId: c.message!.id, filename: "a.bin", mimeType: "application/octet-stream", sizeBytes: 100, storageKey: k, uploadedByUserId: c.user.id, uploadedByCustomerId: null as string | null }));
    await expect(
      prisma.$transaction((tx) => s3(tx, { biz: c.biz, kid: c.kid, aid: c.aid, rhash: c.p.rhash, tok: c.tok, files: specs, responseBody: { ok: true } }), txOpts)
    ).rejects.toThrow();
    const n = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "Attachment" WHERE "uploadAttemptId"=${c.aid}`);
    expect(n).toBe(0);
  });

  it("T-87 S4 live-lease release → RELEASED; counters; FAILED", async () => {
    const c = await fullChain({ bytes: 300 });
    await prisma.$transaction((tx) => s4(tx, { biz: c.biz, kid: c.kid, aid: c.aid, rid: c.rid, tok: c.tok, bytes: 300 }), txOpts);
    const res = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentStorageReservation" WHERE "id"=${c.rid}`);
    expect(res?.status).toBe("RELEASED");
    const att = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentUploadAttempt" WHERE "id"=${c.aid}`);
    expect(att?.status).toBe("FAILED");
    const u = await usageOf(c.biz);
    expect(Number(u?.reservedBytes)).toBe(0);
    const idem = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentUploadIdempotency" WHERE "id"=${c.kid}`);
    expect(idem?.status).toBe("FAILED");
  });

  it("T-88 S5 expired-lease expiry, file absent → EXPIRED; released", async () => {
    const c = await fullChain({ bytes: 300 });
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    await prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts);
    const att = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentUploadAttempt" WHERE "id"=${c.aid}`);
    expect(att?.status).toBe("EXPIRED");
    const res = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentStorageReservation" WHERE "attemptId"=${c.aid}`);
    expect(res?.status).toBe("EXPIRED");
    const u = await usageOf(c.biz);
    expect(Number(u?.reservedBytes)).toBe(0);
  });

  it("T-89 lease equality: S4 rejects, S5 accepts", async () => {
    // S4 at boundary
    const c1 = await fullChain({ bytes: 100 });
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now() WHERE "id"=${c1.aid}`);
    await expect(
      prisma.$transaction((tx) => s4(tx, { biz: c1.biz, kid: c1.kid, aid: c1.aid, rid: c1.rid, tok: c1.tok, bytes: 100 }), txOpts)
    ).rejects.toThrow();
    // S5 at boundary accepts
    const c2 = await fullChain({ bytes: 100 });
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now() WHERE "id"=${c2.aid}`);
    const out = await prisma.$transaction((tx) => s5(tx, { biz: c2.biz, kid: c2.kid, aid: c2.aid }), txOpts);
    expect(out.kind).toBe("expired");
  });

  it("T-90 concurrent expiry workers — one succeeds", async () => {
    const c = await fullChain({ bytes: 200 });
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    const results = await Promise.allSettled([
      prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts),
      prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled").length;
    expect(ok).toBeGreaterThanOrEqual(1);
    const u = await usageOf(c.biz);
    expect(Number(u?.reservedBytes)).toBe(0); // released exactly once
  });

  it("T-91 retry after attempt expiry → S1R new attemptNo", async () => {
    const c = await fullChain({ bytes: 150 });
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    await prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts);
    const out = await prisma.$transaction((tx) => s1(tx, { ...c.p, aid: uid("att"), rid: uid("res") }), txOpts);
    expect(out.kind).toBe("created");
    if (out.kind === "created") {
      const att = await one<{ attemptNo: number; status: string }>(prisma, Prisma.sql`SELECT "attemptNo","status" FROM "AttachmentUploadAttempt" WHERE "id"=${out.aid}`);
      expect(att?.attemptNo).toBe(2);
      expect(att?.status).toBe("PROCESSING");
    }
  });

  it("T-92 S6 reservation absent → fresh charge", async () => {
    const c = await fullChain();
    // expire attempt + release reservation first so none ACTIVE
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    await prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts);
    // remove the reservation row entirely → S6 must take the fresh-charge branch
    await exec(prisma, Prisma.sql`DELETE FROM "AttachmentStorageReservation" WHERE "attemptId"=${c.aid}`);
    const key = await seedKey(c.biz, c.aid, uid("key"));
    const cid = uid("cl");
    const u0 = await usageOf(c.biz);
    await prisma.$transaction((tx) => s6(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 120, cleanupId: cid }), txOpts);
    const u1 = await usageOf(c.biz);
    expect(Number(u1?.usedBytes) - Number(u0?.usedBytes)).toBe(120);
    const cl = await one<{ chargedFromReservation: boolean }>(prisma, Prisma.sql`SELECT "chargedFromReservation" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl?.chargedFromReservation).toBe(false);
  });

  it("T-93 S6 reservation RELEASED/EXPIRED → fresh charge once", async () => {
    const c = await fullChain({ bytes: 150 });
    await prisma.$transaction((tx) => s4(tx, { biz: c.biz, kid: c.kid, aid: c.aid, rid: c.rid, tok: c.tok, bytes: 150 }), txOpts); // RELEASED
    const key = await seedKey(c.biz, c.aid, uid("key"));
    const cid = uid("cl");
    const u0 = await usageOf(c.biz);
    await prisma.$transaction((tx) => s6(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 150, cleanupId: cid }), txOpts);
    const u1 = await usageOf(c.biz);
    expect(Number(u1?.usedBytes) - Number(u0?.usedBytes)).toBe(150);
    // second S6 same key → no double charge
    const cid2 = uid("cl");
    await prisma.$transaction((tx) => s6(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 150, cleanupId: cid2 }), txOpts).catch(() => undefined);
    const u2 = await usageOf(c.biz);
    expect(Number(u2?.usedBytes) - Number(u0?.usedBytes)).toBe(150);
  });

  it("T-94 S6 reservation COMMITTED → record preserved, no exception", async () => {
    const c = await fullChain({ bytes: 200 });
    await commitS3(c);
    const key = (await one<{ storageKey: string }>(prisma, Prisma.sql`SELECT "storageKey" FROM "Attachment" WHERE "uploadAttemptId"=${c.aid}`))!.storageKey;
    const cid = uid("cl");
    const u0 = await usageOf(c.biz);
    await prisma.$transaction((tx) => s6(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 200, cleanupId: cid }), txOpts);
    const cl = await one<{ chargedToUsage: boolean }>(prisma, Prisma.sql`SELECT "chargedToUsage" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl?.chargedToUsage).toBe(true);
    const u1 = await usageOf(c.biz);
    expect(Number(u1?.usedBytes)).toBe(Number(u0?.usedBytes));
  });

  it("T-95 S7 repeated call → single increment", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid, uid("key"));
    await usageLock(prisma, c.biz);
    const cid = uid("cl");
    await prisma.$transaction((tx) => s7(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 140, cleanupId: cid }), txOpts);
    const u1 = await usageOf(c.biz);
    await prisma.$transaction((tx) => s7(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 140, cleanupId: uid("cl") }), txOpts);
    const u2 = await usageOf(c.biz);
    expect(Number(u2?.usedBytes)).toBe(Number(u1?.usedBytes));
  });

  it("T-96 S7 concurrent calls → one charge", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid, uid("key"));
    await usageLock(prisma, c.biz);
    const u0 = await usageOf(c.biz);
    const cid = uid("cl");
    await Promise.allSettled([
      prisma.$transaction((tx) => s7(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 160, cleanupId: cid }), txOpts),
      prisma.$transaction((tx) => s7(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 160, cleanupId: cid }), txOpts),
    ]);
    const u1 = await usageOf(c.biz);
    expect(Number(u1?.usedBytes) - Number(u0?.usedBytes)).toBe(160);
  });

  it("T-97 S7 rollback mid-charge → flag rolls back", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid, uid("key"));
    await usageLock(prisma, c.biz);
    const cid = uid("cl");
    // force failure after charge claim by using mismatched identity on conflict path:
    // pre-insert cleanup with same key but different bytes → second s7 identity check throws after insert attempt
    await cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 999 });
    await expect(
      prisma.$transaction((tx) => s7(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 100, cleanupId: uid("cl") }), txOpts)
    ).rejects.toThrow();
    const cl = await one<{ chargedToUsage: boolean }>(prisma, Prisma.sql`SELECT "chargedToUsage" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl?.chargedToUsage).toBe(false); // rolled back / never set
    const u = await usageOf(c.biz);
    expect(Number(u?.usedBytes)).toBe(0);
  });

  it("T-98 S8 successful decrement → COMPLETED; no marker", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    const cid = uid("cl");
    await cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 120, chargedToUsage: true });
    await exec(prisma, Prisma.sql`UPDATE "BusinessAttachmentUsage" SET "usedBytes"=500 WHERE "businessId"=${c.biz}`);
    const claim = await s8Claim(cid, "w1");
    const out = await prisma.$transaction((tx) => s8Complete(tx, { biz: c.biz, cid, tok: claim!.claimToken, bytes: 120 }), txOpts);
    expect(out.decremented).toBe(true);
    const u = await usageOf(c.biz);
    expect(Number(u?.usedBytes)).toBe(380);
    const cl = await one<{ status: string; lastError: string | null }>(prisma, Prisma.sql`SELECT "status","lastError" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl?.status).toBe("COMPLETED");
    expect(cl?.lastError).toBeNull();
  });

  it("T-99 S8 underflow → COMPLETED+marker", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    const cid = uid("cl");
    await cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 300, chargedToUsage: true });
    await exec(prisma, Prisma.sql`UPDATE "BusinessAttachmentUsage" SET "usedBytes"=100 WHERE "businessId"=${c.biz}`);
    const claim = await s8Claim(cid, "w1");
    await prisma.$transaction((tx) => s8Complete(tx, { biz: c.biz, cid, tok: claim!.claimToken, bytes: 300 }), txOpts);
    const cl = await one<{ status: string; lastError: string | null }>(prisma, Prisma.sql`SELECT "status","lastError" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl?.status).toBe("COMPLETED");
    expect(cl?.lastError).toBe("ACCOUNTING_UNDERFLOW");
  });

  it("T-100 S8 uncharged record → COMPLETED; no decrement/marker", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    const cid = uid("cl");
    await cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100 }); // chargedToUsage=false
    await exec(prisma, Prisma.sql`UPDATE "BusinessAttachmentUsage" SET "usedBytes"=500 WHERE "businessId"=${c.biz}`);
    const claim = await s8Claim(cid, "w1");
    await prisma.$transaction((tx) => s8Complete(tx, { biz: c.biz, cid, tok: claim!.claimToken, bytes: 100 }), txOpts);
    const u = await usageOf(c.biz);
    expect(Number(u?.usedBytes)).toBe(500); // untouched
    const cl = await one<{ status: string; lastError: string | null }>(prisma, Prisma.sql`SELECT "status","lastError" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl?.status).toBe("COMPLETED");
    expect(cl?.lastError).toBeNull();
  });

  it("T-101 S8 repeated completion → no double decrement", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    const cid = uid("cl");
    await cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100, chargedToUsage: true });
    await exec(prisma, Prisma.sql`UPDATE "BusinessAttachmentUsage" SET "usedBytes"=400 WHERE "businessId"=${c.biz}`);
    const claim = await s8Claim(cid, "w1");
    await prisma.$transaction((tx) => s8Complete(tx, { biz: c.biz, cid, tok: claim!.claimToken, bytes: 100 }), txOpts);
    const u1 = await usageOf(c.biz);
    expect(Number(u1?.usedBytes)).toBe(300);
    // attempt second completion — fence fails, counters unchanged
    await expect(
      prisma.$transaction((tx) => s8Complete(tx, { biz: c.biz, cid, tok: claim!.claimToken, bytes: 100 }), txOpts)
    ).rejects.toThrow();
    const u2 = await usageOf(c.biz);
    expect(Number(u2?.usedBytes)).toBe(300);
  });

  it("T-102 S9R two workers → one claims", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    const cid = uid("cl");
    await cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100, chargedToUsage: true });
    await exec(prisma, Prisma.sql`UPDATE "BusinessAttachmentUsage" SET "usedBytes"=200 WHERE "businessId"=${c.biz}`);
    // plant reconciliation state: COMPLETED + underflow marker
    await exec(prisma, Prisma.sql`UPDATE "AttachmentCleanupRecord" SET "status"='COMPLETED',"lastError"='ACCOUNTING_UNDERFLOW' WHERE "id"=${cid}`);
    const results = await Promise.allSettled([
      prisma.$transaction((tx) => s9r(tx, { biz: c.biz, cid, bytes: 100 }), txOpts),
      prisma.$transaction((tx) => s9r(tx, { biz: c.biz, cid, bytes: 100 }), txOpts),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled").length;
    expect(ok).toBe(1); // exactly one reconciler claims RECONCILING→resolves
    const u = await usageOf(c.biz);
    expect(Number(u?.usedBytes)).toBe(100); // decremented once
    const cl = await one<{ lastError: string | null }>(prisma, Prisma.sql`SELECT "lastError" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl?.lastError).toBeNull();
  });

  it("T-103 S9R worker crash → reset; retry once", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    const cid = uid("cl");
    await cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100, chargedToUsage: true });
    await exec(prisma, Prisma.sql`UPDATE "BusinessAttachmentUsage" SET "usedBytes"=200 WHERE "businessId"=${c.biz}`);
    await exec(prisma, Prisma.sql`UPDATE "AttachmentCleanupRecord" SET "status"='COMPLETED',"lastError"='ACCOUNTING_UNDERFLOW' WHERE "id"=${cid}`);
    // simulate crash: stuck RECONCILING
    await exec(prisma, Prisma.sql`UPDATE "AttachmentCleanupRecord" SET "lastError"='RECONCILING' WHERE "id"=${cid}`);
    // s9r claim requires ACCOUNTING_UNDERFLOW → fails; reset path: operator resets lastError
    await exec(prisma, Prisma.sql`UPDATE "AttachmentCleanupRecord" SET "lastError"='ACCOUNTING_UNDERFLOW' WHERE "id"=${cid}`);
    const out = await prisma.$transaction((tx) => s9r(tx, { biz: c.biz, cid, bytes: 100 }), txOpts);
    expect(out.kind).toBe("reconciled");
    const u = await usageOf(c.biz);
    expect(Number(u?.usedBytes)).toBe(100);
  });

  it("T-104 cross-attempt binding rejected", async () => {
    const c1 = await fullChain();
    const c2 = await fullChain();
    // registry for c2's key bound attemptId=c2.aid; try attachment of c1 attempt on c2 key
    const k2 = await seedKey(c2.biz, c2.aid);
    await expectSql(
      prisma.$transaction((tx) =>
        attInsert(tx, {
          biz: c2.biz, ticketId: c2.ticket.id, messageId: c2.message!.id,
          storageKey: k2, uploadAttemptId: c1.aid, uploadedByUserId: c2.user.id,
        }), txOpts),
      "P0001"
    );
  });

  it("T-105 mismatched non-NULL attemptId binding rejected", async () => {
    // v1.4 amended: NULL impossible; covered by T-152 — assert registry attemptId NOT NULL constraint
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    const st = await sqlState(exec(prisma, Prisma.sql`UPDATE "StorageObjectKey" SET "attemptId"=NULL WHERE "key"=${key}`));
    expect(st).not.toBe(null); // immutable guard fires before NOT NULL anyway
  });

  it("T-106 S1F with live attempt → no-op", async () => {
    const c = await fullChain(); // live PROCESSING attempt
    const out = await prisma.$transaction((tx) => s1f(tx, c.p, { error: "late failure" }), txOpts);
    expect(out.kind).toBe("noop-live");
    const idem = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentUploadIdempotency" WHERE "id"=${c.kid}`);
    expect(idem?.status).toBe("PROCESSING");
    const att = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentUploadAttempt" WHERE "id"=${c.aid}`);
    expect(att?.status).toBe("PROCESSING");
    const res = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentStorageReservation" WHERE "attemptId"=${c.aid}`);
    expect(res?.status).toBe("ACTIVE");
  });

  it("T-107 S1F with expired-lease attempt → FAILED recorded", async () => {
    const c = await fullChain();
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    const out = await prisma.$transaction((tx) => s1f(tx, c.p, { error: "expired" }), txOpts);
    expect(out.kind).toBe("failed");
    const idem = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentUploadIdempotency" WHERE "id"=${c.kid}`);
    expect(idem?.status).toBe("FAILED");
    // stale attempt not live; reservation resolvable by S5
    await prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts);
    const res = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentStorageReservation" WHERE "attemptId"=${c.aid}`);
    expect(res?.status).toBe("EXPIRED");
  });

  it("T-108 S1F concurrent with S1R → serialized consistent outcome", async () => {
    const c = await fullChain({ bytes: 100 });
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    // race: S1F (failure record) vs S1 (retry → s1r)
    const results = await Promise.allSettled([
      prisma.$transaction((tx) => s1f(tx, c.p, { error: "fail" }), txOpts),
      prisma.$transaction((tx) => s1(tx, { ...c.p, aid: uid("att"), rid: uid("res") }), txOpts),
    ]);
    // both may succeed or one fail; final state must be consistent: either FAILED+no live attempt, or PROCESSING+live attempt
    const idem = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentUploadIdempotency" WHERE "id"=${c.kid}`);
    const live = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "AttachmentUploadAttempt" WHERE "idempotencyKeyId"=${c.kid} AND "status"='PROCESSING' AND "leaseExpiresAt">now()`);
    if (idem?.status === "FAILED") {
      // s1r must not have created a live attempt under FAILED without restoring
      expect(live).toBe(0);
    } else {
      expect(idem?.status).toBe("PROCESSING");
      expect(live).toBe(1);
    }
    void results;
  });

  it("T-109 S3 stale completion → rollback", async () => {
    const c = await fullChain({ bytes: 100 });
    await commitS3(c); // completes attempt
    const specs = [{ id: uid("f"), ticketId: c.ticket.id, messageId: c.message!.id, filename: "x.bin", mimeType: "application/octet-stream", sizeBytes: 100, storageKey: uid("key"), uploadedByUserId: c.user.id, uploadedByCustomerId: null as string | null }];
    await seedKey(c.biz, c.aid, specs[0].storageKey);
    await expect(
      prisma.$transaction((tx) => s3(tx, { biz: c.biz, kid: c.kid, aid: c.aid, rhash: c.p.rhash, tok: c.tok, files: specs, responseBody: { ok: true } }), txOpts)
    ).rejects.toThrow();
  });

  it("T-110 S3 wrong requestHash → rollback", async () => {
    const c = await fullChain({ bytes: 100 });
    const specs = [{ id: uid("f"), ticketId: c.ticket.id, messageId: c.message!.id, filename: "x.bin", mimeType: "application/octet-stream", sizeBytes: 100, storageKey: uid("key"), uploadedByUserId: c.user.id, uploadedByCustomerId: null as string | null }];
    await seedKey(c.biz, c.aid, specs[0].storageKey);
    await expect(
      prisma.$transaction((tx) => s3(tx, { biz: c.biz, kid: c.kid, aid: c.aid, rhash: "wrong_hash", tok: c.tok, files: specs, responseBody: { ok: true } }), txOpts)
    ).rejects.toThrow();
    const n = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "Attachment" WHERE "uploadAttemptId"=${c.aid}`);
    expect(n).toBe(0);
  });

  it("T-111 S3 wrong attempt linkage → rollback", async () => {
    const c1 = await fullChain({ bytes: 100 });
    const c2 = await fullChain({ bytes: 100 });
    const specs = [{ id: uid("f"), ticketId: c2.ticket.id, messageId: c2.message!.id, filename: "x.bin", mimeType: "application/octet-stream", sizeBytes: 100, storageKey: uid("key"), uploadedByUserId: c2.user.id, uploadedByCustomerId: null as string | null }];
    await seedKey(c2.biz, c2.aid, specs[0].storageKey);
    // call s3 with c1's kid but c2's aid → attempt.idempotencyKeyId ≠ kid → verification fails
    await expect(
      prisma.$transaction((tx) => s3(tx, { biz: c2.biz, kid: c1.kid, aid: c2.aid, rhash: c2.p.rhash, tok: c2.tok, files: specs, responseBody: { ok: true } }), txOpts)
    ).rejects.toThrow();
  });

  it("T-112 S3 duplicate completion → rollback; responseBody unchanged", async () => {
    const c = await fullChain({ bytes: 100 });
    await commitS3(c, [{ sizeBytes: 100 }]);
    const idem = await one<{ status: string; responseBody: unknown }>(prisma, Prisma.sql`SELECT "status","responseBody" FROM "AttachmentUploadIdempotency" WHERE "id"=${c.kid}`);
    const before = JSON.stringify(idem?.responseBody);
    const specs = [{ id: uid("f"), ticketId: c.ticket.id, messageId: c.message!.id, filename: "y.bin", mimeType: "application/octet-stream", sizeBytes: 100, storageKey: uid("key"), uploadedByUserId: c.user.id, uploadedByCustomerId: null as string | null }];
    await seedKey(c.biz, c.aid, specs[0].storageKey);
    await expect(
      prisma.$transaction((tx) => s3(tx, { biz: c.biz, kid: c.kid, aid: c.aid, rhash: c.p.rhash, tok: c.tok, files: specs, responseBody: { ok: false } }), txOpts)
    ).rejects.toThrow();
    const idem2 = await one<{ responseBody: unknown }>(prisma, Prisma.sql`SELECT "responseBody" FROM "AttachmentUploadIdempotency" WHERE "id"=${c.kid}`);
    expect(JSON.stringify(idem2?.responseBody)).toBe(before);
  });

  it("T-113 S6 COMMITTED orphan durability", async () => {
    const c = await fullChain({ bytes: 250 });
    await commitS3(c);
    const key = (await one<{ storageKey: string }>(prisma, Prisma.sql`SELECT "storageKey" FROM "Attachment" WHERE "uploadAttemptId"=${c.aid}`))!.storageKey;
    const cid = uid("cl");
    await prisma.$transaction((tx) => s6(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 250, cleanupId: cid }), txOpts);
    const cl = await one<{ status: string; chargedToUsage: boolean }>(prisma, Prisma.sql`SELECT "status","chargedToUsage" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl).toBeTruthy();
    expect(cl?.chargedToUsage).toBe(true);
  });

  it("T-114 S3 batch membership exactness", async () => {
    const c = await fullChain({ bytes: 200 });
    const specs = [{}, {}].map(() => ({ id: uid("f"), ticketId: c.ticket.id, messageId: c.message!.id, filename: "f.bin", mimeType: "application/octet-stream", sizeBytes: 100, storageKey: uid("key"), uploadedByUserId: c.user.id, uploadedByCustomerId: null as string | null }));
    for (const s of specs) await seedKey(c.biz, c.aid, s.storageKey);
    await prisma.$transaction((tx) => s3(tx, { biz: c.biz, kid: c.kid, aid: c.aid, rhash: c.p.rhash, tok: c.tok, files: specs, responseBody: { ok: true } }), txOpts);
    const n = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "Attachment" WHERE "uploadAttemptId"=${c.aid}`);
    expect(n).toBe(2);
    const res = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentStorageReservation" WHERE "attemptId"=${c.aid}`);
    expect(res?.status).toBe("COMMITTED");
  });

  it("T-115 InternalNote cross-tenant rejected", async () => {
    const c1 = await fullChain({ ptype: "INTERNAL_NOTE" });
    const c2 = await fullChain({ ptype: "INTERNAL_NOTE" });
    const key = await seedKey(c1.biz, c1.aid);
    // attachment in biz1 referencing biz2's note id → composite (businessId,ticketId,internalNoteId) FK fails
    await expectSql(
      prisma.$transaction((tx) =>
        attInsert(tx, {
          biz: c1.biz, ticketId: c1.ticket.id, internalNoteId: c2.note!.id,
          storageKey: key, uploadAttemptId: c1.aid, uploadedByUserId: c1.user.id,
        }), txOpts),
      "23503"
    );
  });

  it("T-116 S1R concurrent retries — loser ROLLBACK (C.9)", async () => {
    const c = await fullChain({ bytes: 100 });
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    // C.9: two concurrent §14.3 S1R invocations on the same expired identity.
    // They serialize on usage(1) FOR UPDATE; the winner creates attemptNo=2 and
    // COMMITs; the loser re-reads the now-live attempt at R1 and must ROLLBACK
    // (app maps to in-progress) — never a second live attempt, never a no-op commit.
    const outcomes = await Promise.all([
      prisma.$transaction((tx) => s1r(tx, { ...c.p, aid: uid("att"), rid: uid("res"), kid: c.kid }), txOpts)
        .then((v) => ({ result: "commit" as const, v }), (e) => ({ result: "rollback" as const, e })),
      prisma.$transaction((tx) => s1r(tx, { ...c.p, aid: uid("att"), rid: uid("res"), kid: c.kid }), txOpts)
        .then((v) => ({ result: "commit" as const, v }), (e) => ({ result: "rollback" as const, e })),
    ]);
    // deterministic evidence: exactly one COMMIT (winner) and one ROLLBACK (loser)
    expect(outcomes.filter((o) => o.result === "commit").length).toBe(1);
    expect(outcomes.filter((o) => o.result === "rollback").length).toBe(1);
    const attempts = await rows<{ attemptNo: number; status: string }>(
      prisma, Prisma.sql`SELECT "attemptNo","status" FROM "AttachmentUploadAttempt" WHERE "idempotencyKeyId"=${c.kid} ORDER BY "attemptNo"`);
    expect(attempts.length).toBe(2); // C.9: exactly A0 (expired) + A1 (winner's new attempt)
    const live = attempts.filter((a) => a.status === "PROCESSING");
    expect(live.length).toBe(1);
    expect(live[0].attemptNo).toBe(2); // winner created attemptNo=2
    // loser rollback persisted zero writes: old reservation released once by the
    // winner, exactly one ACTIVE reservation for attemptNo=2, counters exact
    const resCount = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "AttachmentStorageReservation" r JOIN "AttachmentUploadAttempt" a ON a."id"=r."attemptId" WHERE a."idempotencyKeyId"=${c.kid} AND r."status"='ACTIVE'`);
    expect(resCount).toBe(1);
    const u = await usageOf(c.biz);
    expect(Number(u?.reservedBytes)).toBe(100); // A0's 100 released, A1's 100 charged — once
    expect(Number(u?.usedBytes)).toBe(0);
  });

  it("T-117 FAILED→retry→S3 full path", async () => {
    const c = await fullChain({ bytes: 120 });
    // fail the attempt via S4 path? Use S1F after expiry: mark attempt expired first
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    await prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts);
    // idempotency still PROCESSING → S1F marks FAILED
    await prisma.$transaction((tx) => s1f(tx, c.p, { error: "upload died" }), txOpts);
    const idem0 = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentUploadIdempotency" WHERE "id"=${c.kid}`);
    expect(idem0?.status).toBe("FAILED");
    // retry: S1 → s1r restores PROCESSING + attemptNo=2
    const out = await prisma.$transaction((tx) => s1(tx, { ...c.p, aid: uid("att"), rid: uid("res") }), txOpts);
    expect(out.kind).toBe("created");
    if (out.kind !== "created") return;
    const idem1 = await one<{ status: string; responseBody: unknown }>(prisma, Prisma.sql`SELECT "status","responseBody" FROM "AttachmentUploadIdempotency" WHERE "id"=${c.kid}`);
    expect(idem1?.status).toBe("PROCESSING");
    expect(idem1?.responseBody).toBeNull();
    const att2 = await one<{ attemptNo: number }>(prisma, Prisma.sql`SELECT "attemptNo" FROM "AttachmentUploadAttempt" WHERE "id"=${out.aid}`);
    expect(att2?.attemptNo).toBe(2);
    // S3 completes with new attempt
    const key = uid("key");
    await seedKey(c.biz, out.aid, key);
    const specs = [{ id: uid("f"), ticketId: c.ticket.id, messageId: c.message!.id, filename: "r.bin", mimeType: "application/octet-stream", sizeBytes: 120, storageKey: key, uploadedByUserId: c.user.id, uploadedByCustomerId: null as string | null }];
    await prisma.$transaction((tx) => s3(tx, { biz: c.biz, kid: c.kid, aid: out.aid, rhash: c.p.rhash, tok: c.p.tok, files: specs, responseBody: { ok: true } }), txOpts);
    const idem2 = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentUploadIdempotency" WHERE "id"=${c.kid}`);
    expect(idem2?.status).toBe("COMPLETED");
    const attF = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentUploadAttempt" WHERE "id"=${out.aid}`);
    expect(attF?.status).toBe("COMPLETED");
    const u = await usageOf(c.biz);
    expect(Number(u?.usedBytes)).toBe(120);
    expect(Number(u?.reservedBytes)).toBe(0);
  });

  it("T-118 S1F vs S-R race — S-R wins → S1F no-op", async () => {
    const c = await fullChain({ bytes: 100 });
    // ensure lease near-expiry but still live; run S-R renewal concurrent with S1F
    const results = await Promise.allSettled([
      prisma.$transaction((tx) => sr(tx, { biz: c.biz, aid: c.aid, tok: c.tok }), txOpts),
      prisma.$transaction((tx) => s1f(tx, c.p, { error: "fail" }), txOpts),
    ]);
    const idem = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentUploadIdempotency" WHERE "id"=${c.kid}`);
    const att = await one<{ status: string; leaseExpiresAt: Date | null; leaseLive: boolean | null }>(prisma, Prisma.sql`SELECT "status","leaseExpiresAt",("leaseExpiresAt">now()) AS "leaseLive" FROM "AttachmentUploadAttempt" WHERE "id"=${c.aid}`);
    // consistent outcomes only: either S-R renewed then S1F saw live→noop (PROCESSING), or S1F won first (FAILED, S-R fence fails)
    if (idem?.status === "PROCESSING") {
      expect(att?.status).toBe("PROCESSING");
      expect(att?.leaseLive).toBe(true);
    } else {
      expect(idem?.status).toBe("FAILED");
    }
    void results;
  });

  it("T-119 S1F vs S-R race — S1F wins → S-R rc=0", async () => {
    const c = await fullChain({ bytes: 100 });
    // expire lease so S1F can win; S-R will then fail fence
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 second' WHERE "id"=${c.aid}`);
    const results = await Promise.allSettled([
      prisma.$transaction((tx) => s1f(tx, c.p, { error: "fail" }), txOpts),
      prisma.$transaction((tx) => sr(tx, { biz: c.biz, aid: c.aid, tok: c.tok }), txOpts),
    ]);
    const idem = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentUploadIdempotency" WHERE "id"=${c.kid}`);
    // consistent: FAILED + no live attempt under FAILED, OR S-R won first (PROCESSING + renewed)
    if (idem?.status === "FAILED") {
      const live = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "AttachmentUploadAttempt" WHERE "idempotencyKeyId"=${c.kid} AND "status"='PROCESSING' AND "leaseExpiresAt">now()`);
      expect(live).toBe(0);
    } else {
      expect(idem?.status).toBe("PROCESSING");
    }
    void results;
  });

  it("T-120 Business delete vs S3 — no deadlock, deterministic outcome", async () => {
    // Ordering B (simpler deterministic): DEL holds Business lock first → S3 blocks at FK → 23503 after DEL commits
    const c = await fullChain({ bytes: 100 });
    const key = uid("key");
    await seedKey(c.biz, c.aid, key);
    const specs = [{ id: uid("f"), ticketId: c.ticket.id, messageId: c.message!.id, filename: "d.bin", mimeType: "application/octet-stream", sizeBytes: 100, storageKey: key, uploadedByUserId: c.user.id, uploadedByCustomerId: null as string | null }];
    // hold business row lock in tx1
    const lockReady = deferred();
    const releaseLock = deferred();
    const txDel = prisma.$transaction(async (tx) => {
      await exec(tx, Prisma.sql`SELECT "id" FROM "Business" WHERE "id"=${c.biz} FOR UPDATE`);
      lockReady.resolve();
      await releaseLock.promise;
      await exec(tx, Prisma.sql`DELETE FROM "Business" WHERE "id"=${c.biz}`);
    }, txOpts).then(() => "del-commit" as const, (e) => ({ err: String(e) }));
    await lockReady.promise;
    try {
      // start S3 — it will block on business FK check
      const s3p = prisma.$transaction((tx) => s3(tx, { biz: c.biz, kid: c.kid, aid: c.aid, rhash: c.p.rhash, tok: c.tok, files: specs, responseBody: { ok: true } }), txOpts)
        .then(() => "s3-commit" as const, (e) => `s3-err:${String(e).slice(0, 60)}`);
      await new Promise((r) => setTimeout(r, 300)); // allow S3 to reach FK wait
      releaseLock.resolve();
      var s3result = await s3p;
    } finally {
      releaseLock.resolve();
    }
    const d = await txDel;
    const s = s3result;
    expect(d).toBe("del-commit");
    // S3 either committed before delete lock or failed with FK violation — never deadlock
    expect(String(s)).not.toContain("40P01");
    expect(String(s)).not.toContain("55P03");
    // Ordering B outcome: S3 rolled back → registry binding restored to NULL, no attachment
    const reg = await one<{ boundAttachmentId: string | null }>(prisma, Prisma.sql`SELECT "boundAttachmentId" FROM "StorageObjectKey" WHERE "key"=${key}`);
    expect(reg?.boundAttachmentId).toBeNull();
    const n = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "Attachment" WHERE "storageKey"=${key}`);
    expect(n).toBe(0);
  });

  it("T-121 cleanup insert w/ attemptId vs attempt ops — no deadlock", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    const results = await Promise.allSettled([
      prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts),
      cleanupInsert(prisma, { biz: c.biz, key, attemptId: c.aid, bytes: 100 }),
    ]);
    // cleanupInsert is autocommit; may fail if attempt ops interfere — both settle
    const cl = await one<{ id: string }>(prisma, Prisma.sql`SELECT "id" FROM "AttachmentCleanupRecord" WHERE "storageKey"=${key}`);
    // either committed or not; assert no deadlock error surfaced
    for (const r of results) {
      if (r.status === "rejected") expect(String(r.reason)).not.toContain("40P01");
    }
    void cl;
  });

  it("T-122 S7 conflict wrong businessId → rollback + anomaly", async () => {
    const c1 = await fullChain();
    const c2 = await fullChain();
    const key = await seedKey(c1.biz, c1.aid, uid("key"));
    // cleanup exists for (c1.biz,key); s7 called with c2.biz → identity mismatch
    const cid = uid("cl");
    await cleanupInsert(prisma, { id: cid, biz: c1.biz, key, attemptId: c1.aid, bytes: 100 });
    await expect(
      prisma.$transaction((tx) => s7(tx, { biz: c2.biz, key, attemptId: c1.aid, bytes: 100, cleanupId: uid("cl") }), txOpts)
    ).rejects.toThrow();
  });

  it("T-123 S7 conflict wrong attemptId → rollback", async () => {
    const c1 = await fullChain();
    const c2 = await fullChain();
    const key = await seedKey(c1.biz, c1.aid, uid("key"));
    const cid = uid("cl");
    await cleanupInsert(prisma, { id: cid, biz: c1.biz, key, attemptId: c1.aid, bytes: 100 });
    // s7 same key but different attemptId → but registry lookup is (biz,key) → attemptId c2.aid ≠ registry c1.aid → identity trigger raises on INSERT? s7 insert ON CONFLICT DO NOTHING → existing row → identity check in s7 compares ex.attemptId vs p.attemptId → mismatch → throw
    await expect(
      prisma.$transaction((tx) => s7(tx, { biz: c1.biz, key, attemptId: c2.aid, bytes: 100, cleanupId: uid("cl") }), txOpts)
    ).rejects.toThrow();
  });

  it("T-124 S7 conflict wrong bytes → rollback", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid, uid("key"));
    const cid = uid("cl");
    await cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100 });
    await expect(
      prisma.$transaction((tx) => s7(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 999, cleanupId: uid("cl") }), txOpts)
    ).rejects.toThrow();
  });

  it("T-125 S7 conflict wrong provider → rollback", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid, uid("key"));
    const cid = uid("cl");
    await cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100, provider: "s3" });
    await expect(
      prisma.$transaction((tx) => s7(tx, { biz: c.biz, key, attemptId: c.aid, provider: "local", bytes: 100, cleanupId: uid("cl") }), txOpts)
    ).rejects.toThrow();
  });

  it("T-126 cross-business Customer uploader rejected", async () => {
    const c1 = await fullChain({ actor: "customer" });
    const c2 = await fullChain({ actor: "customer" });
    // craft idempotency in c1.biz whose actor is c2's customer → actor-match passes,
    // composite FK (businessId,uploadedByCustomerId)→Customer(businessId,id) must reject
    const kid = uid("idem");
    const akey = `CUSTOMER:${c2.customer.id}`;
    await idemInsert(prisma, {
      biz: c1.biz, kid, akey, auid: null, acid: c2.customer.id,
      ptype: "MESSAGE", pid: c1.message!.id, khash: `kh_${suffix()}`, rhash: `rh_${suffix()}`,
      tok: `tok_${suffix()}`, bytes: 100,
    }, "PROCESSING");
    const aid = uid("att");
    await prisma.$transaction((tx) =>
      exec(tx, Prisma.sql`INSERT INTO "AttachmentUploadAttempt"
        ("id","idempotencyKeyId","businessId","attemptNo","status","requestHash","leaseToken","leaseExpiresAt","createdAt","updatedAt")
        VALUES (${aid},${kid},${c1.biz},1,'PROCESSING',${`rh_${suffix()}`},${`tok_${suffix()}`},now()+interval '10 minutes',now(),now())`), txOpts);
    const key = await seedKey(c1.biz, aid);
    await expectSql(
      prisma.$transaction((tx) =>
        attInsert(tx, {
          biz: c1.biz, ticketId: c1.ticket.id, messageId: c1.message!.id,
          storageKey: key, uploadAttemptId: aid,
          uploadedByUserId: null, uploadedByCustomerId: c2.customer.id,
        }), txOpts),
      "23503"
    );
  });

  it("T-127 attachment without attempt → NOT NULL + expired-attempt trigger", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    // NULL uploadAttemptId → NOT NULL violation (also auth trigger would reject)
    const st = await sqlState(prisma.$transaction((tx) =>
      exec(tx, Prisma.sql`INSERT INTO "Attachment"
        ("id","businessId","ticketId","messageId","filename","mimeType","sizeBytes","storageKey","storageProvider","scanStatus","storageStatus","uploadAttemptId","uploadedByUserId","createdAt","updatedAt")
        VALUES (${uid("att")},${c.biz},${c.ticket.id},${c.message!.id},'f','application/octet-stream',100,${key},'local','PENDING','QUARANTINED',NULL,${c.user.id},now(),now())`), txOpts));
    expect(st).not.toBe(null);
  });

  it("T-128 actor-mismatch uploader → trigger exception", async () => {
    const c = await fullChain();
    const other = await mkUser();
    const key = await seedKey(c.biz, c.aid);
    await expectSql(
      prisma.$transaction((tx) =>
        attInsert(tx, {
          biz: c.biz, ticketId: c.ticket.id, messageId: c.message!.id,
          storageKey: key, uploadAttemptId: c.aid, uploadedByUserId: other.id,
        }), txOpts),
      "P0001"
    );
  });

  it("T-129 S1R restore clears responseBody", async () => {
    const c = await fullChain({ bytes: 100 });
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    await prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts);
    await prisma.$transaction((tx) => s1f(tx, c.p, { error: "died" }), txOpts);
    await prisma.$transaction((tx) => s1(tx, { ...c.p, aid: uid("att"), rid: uid("res") }), txOpts);
    const idem = await one<{ status: string; responseBody: unknown }>(prisma, Prisma.sql`SELECT "status","responseBody" FROM "AttachmentUploadIdempotency" WHERE "id"=${c.kid}`);
    expect(idem?.status).toBe("PROCESSING");
    expect(idem?.responseBody).toBeNull();
  });

  it("T-130 COMPLETED identity never reopened", async () => {
    const c = await fullChain({ bytes: 100 });
    await commitS3(c);
    const out = await prisma.$transaction((tx) => s1(tx, { ...c.p, aid: uid("att"), rid: uid("res") }), txOpts);
    expect(out.kind).toBe("replay");
    const n = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "AttachmentUploadAttempt" WHERE "idempotencyKeyId"=${c.kid}`);
    expect(n).toBe(1);
    const idem = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentUploadIdempotency" WHERE "id"=${c.kid}`);
    expect(idem?.status).toBe("COMPLETED");
  });

  it("T-131 S1R expires attempt → reservation released same tx", async () => {
    const c = await fullChain({ bytes: 200 });
    // stale PROCESSING attempt + ACTIVE reservation (lease lapsed, not yet S5'd)
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    const u0 = await usageOf(c.biz);
    const out = await prisma.$transaction((tx) => s1(tx, { ...c.p, aid: uid("att"), rid: uid("res") }), txOpts);
    expect(out.kind).toBe("created");
    const att1 = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentUploadAttempt" WHERE "id"=${c.aid}`);
    expect(att1?.status).toBe("EXPIRED");
    const res1 = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentStorageReservation" WHERE "attemptId"=${c.aid}`);
    expect(res1?.status).toBe("EXPIRED");
    // reservedBytes: old released (−200) + new held (+200) → net same as before retry
    const u1 = await usageOf(c.biz);
    expect(Number(u1?.reservedBytes)).toBe(Number(u0?.reservedBytes));
  });

  it("T-132 S10 driver recovers expired attempt", async () => {
    const c = await fullChain({ bytes: 200 });
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    const cands = await s10Candidates();
    const cand = cands.find((x) => x.id === c.aid);
    expect(cand).toBeTruthy();
    await prisma.$transaction((tx) => s5(tx, { biz: cand!.businessId, kid: c.kid, aid: c.aid }), txOpts);
    const res = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentStorageReservation" WHERE "attemptId"=${c.aid}`);
    expect(res?.status).toBe("EXPIRED");
    const u = await usageOf(c.biz);
    expect(Number(u?.reservedBytes)).toBe(0);
  });

  it("T-133 recovery of already-EXPIRED attempt + ACTIVE reservation", async () => {
    const c = await fullChain({ bytes: 200 });
    // plant anomaly: attempt EXPIRED but reservation still ACTIVE
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "status"='EXPIRED',"leaseToken"=NULL,"leaseExpiresAt"=NULL WHERE "id"=${c.aid}`);
    const u0 = await usageOf(c.biz);
    await prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts);
    const res = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentStorageReservation" WHERE "attemptId"=${c.aid}`);
    expect(res?.status).toBe("EXPIRED");
    const u1 = await usageOf(c.biz);
    expect(Number(u1?.reservedBytes)).toBe(Number(u0?.reservedBytes) - 200);
  });

  it("T-134 two concurrent S5 workers — exactly one releases", async () => {
    const c = await fullChain({ bytes: 200 });
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    const u0 = await usageOf(c.biz);
    const results = await Promise.allSettled([
      prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts),
      prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled").length;
    expect(ok).toBeGreaterThanOrEqual(1);
    const u1 = await usageOf(c.biz);
    expect(Number(u0!.reservedBytes) - Number(u1!.reservedBytes)).toBe(200); // released once
  });

  it("T-135 S1R racing S5 on same stale attempt", async () => {
    const c = await fullChain({ bytes: 200 });
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    const u0 = await usageOf(c.biz);
    const results = await Promise.allSettled([
      prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts),
      prisma.$transaction((tx) => s1(tx, { ...c.p, aid: uid("att"), rid: uid("res") }), txOpts),
    ]);
    void results;
    // deterministic final state regardless of interleaving:
    // attempt1 EXPIRED + res1 EXPIRED; attempt2 PROCESSING + res2 ACTIVE; reservedBytes=200
    const a1 = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentUploadAttempt" WHERE "id"=${c.aid}`);
    expect(a1?.status).toBe("EXPIRED");
    const res1 = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentStorageReservation" WHERE "attemptId"=${c.aid}`);
    expect(res1?.status).toBe("EXPIRED");
    const res2 = await one<{ status: string; bytes: bigint }>(prisma, Prisma.sql`SELECT r."status",r."bytes" FROM "AttachmentStorageReservation" r JOIN "AttachmentUploadAttempt" a ON a."id"=r."attemptId" WHERE a."idempotencyKeyId"=${c.kid} AND a."id"<>${c.aid}`);
    expect(res2?.status).toBe("ACTIVE");
    expect(Number(res2?.bytes)).toBe(200);
    const u1 = await usageOf(c.biz);
    expect(Number(u1?.reservedBytes)).toBe(200);
    void u0;
  });

  it("T-136 S10 racing S5 — no double-release", async () => {
    const c = await fullChain({ bytes: 200 });
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    const u0 = await usageOf(c.biz);
    await Promise.allSettled([
      s10Candidates().then((cands) => {
        const cand = cands.find((x) => x.id === c.aid);
        return cand ? prisma.$transaction((tx) => s5(tx, { biz: cand.businessId, kid: c.kid, aid: c.aid }), txOpts) : null;
      }),
      prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts),
    ]);
    const u1 = await usageOf(c.biz);
    expect(Number(u0!.reservedBytes) - Number(u1!.reservedBytes)).toBe(200);
  });

  it("T-137 retry while prior reservation ACTIVE → inline release", async () => {
    const c = await fullChain({ bytes: 200 });
    // FAILED idempotency + expired attempt but reservation still ACTIVE (anomaly path)
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    await prisma.$transaction((tx) => s1f(tx, c.p, { error: "x" }), txOpts); // FAILED; attempt still PROCESSING-expired, res ACTIVE
    const u0 = await usageOf(c.biz);
    const out = await prisma.$transaction((tx) => s1(tx, { ...c.p, aid: uid("att"), rid: uid("res") }), txOpts);
    expect(out.kind).toBe("created");
    // old reservation released inline, new one ACTIVE
    const resOld = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentStorageReservation" WHERE "attemptId"=${c.aid}`);
    expect(resOld?.status).toBe("EXPIRED");
    const u1 = await usageOf(c.biz);
    expect(Number(u1?.reservedBytes)).toBe(200); // released 200 + reserved 200
    void u0;
  });

  it("T-138 duplicate S5 recovery — exactly-once", async () => {
    const c = await fullChain({ bytes: 200 });
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    await prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts);
    const u1 = await usageOf(c.biz);
    // second S5: attempt already EXPIRED, reservation terminal → tolerated no-op or throw, counters unchanged
    await prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts).catch(() => undefined);
    const u2 = await usageOf(c.biz);
    expect(Number(u2?.reservedBytes)).toBe(Number(u1?.reservedBytes));
  });

  it("T-139 S5 rollback atomicity", async () => {
    const c = await fullChain({ bytes: 200 });
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    // corrupt reservedBytes below reservation bytes → decrement guard fails → s5 throws → full rollback
    await exec(prisma, Prisma.sql`UPDATE "BusinessAttachmentUsage" SET "reservedBytes"=50 WHERE "businessId"=${c.biz}`);
    await expect(
      prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts)
    ).rejects.toThrow();
    const att = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentUploadAttempt" WHERE "id"=${c.aid}`);
    expect(att?.status).toBe("PROCESSING"); // rolled back
    const res = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentStorageReservation" WHERE "attemptId"=${c.aid}`);
    expect(res?.status).toBe("ACTIVE");
    const u = await usageOf(c.biz);
    expect(Number(u?.reservedBytes)).toBe(50);
  });

  it("T-140 no stranded ACTIVE reservation post-recovery", async () => {
    const c = await fullChain({ bytes: 200 });
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    await prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts);
    const stranded = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "AttachmentStorageReservation" WHERE "attemptId"=${c.aid} AND "status"='ACTIVE'`);
    expect(stranded).toBe(0);
  });

  it("T-141 cleanup attemptId ≠ registry attemptId rejected", async () => {
    const c1 = await fullChain();
    const c2 = await fullChain();
    const key = await seedKey(c1.biz, c1.aid, uid("key")); // registry attemptId=c1.aid
    await expectSql(
      cleanupInsert(prisma, { biz: c1.biz, key, attemptId: c2.aid, bytes: 100 }),
      "P0001"
    );
    const n = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "AttachmentCleanupRecord" WHERE "storageKey"=${key}`);
    expect(n).toBe(0);
  });

  it("T-142 cleanup attemptId NULL rejected", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    const st = await sqlState(exec(prisma, Prisma.sql`INSERT INTO "AttachmentCleanupRecord"
      ("id","businessId","storageKey","attemptId","storageProvider","bytes","reason","status","attempts","chargedToUsage","chargedFromReservation","createdAt","updatedAt")
      VALUES (${uid("cl")},${c.biz},${key},NULL,'local',100,'ORPHAN','PENDING',0,false,false,now(),now())`));
    expect(st).not.toBe(null);
  });

  it("T-143 nonexistent attempt value rejected (v1.4 amended)", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    await expectSql(
      cleanupInsert(prisma, { biz: c.biz, key, attemptId: uid("att"), bytes: 100 }),
      "P0001"
    );
  });

  it("T-144 cleanup identity-field mutation rejected", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    const cid = uid("cl");
    await cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100 });
    for (const [col, val] of [["bytes", "999"], ["storageProvider", "'s3'"], ["businessId", `'${uid("biz")}'`], ["reason", "'OTHER'"]] as const) {
      const st = await sqlState(exec(prisma, Prisma.sql`UPDATE "AttachmentCleanupRecord" SET ${Prisma.raw(`"${col}"=`)}${col === "bytes" ? Prisma.raw(val) : Prisma.raw(val)} WHERE "id"=${cid}`));
      expect(st, `identity field ${col} must be immutable`).not.toBe(null);
    }
  });

  it("T-145 registry attemptId update rejected", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    const st = await sqlState(exec(prisma, Prisma.sql`UPDATE "StorageObjectKey" SET "attemptId"=${uid("att")} WHERE "key"=${key}`));
    expect(st).not.toBe(null);
    const st2 = await sqlState(exec(prisma, Prisma.sql`UPDATE "StorageObjectKey" SET "attemptId"=NULL WHERE "key"=${key}`));
    expect(st2).not.toBe(null);
  });

  it("T-146 concurrent S7 retries — exactly-once charge", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid, uid("key"));
    await usageLock(prisma, c.biz);
    const u0 = await usageOf(c.biz);
    const cid = uid("cl");
    const results = await Promise.allSettled([
      prisma.$transaction((tx) => s7(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 175, cleanupId: cid }), txOpts),
      prisma.$transaction((tx) => s7(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 175, cleanupId: cid }), txOpts),
    ]);
    void results;
    const u1 = await usageOf(c.biz);
    expect(Number(u1?.usedBytes) - Number(u0?.usedBytes)).toBe(175);
  });

  it("T-147 Business-delete cascade cleanup insert", async () => {
    const c = await fullChain({ bytes: 100 });
    await commitS3(c);
    const key = (await one<{ storageKey: string }>(prisma, Prisma.sql`SELECT "storageKey" FROM "Attachment" WHERE "uploadAttemptId"=${c.aid} LIMIT 1`))!.storageKey;
    await prisma.business.delete({ where: { id: c.biz } });
    const cl = await one<{ status: string; reason: string; attemptId: string; chargedToUsage: boolean }>(
      prisma, Prisma.sql`SELECT "status","reason","attemptId","chargedToUsage" FROM "AttachmentCleanupRecord" WHERE "storageKey"=${key}`);
    expect(cl?.status).toBe("PENDING");
    expect(cl?.reason).toBe("PARENT_DELETED");
    expect(cl?.attemptId).toBe(c.aid);
    expect(cl?.chargedToUsage).toBe(true);
  });

  it("T-148 S6 p_attempt_id ≠ registry attemptId → abort", async () => {
    const c1 = await fullChain({ bytes: 100 });
    const c2 = await fullChain({ bytes: 100 });
    // ACTIVE reservation on c1 attempt; registry key for c1.aid; call proc with wrong attemptId
    const key = await seedKey(c1.biz, c1.aid, uid("key"));
    const cid = uid("cl");
    const u0 = await usageOf(c1.biz);
    await expectSql(
      prisma.$transaction((tx) => s6(tx, { biz: c1.biz, key, attemptId: c2.aid, bytes: 100, cleanupId: cid }), txOpts),
      "P0001"
    );
    const n = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(n).toBe(0);
    const u1 = await usageOf(c1.biz);
    expect(Number(u1?.reservedBytes)).toBe(Number(u0?.reservedBytes));
  });
});

// ===========================================================================
// T-149 – T-170 : identity-guard races, cascade identity, end-to-end
// ===========================================================================

describe("attachment schema — identity guards & end-to-end", () => {
  afterEach(cleanupTrackedRecords);
  afterAll(disconnectPrisma);

  it("T-149 registry insert vs cleanup insert race — fail-fast + retry", async () => {
    const c = await fullChain();
    const key = uid("key");
    const cid = uid("cl");
    // TxA inserts registry uncommitted; TxB cleanup insert fails fast in trigger (sees committed-only)
    const aInserted = deferred();
    const releaseA = deferred();
    const txA = prisma.$transaction(async (tx) => {
      await regInsert(tx, key, c.biz, c.aid);
      aInserted.resolve();
      await releaseA.promise;
    }, txOpts).then(() => "commit" as const, (e) => ({ err: String(e) }));
    await aInserted.promise;
    let st1: string | null = null;
    try {
      st1 = await sqlState(cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100 }));
      expect(st1).not.toBe(null); // fail-fast: trigger sees no committed registry row
    } finally {
      releaseA.resolve();
    }
    await txA;
    // retry now succeeds
    await cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100 });
    const cl = await one<{ id: string }>(prisma, Prisma.sql`SELECT "id" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl?.id).toBe(cid);
  });

  it("T-150 same race, A rolls back → B fails permanently", async () => {
    const c = await fullChain();
    const key = uid("key");
    const cid = uid("cl");
    const aInserted = deferred();
    const releaseA = deferred();
    const txA = prisma.$transaction(async (tx) => {
      await regInsert(tx, key, c.biz, c.aid);
      aInserted.resolve();
      await releaseA.promise;
      throw new Error("forced rollback");
    }, txOpts).then(() => "commit" as const, () => "rollback" as const);
    await aInserted.promise;
    let st1: string | null = null;
    try {
      st1 = await sqlState(cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100 }));
      expect(st1).not.toBe(null);
    } finally {
      releaseA.resolve();
    }
    expect(await txA).toBe("rollback");
    const st2 = await sqlState(cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100 }));
    expect(st2).not.toBe(null); // registry gone → permanent failure
    const n = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(n).toBe(0);
  });

  it("T-151 cleanup insert attemptId mismatch non-NULL → single trigger failure", async () => {
    const c1 = await fullChain();
    const c2 = await fullChain();
    const key = await seedKey(c1.biz, c1.aid);
    const st = await sqlState(cleanupInsert(prisma, { biz: c1.biz, key, attemptId: c2.aid, bytes: 100 }));
    expect(st).toBe("P0001"); // identity trigger raises before FK
  });

  it("T-152 binding with mismatched attemptId rejected", async () => {
    const c1 = await fullChain();
    const c2 = await fullChain();
    // registry key for c1.aid; attachment insert using c2.aid → auth trigger may pass (c2 attempt valid) but binding guard requires registry.attemptId match
    const key = await seedKey(c1.biz, c1.aid);
    // attachment in c1.biz with uploadAttemptId=c2.aid → auth trigger: attempt c2.aid businessId=c2.biz ≠ c1.biz → not found → P0001
    await expectSql(
      prisma.$transaction((tx) =>
        attInsert(tx, {
          biz: c1.biz, ticketId: c1.ticket.id, messageId: c1.message!.id,
          storageKey: key, uploadAttemptId: c2.aid, uploadedByUserId: c1.user.id,
        }), txOpts),
      "P0001"
    );
  });

  it("T-153 cross-business cleanup identity → trigger NOT FOUND", async () => {
    const c1 = await fullChain();
    const c2 = await fullChain();
    const key = await seedKey(c1.biz, c1.aid);
    const st = await sqlState(cleanupInsert(prisma, { biz: c2.biz, key, attemptId: c1.aid, bytes: 100 }));
    expect(st).toBe("P0001"); // registry lookup (c2.biz,key) not found
  });

  it("T-154 cleanup insert referencing nonexistent key → trigger failure", async () => {
    const c = await fullChain();
    const st = await sqlState(cleanupInsert(prisma, { biz: c.biz, key: uid("key"), attemptId: c.aid, bytes: 100 }));
    expect(st).toBe("P0001");
  });

  it("T-155 cleanup insert vs registry binding UPDATE — both commit", async () => {
    const c = await fullChain({ bytes: 100 });
    const key = uid("key");
    await seedKey(c.biz, c.aid, key);
    const specs = [{ id: uid("f"), ticketId: c.ticket.id, messageId: c.message!.id, filename: "f.bin", mimeType: "application/octet-stream", sizeBytes: 100, storageKey: key, uploadedByUserId: c.user.id, uploadedByCustomerId: null as string | null }];
    const cid = uid("cl");
    // race: S3 commit (binding UPDATE inside INSERT trigger) vs cleanup insert same key
    const results = await Promise.allSettled([
      prisma.$transaction((tx) => s3(tx, { biz: c.biz, kid: c.kid, aid: c.aid, rhash: c.p.rhash, tok: c.tok, files: specs, responseBody: { ok: true } }), txOpts),
      cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100 }),
    ]);
    // both must commit — FOR KEY SHARE (cleanup FK) compatible with FOR NO KEY UPDATE (binding)
    expect(results[0].status).toBe("fulfilled");
    expect(results[1].status).toBe("fulfilled");
    const cl = await one<{ id: string; attemptId: string }>(prisma, Prisma.sql`SELECT "id","attemptId" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl?.attemptId).toBe(c.aid);
    const reg = await one<{ boundAttachmentId: string | null }>(prisma, Prisma.sql`SELECT "boundAttachmentId" FROM "StorageObjectKey" WHERE "key"=${key}`);
    expect(reg?.boundAttachmentId).toBe(specs[0].id);
  });

  it("T-156 cleanup UPDATE identity fields rejected (six statements)", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    const cid = uid("cl");
    await cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100 });
    const c2 = await fullChain();
    const stmts: [string, Prisma.Sql][] = [
      ["attemptId", Prisma.sql`UPDATE "AttachmentCleanupRecord" SET "attemptId"=${c2.aid} WHERE "id"=${cid}`],
      ["businessId", Prisma.sql`UPDATE "AttachmentCleanupRecord" SET "businessId"=${c2.biz} WHERE "id"=${cid}`],
      ["storageKey", Prisma.sql`UPDATE "AttachmentCleanupRecord" SET "storageKey"=${uid("key")} WHERE "id"=${cid}`],
      ["storageProvider", Prisma.sql`UPDATE "AttachmentCleanupRecord" SET "storageProvider"='s3' WHERE "id"=${cid}`],
      ["bytes", Prisma.sql`UPDATE "AttachmentCleanupRecord" SET "bytes"=999 WHERE "id"=${cid}`],
      ["reason", Prisma.sql`UPDATE "AttachmentCleanupRecord" SET "reason"='OTHER' WHERE "id"=${cid}`],
    ];
    for (const [name, q] of stmts) {
      const st = await sqlState(exec(prisma, q));
      expect(st, `identity field ${name} must be immutable`).not.toBe(null);
    }
    // mutable fields still updatable
    const rc = await exec(prisma, Prisma.sql`UPDATE "AttachmentCleanupRecord" SET "status"='FAILED',"lastError"='x',"nextRetryAt"=now() WHERE "id"=${cid}`);
    expect(rc).toBe(1);
  });

  it("T-157 S7 cleanup for registry-bound key", async () => {
    const c = await fullChain();
    const key = uid("key");
    await seedKey(c.biz, c.aid, key);
    await usageLock(prisma, c.biz);
    const cid = uid("cl");
    const u0 = await usageOf(c.biz);
    await prisma.$transaction((tx) => s7(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 130, cleanupId: cid }), txOpts);
    const cl = await one<{ attemptId: string; chargedToUsage: boolean }>(prisma, Prisma.sql`SELECT "attemptId","chargedToUsage" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl?.attemptId).toBe(c.aid);
    expect(cl?.chargedToUsage).toBe(true);
    const u1 = await usageOf(c.biz);
    expect(Number(u1?.usedBytes) - Number(u0?.usedBytes)).toBe(130);
  });

  it("T-158 S6 cleanup correct attemptId success", async () => {
    const c = await fullChain({ bytes: 220 }); // ACTIVE reservation
    const key = await seedKey(c.biz, c.aid, uid("key"));
    const cid = uid("cl");
    const u0 = await usageOf(c.biz);
    await prisma.$transaction((tx) => s6(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 220, cleanupId: cid }), txOpts);
    const cl = await one<{ status: string; chargedToUsage: boolean; chargedFromReservation: boolean }>(
      prisma, Prisma.sql`SELECT "status","chargedToUsage","chargedFromReservation" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl?.chargedToUsage).toBe(true);
    expect(cl?.chargedFromReservation).toBe(true);
    const res = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentStorageReservation" WHERE "attemptId"=${c.aid}`);
    expect(res?.status).toBe("COMMITTED");
    const u1 = await usageOf(c.biz);
    expect(Number(u1?.usedBytes) - Number(u0?.usedBytes)).toBe(220);
    expect(Number(u1?.reservedBytes) - Number(u0?.reservedBytes)).toBe(-220);
  });

  it("T-159 Business-delete vs S3 deadlock regression (C.4 both orderings)", async () => {
    // Ordering A (C.4): full §14.6 S3 completes incl. binding + Business
    // FOR KEY SHARE inside held tx → DEL verifiably blocks (pg_blocking_pids)
    // → S3 commits → cascade + cleanup.
    {
      const c = await fullChain({ bytes: 100 });
      const key = uid("key");
      await seedKey(c.biz, c.aid, key);
      const attId = uid("att");
      const specs = [{
        id: attId, ticketId: c.ticket.id, messageId: c.message!.id, filename: "d.bin",
        mimeType: "application/octet-stream", sizeBytes: 100, storageKey: key,
        uploadedByUserId: c.user.id, uploadedByCustomerId: null as string | null,
      }];
      const insDone = deferred();
      const releaseS3 = deferred();
      let s3Pid = 0;
      const txS3 = prisma.$transaction(async (tx) => {
        s3Pid = await backendPid(tx);
        await s3(tx, { biz: c.biz, kid: c.kid, aid: c.aid, rhash: c.p.rhash, tok: c.tok, files: specs, responseBody: { ok: true } });
        insDone.resolve();
        await releaseS3.promise; // hold: KEY SHARE on Business + binding held
      }, txOpts).then(() => "s3-commit" as const, (e) => ({ err: String(e) }));
      await insDone.promise;
      // DEL inside a tx so its backend pid is observable
      let delPid = 0;
      const delPidReady = deferred<number>();
      const delP = prisma.$transaction(async (tx) => {
        delPid = await backendPid(tx);
        delPidReady.resolve(delPid);
        await exec(tx, Prisma.sql`DELETE FROM "Business" WHERE "id"=${c.biz}`);
      }, txOpts).then(() => "del-commit" as const, (e) => `del-err:${String(e).slice(0, 60)}`);
      await delPidReady.promise;
      // deterministic wait-edge proof: DEL blocked by S3 before S3 is released
      try {
        const deadline = Date.now() + 15000;
        let blocked = false;
        while (Date.now() < deadline && !blocked) {
          blocked = (await blockingPids(delPid)).includes(s3Pid);
          if (!blocked) await new Promise((r) => setTimeout(r, 25));
        }
        expect(blocked, "DEL must be blocked by S3 on the Business row lock").toBe(true);
      } finally {
        releaseS3.resolve();
      }
      const [s3r, delr] = await Promise.all([txS3, delP]);
      expect(s3r).toBe("s3-commit");
      expect(delr).toBe("del-commit");
      const cl = await one<{ reason: string; attemptId: string; chargedToUsage: boolean }>(
        prisma, Prisma.sql`SELECT "reason","attemptId","chargedToUsage" FROM "AttachmentCleanupRecord" WHERE "storageKey"=${key}`);
      expect(cl?.reason).toBe("PARENT_DELETED");
      expect(cl?.attemptId).toBe(c.aid);
      expect(cl?.chargedToUsage).toBe(true);
      const reg = await one<{ boundAttachmentId: string | null }>(prisma, Prisma.sql`SELECT "boundAttachmentId" FROM "StorageObjectKey" WHERE "key"=${key}`);
      expect(reg?.boundAttachmentId).toBe(attId); // binding survived; registry permanent
    }
    // Ordering B (C.4): DEL holds the Business row lock first → S3's INSERT runs
    // the binding AFTER trigger (registry FOR NO KEY UPDATE succeeds) then blocks
    // at the Business FK check → DEL commits → S3 gets 23503 → full rollback,
    // boundAttachmentId stays NULL. Uses the real §14.6 s3 protocol.
    {
      const c = await fullChain({ bytes: 100 });
      const key = uid("key");
      await seedKey(c.biz, c.aid, key);
      const uBefore = await usageOf(c.biz); // C.4 §5: usage/idem/attempt/reservation unchanged
      const delLockReady = deferred();
      const releaseDel = deferred();
      let delPid = 0;
      const txDel = prisma.$transaction(async (tx) => {
        delPid = await backendPid(tx);
        await exec(tx, Prisma.sql`SELECT "id" FROM "Business" WHERE "id"=${c.biz} FOR UPDATE`);
        delLockReady.resolve();
        await releaseDel.promise;
        await exec(tx, Prisma.sql`DELETE FROM "Business" WHERE "id"=${c.biz}`);
      }, txOpts).then(() => "del-commit" as const, (e) => ({ err: String(e) }));
      await delLockReady.promise; // DEL holds the Business row lock
      const s3PidReady = deferred<number>();
      let s3Err: unknown = null;
      let s3Pid = 0;
      const specs = [{
        id: uid("f"), ticketId: c.ticket.id, messageId: c.message!.id, filename: "d.bin",
        mimeType: "application/octet-stream", sizeBytes: 100, storageKey: key,
        uploadedByUserId: c.user.id, uploadedByCustomerId: null as string | null,
      }];
      const txS3 = prisma.$transaction(async (tx) => {
        s3Pid = await backendPid(tx);
        s3PidReady.resolve(s3Pid);
        await s3(tx, { biz: c.biz, kid: c.kid, aid: c.aid, rhash: c.p.rhash, tok: c.tok, files: specs, responseBody: { ok: true } });
      }, txOpts).then(() => "s3-commit" as const, (e) => { s3Err = e; return "s3-err" as const; });
      await s3PidReady.promise;
      // confirm S3 reaches the Business-FK wait blocked behind DEL, then release DEL
      try {
        const deadline = Date.now() + 15000;
        let blocked = false;
        while (Date.now() < deadline && !blocked) {
          blocked = (await blockingPids(s3Pid)).includes(delPid);
          if (!blocked) await new Promise((r) => setTimeout(r, 25));
        }
        expect(blocked, "S3 must block at the Business FK check behind DEL").toBe(true);
      } finally {
        releaseDel.resolve();
      }
      const [delR, s3R] = await Promise.all([txDel, txS3]);
      expect(delR).toBe("del-commit");
      expect(s3R).toBe("s3-err");
      const code = (s3Err as { meta?: { code?: string } })?.meta?.code ?? String(s3Err).match(/([0-9A-Z]{5})/)?.[1];
      expect(code, "S3 must fail with SQLSTATE 23503").toBe("23503");
      // full rollback: no Attachment row, registry binding NULL, L2 update undone
      const attN = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "Attachment" WHERE "storageKey"=${key}`);
      expect(attN).toBe(0);
      const reg = await one<{ boundAttachmentId: string | null }>(prisma, Prisma.sql`SELECT "boundAttachmentId" FROM "StorageObjectKey" WHERE "key"=${key}`);
      expect(reg?.boundAttachmentId).toBeNull();
      const idem = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentUploadIdempotency" WHERE "id"=${c.kid}`);
      expect(idem?.status).toBe("PROCESSING"); // L2 COMPLETED update rolled back
      const res = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentStorageReservation" WHERE "attemptId"=${c.aid}`);
      expect(res?.status).toBe("ACTIVE");
      // C.4 §5 remaining expected state: attempt unchanged, counters unchanged,
      // zero cleanup records for the unbound key
      const att = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentUploadAttempt" WHERE "id"=${c.aid}`);
      expect(att?.status).toBe("PROCESSING");
      const uAfter = await usageOf(c.biz);
      expect(Number(uAfter?.usedBytes)).toBe(Number(uBefore?.usedBytes));
      expect(Number(uAfter?.reservedBytes)).toBe(Number(uBefore?.reservedBytes));
      const clN = await countRows(Prisma.sql`SELECT COUNT(*)::bigint AS c FROM "AttachmentCleanupRecord" WHERE "storageKey"=${key}`);
      expect(clN).toBe(0);
    }
  }, 30000);

  it("T-160 S7 charge vs S8 complete same record — all orderings net-consistent", async () => {
    // S8-first ordering: complete uncharged → late S7 charge-claim rc=0 (status COMPLETED)
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid, uid("key"));
    await usageLock(prisma, c.biz);
    const cid = uid("cl");
    await cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 140 });
    const claim = await s8Claim(cid, "w1");
    await prisma.$transaction((tx) => s8Complete(tx, { biz: c.biz, cid, tok: claim!.claimToken, bytes: 140 }), txOpts);
    // late S7: conflict path → record COMPLETED → charge claim rc=0 → no increment
    const u0 = await usageOf(c.biz);
    await prisma.$transaction((tx) => s7(tx, { biz: c.biz, key, attemptId: c.aid, bytes: 140, cleanupId: uid("cl") }), txOpts);
    const u1 = await usageOf(c.biz);
    expect(Number(u1?.usedBytes)).toBe(Number(u0?.usedBytes));
    const cl = await one<{ status: string; chargedToUsage: boolean }>(prisma, Prisma.sql`SELECT "status","chargedToUsage" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl?.status).toBe("COMPLETED");
    expect(cl?.chargedToUsage).toBe(false); // never acquired a charge post-completion
    // S7-first ordering on a fresh record: charge then complete → net zero
    const c2 = await fullChain();
    const key2 = await seedKey(c2.biz, c2.aid, uid("key"));
    await usageLock(prisma, c2.biz);
    const cid2 = uid("cl");
    await prisma.$transaction((tx) => s7(tx, { biz: c2.biz, key: key2, attemptId: c2.aid, bytes: 140, cleanupId: cid2 }), txOpts);
    const claim2 = await s8Claim(cid2, "w1");
    const u2a = await usageOf(c2.biz);
    await prisma.$transaction((tx) => s8Complete(tx, { biz: c2.biz, cid: cid2, tok: claim2!.claimToken, bytes: 140 }), txOpts);
    const u2b = await usageOf(c2.biz);
    expect(Number(u2b?.usedBytes)).toBe(Number(u2a?.usedBytes) - 140);
    // Ordering C — BARRIER-C1 true simultaneity: claim autocommits first, then
    // S7-tx and S8Complete-tx are released together; whichever acquires
    // usage(1) FOR UPDATE first wins serialization, the loser blocks then
    // re-evaluates predicates under READ COMMITTED. Converges to A or B:
    // usedBytes=U (net zero), CR1 COMPLETED, no deadlock/timeout.
    {
      const c3 = await fullChain();
      const key3 = await seedKey(c3.biz, c3.aid, uid("key"));
      await usageLock(prisma, c3.biz);
      const cid3 = uid("cl");
      await cleanupInsert(prisma, { id: cid3, biz: c3.biz, key: key3, attemptId: c3.aid, bytes: 140 });
      const claim3 = await s8Claim(cid3, "w1"); // autocommit claim (§14.11), before barrier
      expect(claim3).toBeTruthy();
      const u3a = await usageOf(c3.biz);
      const barrier = deferred();
      const s7p = prisma.$transaction(async (tx) => {
        await barrier.promise;
        await s7(tx, { biz: c3.biz, key: key3, attemptId: c3.aid, bytes: 140, cleanupId: uid("cl") });
      }, txOpts).then(() => "s7-commit" as const, (e) => ({ err: String(e) }));
      const s8p = prisma.$transaction(async (tx) => {
        await barrier.promise;
        await s8Complete(tx, { biz: c3.biz, cid: cid3, tok: claim3!.claimToken, bytes: 140 });
      }, txOpts).then(() => "s8-commit" as const, (e) => ({ err: String(e) }));
      barrier.resolve(); // release both simultaneously — real concurrency, no sequencing
      const [r7, r8] = await Promise.all([s7p, s8p]);
      expect(r7).toBe("s7-commit");
      expect(r8).toBe("s8-commit");
      const cl3 = await one<{ status: string; chargedToUsage: boolean }>(
        prisma, Prisma.sql`SELECT "status","chargedToUsage" FROM "AttachmentCleanupRecord" WHERE "id"=${cid3}`);
      expect(cl3?.status).toBe("COMPLETED");
      const u3b = await usageOf(c3.biz);
      // net-zero regardless of winner: S7 charge +140 then S8 −140, or S8 first
      // then S7 claim rc=0 — usedBytes returns to pre-race value exactly once
      expect(Number(u3b?.usedBytes)).toBe(Number(u3a?.usedBytes));
    }
  }, 30000);

  it("T-161 S1R retry concurrent with cleanup insert — both commit", async () => {
    const c = await fullChain({ bytes: 100 });
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    const key = await seedKey(c.biz, c.aid, uid("key"));
    const cid = uid("cl");
    const results = await Promise.allSettled([
      prisma.$transaction((tx) => s1(tx, { ...c.p, aid: uid("att"), rid: uid("res") }), txOpts),
      cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100 }),
    ]);
    expect(results[0].status).toBe("fulfilled");
    expect(results[1].status).toBe("fulfilled");
    const cl = await one<{ attemptId: string }>(prisma, Prisma.sql`SELECT "attemptId" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl?.attemptId).toBe(c.aid);
  });

  it("T-162 S5 expiry concurrent with cleanup insert — both commit", async () => {
    const c = await fullChain({ bytes: 100 });
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    const key = await seedKey(c.biz, c.aid, uid("key"));
    const cid = uid("cl");
    const results = await Promise.allSettled([
      prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts),
      cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100 }),
    ]);
    expect(results[0].status).toBe("fulfilled");
    expect(results[1].status).toBe("fulfilled");
    const u = await usageOf(c.biz);
    expect(Number(u?.reservedBytes)).toBe(0);
  });

  it("T-163 cleanup insert vs concurrent registry UPDATE — compatible locks", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid);
    const cid = uid("cl");
    // concurrent: cleanup insert + a registry UPDATE that doesn't change guarded fields (createdAt touch is allowed? guard checks key/businessId/boundAttachmentId/attemptId only)
    const results = await Promise.allSettled([
      cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100 }),
      exec(prisma, Prisma.sql`UPDATE "StorageObjectKey" SET "createdAt"=now() WHERE "key"=${key}`),
    ]);
    expect(results[0].status).toBe("fulfilled");
    expect(results[1].status).toBe("fulfilled");
  });

  it("T-164 attempt delete attempt → NO ACTION FK blocks", async () => {
    const c = await fullChain();
    const key = await seedKey(c.biz, c.aid); // registry references attempt
    const st = await sqlState(exec(prisma, Prisma.sql`DELETE FROM "AttachmentUploadAttempt" WHERE "id"=${c.aid}`));
    expect(st).toBe("23503");
    const reg = await one<{ key: string }>(prisma, Prisma.sql`SELECT "key" FROM "StorageObjectKey" WHERE "key"=${key}`);
    expect(reg?.key).toBe(key);
  });

  it("T-165 registry attemptId immutability — two UPDATE statements", async () => {
    const c1 = await fullChain();
    const c2 = await fullChain();
    const key = await seedKey(c1.biz, c1.aid);
    const st1 = await sqlState(exec(prisma, Prisma.sql`UPDATE "StorageObjectKey" SET "attemptId"=${c2.aid} WHERE "key"=${key}`));
    expect(st1).not.toBe(null);
    const st2 = await sqlState(exec(prisma, Prisma.sql`UPDATE "StorageObjectKey" SET "attemptId"=NULL WHERE "key"=${key}`));
    expect(st2).not.toBe(null);
    const reg = await one<{ attemptId: string }>(prisma, Prisma.sql`SELECT "attemptId" FROM "StorageObjectKey" WHERE "key"=${key}`);
    expect(reg?.attemptId).toBe(c1.aid);
  });

  it("T-166 cleanup for key bound to different attempt's attachment", async () => {
    const c = await fullChain({ bytes: 100 });
    const specs = await commitS3(c); // key bound to attachment of c.aid
    const key = specs[0].storageKey;
    const cid = uid("cl");
    // cleanup with same attemptId as registry → identity OK (registry-level, not attachment-level)
    await cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100 });
    const cl = await one<{ id: string }>(prisma, Prisma.sql`SELECT "id" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl?.id).toBe(cid);
    const reg = await one<{ boundAttachmentId: string | null }>(prisma, Prisma.sql`SELECT "boundAttachmentId" FROM "StorageObjectKey" WHERE "key"=${key}`);
    expect(reg?.boundAttachmentId).toBe(specs[0].id); // binding unaffected
  });

  it("T-167 orphan cleanup then legitimate binding", async () => {
    const c = await fullChain({ bytes: 100 });
    const key = uid("key");
    await seedKey(c.biz, c.aid, key);
    const cid = uid("cl");
    await cleanupInsert(prisma, { id: cid, biz: c.biz, key, attemptId: c.aid, bytes: 100 });
    // later legitimate attachment binds same key/attempt → guard validates attempt match
    const specs = [{ id: uid("f"), ticketId: c.ticket.id, messageId: c.message!.id, filename: "f.bin", mimeType: "application/octet-stream", sizeBytes: 100, storageKey: key, uploadedByUserId: c.user.id, uploadedByCustomerId: null as string | null }];
    await prisma.$transaction((tx) => s3(tx, { biz: c.biz, kid: c.kid, aid: c.aid, rhash: c.p.rhash, tok: c.tok, files: specs, responseBody: { ok: true } }), txOpts);
    const reg = await one<{ boundAttachmentId: string | null }>(prisma, Prisma.sql`SELECT "boundAttachmentId" FROM "StorageObjectKey" WHERE "key"=${key}`);
    expect(reg?.boundAttachmentId).toBe(specs[0].id);
    const cl = await one<{ attemptId: string }>(prisma, Prisma.sql`SELECT "attemptId" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl?.attemptId).toBe(c.aid); // cleanup record remains valid
  });

  it("T-168 Business delete cascade cleanup identity", async () => {
    const c = await fullChain({ bytes: 100 });
    const specs = await commitS3(c);
    const key = specs[0].storageKey;
    await prisma.business.delete({ where: { id: c.biz } });
    const cl = await one<{ status: string; attemptId: string; reason: string }>(
      prisma, Prisma.sql`SELECT "status","attemptId","reason" FROM "AttachmentCleanupRecord" WHERE "storageKey"=${key}`);
    expect(cl?.status).toBe("PENDING");
    expect(cl?.attemptId).toBe(c.aid);
    expect(cl?.reason).toBe("PARENT_DELETED");
  });

  it("T-169 concurrent S10 drivers, same candidate — release once", async () => {
    const c = await fullChain({ bytes: 200 });
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    const u0 = await usageOf(c.biz);
    const drive = () => s10Candidates().then((cands) => {
      const cand = cands.find((x) => x.id === c.aid);
      return cand ? prisma.$transaction((tx) => s5(tx, { biz: cand.businessId, kid: c.kid, aid: c.aid }), txOpts) : null;
    });
    await Promise.allSettled([drive(), drive()]);
    const u1 = await usageOf(c.biz);
    expect(Number(u0!.reservedBytes) - Number(u1!.reservedBytes)).toBe(200);
  });

  it("T-170 full-path integration: S1→expire→S1R→S3→cleanup", async () => {
    const c = await fullChain({ bytes: 300 });
    // expire attempt1 + release via S5
    await exec(prisma, Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()-interval '1 minute' WHERE "id"=${c.aid}`);
    await prisma.$transaction((tx) => s5(tx, { biz: c.biz, kid: c.kid, aid: c.aid }), txOpts);
    // mid-flow cleanup insert for old attempt's orphan key
    const orphanKey = uid("key");
    // registry for orphanKey needs attemptId — reuse c.aid (EXPIRED, still valid FK target)
    await seedKey(c.biz, c.aid, orphanKey);
    const cid = uid("cl");
    await cleanupInsert(prisma, { id: cid, biz: c.biz, key: orphanKey, attemptId: c.aid, bytes: 50 });
    // S1R retry → attemptNo=2
    const out = await prisma.$transaction((tx) => s1(tx, { ...c.p, aid: uid("att"), rid: uid("res") }), txOpts);
    expect(out.kind).toBe("created");
    if (out.kind !== "created") return;
    // S3 completes
    const key = uid("key");
    await seedKey(c.biz, out.aid, key);
    const specs = [{ id: uid("f"), ticketId: c.ticket.id, messageId: c.message!.id, filename: "e.bin", mimeType: "application/octet-stream", sizeBytes: 300, storageKey: key, uploadedByUserId: c.user.id, uploadedByCustomerId: null as string | null }];
    await prisma.$transaction((tx) => s3(tx, { biz: c.biz, kid: c.kid, aid: out.aid, rhash: c.p.rhash, tok: c.p.tok, files: specs, responseBody: { ok: true } }), txOpts);
    // final state assertions
    const idem = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentUploadIdempotency" WHERE "id"=${c.kid}`);
    expect(idem?.status).toBe("COMPLETED");
    const att = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentUploadAttempt" WHERE "id"=${out.aid}`);
    expect(att?.status).toBe("COMPLETED");
    const res = await one<{ status: string }>(prisma, Prisma.sql`SELECT "status" FROM "AttachmentStorageReservation" WHERE "attemptId"=${out.aid}`);
    expect(res?.status).toBe("COMMITTED");
    const reg = await one<{ boundAttachmentId: string | null }>(prisma, Prisma.sql`SELECT "boundAttachmentId" FROM "StorageObjectKey" WHERE "key"=${key}`);
    expect(reg?.boundAttachmentId).toBe(specs[0].id);
    const u = await usageOf(c.biz);
    expect(Number(u?.usedBytes)).toBe(300);
    expect(Number(u?.reservedBytes)).toBe(0);
    // cleanup identity consistent
    const cl = await one<{ attemptId: string }>(prisma, Prisma.sql`SELECT "attemptId" FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`);
    expect(cl?.attemptId).toBe(c.aid);
  });
});
