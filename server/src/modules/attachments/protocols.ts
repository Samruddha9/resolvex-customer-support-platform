/**
 * Stage 6D.4 — 6D.2 v1.10 §14 transaction/procedure protocols.
 *
 * Every function executes the accepted SQL semantics verbatim inside the
 * caller's transaction (or autocommit where the spec requires it). Lock
 * ordering, predicates, rc-assertions and exactly-once guards are preserved
 * exactly — no semantic alteration, no new states, no schema change.
 *
 * Implementation form: parameterized raw SQL via Prisma `$queryRaw` /
 * `$executeRaw`, matching the Appendix A/B execution convention.
 */

import { randomInt } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";

export type Db = Prisma.TransactionClient | typeof prisma;

const LEASE = "10 minutes";
const IDEM_TTL = "24 hours";

/** Cuid-shaped id (grammar ^c[a-z0-9]{20,32}$) for raw-SQL inserts. */
export function newCuid(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  let s = "c";
  for (let i = 0; i < 24; i++) s += alphabet[randomInt(36)];
  return s;
}

export class UploadProtocolError extends Error {
  constructor(
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "UploadProtocolError";
  }
}

const fail = (code: string, msg: string): never => {
  throw new UploadProtocolError(code, msg);
};

const rows = <T = Record<string, unknown>>(db: Db, q: Prisma.Sql) =>
  db.$queryRaw<T[]>(q);
const one = async <T = Record<string, unknown>>(db: Db, q: Prisma.Sql) =>
  (await rows<T>(db, q))[0] as T | undefined;
const exec = (db: Db, q: Prisma.Sql) => db.$executeRaw(q);

// ---------------------------------------------------------------------------
// Shared parameter shapes
// ---------------------------------------------------------------------------

export interface IdemParams {
  biz: string;
  akey: string; // 'STAFF:<userId>' | 'CUSTOMER:<customerId>'
  auid: string | null; // actorUserId
  acid: string | null; // actorCustomerId
  ptype: "MESSAGE" | "INTERNAL_NOTE";
  pid: string;
  khash: string; // sha256 hex of raw idempotency key
}

export interface AttemptParams extends IdemParams {
  rhash: string; // D72 request fingerprint
  bytes: number; // reservation bytes = Σ validated file sizes
  quotaLimit: bigint; // effective quota (OI-1 resolution)
  tok: string; // leaseToken (fencing)
  aid: string; // new attempt id
  rid: string; // new reservation id
}

export type S1Result =
  | { kind: "created"; kid: string; aid: string; rid: string; attemptNo: number }
  | { kind: "replay"; responseBody: unknown }
  | { kind: "inprogress" };

// ---------------------------------------------------------------------------
// §14.2 S1 — attempt + reservation creation (fresh identity)
// ---------------------------------------------------------------------------

async function usageLock(db: Db, biz: string) {
  await exec(
    db,
    Prisma.sql`INSERT INTO "BusinessAttachmentUsage" ("businessId","usedBytes","reservedBytes","updatedAt")
      VALUES (${biz},0,0,now()) ON CONFLICT ("businessId") DO NOTHING`
  );
  const u = await one<{ usedBytes: bigint; reservedBytes: bigint }>(
    db,
    Prisma.sql`SELECT "usedBytes","reservedBytes" FROM "BusinessAttachmentUsage"
      WHERE "businessId"=${biz} FOR UPDATE`
  );
  if (!u) fail("USAGE_LOCK_FAILED", "usage row missing after upsert");
  return u!;
}

const idemInsert = (db: Db, p: IdemParams, kid: string, status: string, responseBody?: unknown) =>
  exec(
    db,
    Prisma.sql`INSERT INTO "AttachmentUploadIdempotency"
      ("id","businessId","actorKey","actorUserId","actorCustomerId","parentType","parentId","keyHash","status","responseBody","expiresAt","createdAt","updatedAt")
      VALUES (${kid},${p.biz},${p.akey},${p.auid},${p.acid},${p.ptype}::"AttachmentParentType",${p.pid},${p.khash},${status}::"AttachmentUploadStatus",${responseBody === undefined ? null : JSON.stringify(responseBody)}::jsonb,now()+${IDEM_TTL}::interval,now(),now())
      ON CONFLICT ("businessId","actorKey","parentType","parentId","keyHash") DO NOTHING`
  );

const idemSelectForUpdate = (db: Db, p: IdemParams) =>
  one<{ id: string; status: string; expiresAt: Date; responseBody: unknown }>(
    db,
    Prisma.sql`SELECT "id","status","expiresAt","responseBody" FROM "AttachmentUploadIdempotency"
      WHERE "businessId"=${p.biz} AND "actorKey"=${p.akey} AND "parentType"=${p.ptype}::"AttachmentParentType"
        AND "parentId"=${p.pid} AND "keyHash"=${p.khash} FOR UPDATE`
  );

const procAttemptsForUpdate = (db: Db, kid: string) =>
  rows<{ id: string; leaseExpiresAt: Date | null; live: boolean | null }>(
    db,
    Prisma.sql`SELECT "id","leaseExpiresAt",("leaseExpiresAt">now()) AS "live" FROM "AttachmentUploadAttempt"
      WHERE "idempotencyKeyId"=${kid} AND "status"='PROCESSING' FOR UPDATE`
  );

const isLive = (a: { live: boolean | null }) => a.live === true;

// ---------------------------------------------------------------------------
// §14.3 S1R — new attempt on existing identity (retry)
// ---------------------------------------------------------------------------

async function s1r(
  db: Db,
  p: AttemptParams & { kid: string }
): Promise<S1Result> {
  const idem = await one<{ id: string; status: string }>(
    db,
    Prisma.sql`SELECT "id","status","expiresAt" FROM "AttachmentUploadIdempotency"
      WHERE "businessId"=${p.biz} AND "actorKey"=${p.akey} AND "parentType"=${p.ptype}::"AttachmentParentType"
        AND "parentId"=${p.pid} AND "keyHash"=${p.khash} FOR UPDATE`
  );
  if (!idem) fail("IDEM_MISSING", "s1r: idempotency row missing");
  const kid = idem!.id;
  if (idem!.status === "COMPLETED") {
    const full = await one<{ responseBody: unknown }>(
      db,
      Prisma.sql`SELECT "responseBody" FROM "AttachmentUploadIdempotency" WHERE "id"=${kid}`
    );
    return { kind: "replay", responseBody: full?.responseBody ?? null };
  }
  // R1: lock all PROCESSING attempts; live ⇒ in-progress (rollback via throw)
  const procs = await procAttemptsForUpdate(db, kid);
  if (procs.some(isLive)) return { kind: "inprogress" };
  // R2: expire stale PROCESSING attempts
  await exec(
    db,
    Prisma.sql`UPDATE "AttachmentUploadAttempt"
      SET "status"='EXPIRED',"leaseToken"=NULL,"updatedAt"=now()
      WHERE "idempotencyKeyId"=${kid} AND "status"='PROCESSING' AND "leaseExpiresAt"<=now()`
  );
  // R2b: release reservations of ALL this identity's dead attempts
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
    if (rc !== 1) fail("RESERVATION_RELEASE_UNDERFLOW", "s1r: reservation release underflow");
  }
  // R2c: hard invariant — no ACTIVE reservation may remain
  const active = await one<{ count: bigint }>(
    db,
    Prisma.sql`SELECT COUNT(*)::bigint AS count FROM "AttachmentStorageReservation" r
      JOIN "AttachmentUploadAttempt" a ON a."id"=r."attemptId"
      WHERE a."idempotencyKeyId"=${kid} AND r."status"='ACTIVE'`
  );
  if (Number(active?.count ?? 0) !== 0) {
    fail("ACTIVE_RESERVATION_REMAINS", "s1r: ACTIVE reservation remains");
  }
  // R3: atomically restore idempotency to PROCESSING
  const r3 = await exec(
    db,
    Prisma.sql`UPDATE "AttachmentUploadIdempotency"
      SET "status"='PROCESSING',"responseBody"=NULL,"updatedAt"=now()
      WHERE "id"=${kid} AND "status"<>'COMPLETED'`
  );
  if (r3 !== 1) fail("IDEM_RESTORE_FAILED", "s1r: idempotency restore failed");
  const anoRow = await one<{ next: number }>(
    db,
    Prisma.sql`SELECT COALESCE(MAX("attemptNo"),0)+1 AS next FROM "AttachmentUploadAttempt"
      WHERE "idempotencyKeyId"=${kid}`
  );
  const attemptNo = Number(anoRow?.next ?? 1);
  await exec(
    db,
    Prisma.sql`INSERT INTO "AttachmentUploadAttempt"
      ("id","idempotencyKeyId","businessId","attemptNo","status","requestHash","leaseToken","leaseExpiresAt","createdAt","updatedAt")
      VALUES (${p.aid},${kid},${p.biz},${attemptNo},'PROCESSING',${p.rhash},${p.tok},now()+${LEASE}::interval,now(),now())`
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
      WHERE "businessId"=${p.biz} AND "usedBytes"+"reservedBytes"+${p.bytes} <= ${p.quotaLimit}`
  );
  if (q !== 1) {
    // §14.3 [RC 1]: quota rc=0 ⇒ ROLLBACK the whole retry tx (restored
    // idempotency, expired attempts, released reservations, new attempt +
    // reservation all roll back) → caller runs S1F per §14.4.
    fail("QUOTA_EXCEEDED", "s1r: combined quota exceeded");
  }
  return { kind: "created", kid, aid: p.aid, rid: p.rid, attemptNo };
}

/**
 * §14.2/§14.3 S1+S1R unified entry — fresh identity creates attemptNo=1;
 * existing identity routes through §14.3 retry semantics.
 * Runs inside ONE caller-supplied transaction. Quota failure throws
 * UploadProtocolError("QUOTA_EXCEEDED") so the whole transaction rolls
 * back; the caller then runs S1F per §14.4.
 */
async function s1Internal(db: Db, p: AttemptParams & { kid: string }): Promise<S1Result> {
  const insRc = await idemInsert(db, p, p.kid, "PROCESSING");
  const idem = await idemSelectForUpdate(db, p);
  if (!idem) fail("IDEM_MISSING", "s1: idempotency row missing");
  if (insRc === 0) {
    // Conflict path — existing identity
    if (idem!.status === "COMPLETED") {
      return { kind: "replay", responseBody: idem!.responseBody ?? null };
    }
    if (idem!.status === "PROCESSING") {
      const procs = await procAttemptsForUpdate(db, idem!.id);
      if (procs.some(isLive)) return { kind: "inprogress" };
    }
    return s1r(db, { ...p, kid: idem!.id });
  }
  // Fresh identity — attemptNo=1
  await exec(
    db,
    Prisma.sql`INSERT INTO "AttachmentUploadAttempt"
      ("id","idempotencyKeyId","businessId","attemptNo","status","requestHash","leaseToken","leaseExpiresAt","createdAt","updatedAt")
      VALUES (${p.aid},${idem!.id},${p.biz},1,'PROCESSING',${p.rhash},${p.tok},now()+${LEASE}::interval,now(),now())`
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
      WHERE "businessId"=${p.biz} AND "usedBytes"+"reservedBytes"+${p.bytes} <= ${p.quotaLimit}`
  );
  if (q !== 1) {
    // §14.2: rc=0 ⇒ combined quota exceeded ⇒ ROLLBACK → caller runs S1F
    fail("QUOTA_EXCEEDED", "s1: combined quota exceeded");
  }
  return { kind: "created", kid: idem!.id, aid: p.aid, rid: p.rid, attemptNo: 1 };
}

/**
 * Public S1 entry — generates the idempotency row id internally.
 * Quota failure throws UploadProtocolError("QUOTA_EXCEEDED") so the whole
 * transaction rolls back; the caller then runs S1F per §14.4.
 */
export async function runS1(db: Db, p: AttemptParams): Promise<S1Result> {
  await usageLock(db, p.biz);
  return s1Internal(db, { ...p, kid: newCuid() });
}

// ---------------------------------------------------------------------------
// §14.4 S1F — failure recording (no live attempt only)
// ---------------------------------------------------------------------------

export type S1FResult =
  | { kind: "failed"; kid: string }
  | { kind: "noop-live" }
  | { kind: "noop-completed" };

export async function s1f(
  db: Db,
  p: IdemParams,
  responseBody: unknown
): Promise<S1FResult> {
  const kid = newCuid();
  await idemInsert(db, { ...p }, kid, "FAILED", responseBody);
  const idem = await one<{ id: string; status: string }>(
    db,
    Prisma.sql`SELECT "id","status" FROM "AttachmentUploadIdempotency"
      WHERE "businessId"=${p.biz} AND "actorKey"=${p.akey} AND "parentType"=${p.ptype}::"AttachmentParentType"
        AND "parentId"=${p.pid} AND "keyHash"=${p.khash} FOR UPDATE`
  );
  if (!idem) fail("IDEM_MISSING", "s1f: idempotency row missing");
  if (idem!.status === "COMPLETED") return { kind: "noop-completed" };
  const liveRows = await procAttemptsForUpdate(db, idem!.id);
  if (liveRows.some(isLive)) return { kind: "noop-live" };
  const rc = await exec(
    db,
    Prisma.sql`UPDATE "AttachmentUploadIdempotency"
      SET "status"='FAILED',"responseBody"=${JSON.stringify(responseBody)}::jsonb,"updatedAt"=now()
      WHERE "id"=${idem!.id} AND "status"<>'COMPLETED'`
  );
  if (rc !== 1) return { kind: "noop-completed" };
  return { kind: "failed", kid: idem!.id };
}

// ---------------------------------------------------------------------------
// §14.5 S2 — key allocation (autocommit ONLY — caller MUST NOT wrap in tx)
// ---------------------------------------------------------------------------

export async function s2(
  biz: string,
  key: string,
  attemptId: string
): Promise<{ ok: boolean }> {
  await exec(
    prisma,
    Prisma.sql`INSERT INTO "StorageObjectKey" ("key","businessId","attemptId","createdAt")
      VALUES (${key},${biz},${attemptId},now()) ON CONFLICT ("key") DO NOTHING`
  );
  const reg = await one<{ businessId: string; attemptId: string; boundAttachmentId: string | null }>(
    prisma,
    Prisma.sql`SELECT "businessId","attemptId","boundAttachmentId" FROM "StorageObjectKey" WHERE "key"=${key}`
  );
  if (
    !reg ||
    reg.businessId !== biz ||
    reg.attemptId !== attemptId ||
    reg.boundAttachmentId !== null
  ) {
    return { ok: false };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// §14.6 S3 — successful attachment commit (multi-file batch)
// ---------------------------------------------------------------------------

export interface S3File {
  id: string;
  ticketId: string;
  messageId: string | null;
  internalNoteId: string | null;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  storageKey: string;
  uploadedByUserId: string | null;
  uploadedByCustomerId: string | null;
}

/**
 * S3 commit. Caller supplies the responseBody (stored on idempotency +
 * attempt) and optional in-transaction audit inserts (Q5: QUARANTINED
 * events are written inside this same transaction by the caller via the
 * `extra` hook BEFORE commit).
 */
export async function s3(
  db: Db,
  p: {
    biz: string;
    kid: string;
    aid: string;
    rhash: string;
    tok: string;
    files: S3File[];
    responseBody: unknown;
    /** Optional hook run after batch verification, before COMMIT — used to
     *  insert QUARANTINED audit rows atomically (Q5 binding interpretation). */
    beforeCommit?: (tx: Db) => Promise<void>;
  }
): Promise<void> {
  await usageLock(db, p.biz);
  const idem = await one<{ id: string; status: string }>(
    db,
    Prisma.sql`SELECT "id","status","expiresAt" FROM "AttachmentUploadIdempotency"
      WHERE "id"=${p.kid} AND "businessId"=${p.biz} FOR UPDATE`
  );
  if (!idem || idem.status !== "PROCESSING") {
    fail("S3_IDEM_NOT_PROCESSING", "s3: idempotency not PROCESSING");
  }
  const att = await one<{
    id: string; status: string; leaseToken: string | null;
    leaseExpiresAt: Date | null; leaseLive: boolean | null;
    idempotencyKeyId: string; requestHash: string;
  }>(
    db,
    Prisma.sql`SELECT "id","status","leaseToken","leaseExpiresAt",("leaseExpiresAt">now()) AS "leaseLive","idempotencyKeyId","requestHash"
      FROM "AttachmentUploadAttempt" WHERE "id"=${p.aid} AND "businessId"=${p.biz} FOR UPDATE`
  );
  if (!att) fail("S3_ATTEMPT_MISSING", "s3: attempt missing");
  if (
    att!.status !== "PROCESSING" ||
    att!.leaseToken !== p.tok ||
    att!.leaseLive !== true ||
    att!.idempotencyKeyId !== p.kid ||
    att!.requestHash !== p.rhash
  ) {
    fail("S3_ATTEMPT_FENCE", "s3: attempt verification failed");
  }
  const res = await one<{ id: string; status: string; bytes: bigint }>(
    db,
    Prisma.sql`SELECT "id","status","bytes" FROM "AttachmentStorageReservation"
      WHERE "attemptId"=${p.aid} AND "businessId"=${p.biz} FOR UPDATE`
  );
  if (!res || res.status !== "ACTIVE") {
    fail("S3_RESERVATION_NOT_ACTIVE", "s3: reservation not ACTIVE");
  }
  const rbody = JSON.stringify(p.responseBody);
  const rc1 = await exec(
    db,
    Prisma.sql`UPDATE "AttachmentUploadIdempotency"
      SET "status"='COMPLETED',"responseBody"=${rbody}::jsonb,"updatedAt"=now()
      WHERE "id"=${p.kid} AND "status"='PROCESSING'`
  );
  if (rc1 !== 1) fail("S3_IDEM_GUARD", "s3: idempotency completion guard failed");
  const filesJson = JSON.stringify(p.files);
  const insN = await exec(
    db,
    Prisma.sql`INSERT INTO "Attachment"
      ("id","businessId","ticketId","messageId","internalNoteId","filename","mimeType","sizeBytes","storageKey","storageProvider","uploadAttemptId","uploadedByUserId","uploadedByCustomerId","createdAt","updatedAt")
      SELECT f."id",${p.biz},f."ticketId",f."messageId",f."internalNoteId",f."filename",f."mimeType",f."sizeBytes",f."storageKey",'local',${p.aid},f."uploadedByUserId",f."uploadedByCustomerId",now(),now()
        FROM jsonb_to_recordset(${filesJson}::jsonb) AS f("id" text,"ticketId" text,"messageId" text,"internalNoteId" text,"filename" text,"mimeType" text,"sizeBytes" int,"storageKey" text,"uploadedByUserId" text,"uploadedByCustomerId" text)`
  );
  if (insN !== p.files.length) fail("S3_BATCH_COUNT", "s3: batch insert count mismatch");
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
  if (
    Number(cntAll?.c) !== p.files.length ||
    Number(cntMatch?.c) !== p.files.length ||
    sumBytes !== Number(res!.bytes)
  ) {
    fail(
      "S3_BATCH_VERIFY",
      `s3: batch verification failed all=${cntAll?.c} match=${cntMatch?.c} sum=${sumBytes} res=${res!.bytes}`
    );
  }
  // Q5: QUARANTINED audit rows are inserted inside this transaction.
  if (p.beforeCommit) await p.beforeCommit(db);
  const rcRes = await exec(
    db,
    Prisma.sql`UPDATE "AttachmentStorageReservation" SET "status"='COMMITTED',"updatedAt"=now()
      WHERE "id"=${res!.id} AND "status"='ACTIVE'`
  );
  if (rcRes !== 1) fail("S3_RESERVATION_COMMIT", "s3: reservation commit failed");
  const rcUsage = await exec(
    db,
    Prisma.sql`UPDATE "BusinessAttachmentUsage"
      SET "reservedBytes"="reservedBytes"-${sumBytes},"usedBytes"="usedBytes"+${sumBytes},"updatedAt"=now()
      WHERE "businessId"=${p.biz} AND "reservedBytes">=${sumBytes}`
  );
  if (rcUsage !== 1) fail("S3_USAGE_MOVE", "s3: usage counter move failed");
  const attDone = await rows<{ id: string }>(
    db,
    Prisma.sql`UPDATE "AttachmentUploadAttempt"
      SET "status"='COMPLETED',"responseBody"=${rbody}::jsonb,"leaseToken"=NULL,"leaseExpiresAt"=NULL,"updatedAt"=now()
      WHERE "id"=${p.aid} AND "status"='PROCESSING' AND "leaseToken"=${p.tok} AND "leaseExpiresAt">now()
      RETURNING "id"`
  );
  if (attDone.length !== 1) fail("S3_ATTEMPT_FENCE", "s3: attempt completion fence failed");
}

// ---------------------------------------------------------------------------
// §14.7 S4 — release before physical write (live lease)
// ---------------------------------------------------------------------------

export async function s4(
  db: Db,
  p: { biz: string; kid: string; aid: string; rid: string; tok: string; bytes: number; responseBody?: unknown }
): Promise<void> {
  await usageLock(db, p.biz);
  const rcIdem = await exec(
    db,
    Prisma.sql`UPDATE "AttachmentUploadIdempotency" SET "status"='FAILED',"responseBody"=${JSON.stringify(p.responseBody ?? { error: "release" })}::jsonb,"updatedAt"=now()
      WHERE "id"=${p.kid} AND "businessId"=${p.biz}`
  );
  if (rcIdem !== 1) fail("S4_IDEM", "s4: idempotency update failed");
  const att = await one<{ id: string; status: string; leaseToken: string | null; leaseExpiresAt: Date | null; leaseLive: boolean | null }>(
    db,
    Prisma.sql`SELECT "id","status","leaseToken","leaseExpiresAt",("leaseExpiresAt">now()) AS "leaseLive" FROM "AttachmentUploadAttempt"
      WHERE "id"=${p.aid} AND "businessId"=${p.biz} FOR UPDATE`
  );
  if (!att) fail("S4_ATTEMPT_MISSING", "s4: attempt missing");
  if (
    att!.status !== "PROCESSING" ||
    att!.leaseToken !== p.tok ||
    att!.leaseLive !== true
  ) {
    fail("S4_ATTEMPT_FENCE", "s4: attempt fence failed");
  }
  const rcRes = await exec(
    db,
    Prisma.sql`UPDATE "AttachmentStorageReservation" SET "status"='RELEASED',"updatedAt"=now()
      WHERE "id"=${p.rid} AND "status"='ACTIVE'`
  );
  if (rcRes !== 1) fail("S4_RESERVATION", "s4: reservation release failed");
  const rcUsage = await exec(
    db,
    Prisma.sql`UPDATE "BusinessAttachmentUsage" SET "reservedBytes"="reservedBytes"-${p.bytes},"updatedAt"=now()
      WHERE "businessId"=${p.biz} AND "reservedBytes">=${p.bytes}`
  );
  if (rcUsage !== 1) fail("S4_USAGE", "s4: usage decrement failed");
  const done = await rows<{ id: string }>(
    db,
    Prisma.sql`UPDATE "AttachmentUploadAttempt"
      SET "status"='FAILED',"leaseToken"=NULL,"leaseExpiresAt"=NULL,"updatedAt"=now()
      WHERE "id"=${p.aid} AND "status"='PROCESSING' AND "leaseToken"=${p.tok} AND "leaseExpiresAt">now()
      RETURNING "id"`
  );
  if (done.length !== 1) fail("S4_ATTEMPT_FENCE", "s4: attempt fence update failed");
}

// ---------------------------------------------------------------------------
// §14.8 S5 — expiry release, physical file absent
// ---------------------------------------------------------------------------

export async function s5(
  db: Db,
  p: { biz: string; kid: string; aid: string }
): Promise<{ released: boolean }> {
  await usageLock(db, p.biz);
  const idem = await one<{ id: string; status: string }>(
    db,
    Prisma.sql`SELECT "id","status","expiresAt" FROM "AttachmentUploadIdempotency"
      WHERE "id"=${p.kid} AND "businessId"=${p.biz} FOR UPDATE`
  );
  if (!idem) fail("S5_IDEM_MISSING", "s5: idempotency missing");
  const att = await one<{ id: string; status: string; expirable: boolean | null }>(
    db,
    Prisma.sql`SELECT "id","status","leaseToken","leaseExpiresAt",
      ("status"='EXPIRED' OR ("status"='PROCESSING' AND "leaseExpiresAt" IS NOT NULL AND "leaseExpiresAt"<=now())) AS "expirable"
      FROM "AttachmentUploadAttempt" WHERE "id"=${p.aid} AND "businessId"=${p.biz} FOR UPDATE`
  );
  if (!att) fail("S5_ATTEMPT_MISSING", "s5: attempt missing");
  if (att!.expirable !== true) {
    fail("S5_NOT_EXPIRABLE", "s5: attempt not in expirable state");
  }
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
    if (rc1 !== 1) fail("S5_RESERVATION", "s5: reservation expire failed");
    const rc2 = await exec(
      db,
      Prisma.sql`UPDATE "BusinessAttachmentUsage" SET "reservedBytes"="reservedBytes"-${res.bytes},"updatedAt"=now()
        WHERE "businessId"=${p.biz} AND "reservedBytes">=${res.bytes}`
    );
    if (rc2 !== 1) fail("S5_USAGE", "s5: usage decrement failed");
    return { released: true };
  }
  return { released: false };
}

// ---------------------------------------------------------------------------
// §14.16 S-R — lease renewal (atomic)
// ---------------------------------------------------------------------------

export async function sr(db: Db, p: { biz: string; aid: string; tok: string }): Promise<void> {
  const att = await one<{ id: string; status: string; leaseToken: string | null; leaseExpiresAt: Date | null }>(
    db,
    Prisma.sql`SELECT "id","status","leaseToken","leaseExpiresAt" FROM "AttachmentUploadAttempt"
      WHERE "id"=${p.aid} AND "businessId"=${p.biz} FOR UPDATE`
  );
  if (!att) fail("SR_ATTEMPT_MISSING", "sr: attempt missing");
  if (att!.status !== "PROCESSING" || att!.leaseToken !== p.tok) {
    fail("SR_FENCE", "sr: fence failed");
  }
  const done = await rows<{ id: string }>(
    db,
    Prisma.sql`UPDATE "AttachmentUploadAttempt" SET "leaseExpiresAt"=now()+${LEASE}::interval,"updatedAt"=now()
      WHERE "id"=${p.aid} AND "status"='PROCESSING' AND "leaseToken"=${p.tok} AND "leaseExpiresAt">now()
      RETURNING "id"`
  );
  if (done.length !== 1) fail("SR_RENEW", "sr: renewal update failed");
  const rcRes = await exec(
    db,
    Prisma.sql`UPDATE "AttachmentStorageReservation" SET "leaseExpiresAt"=now()+${LEASE}::interval,"updatedAt"=now()
      WHERE "attemptId"=${p.aid} AND "status"='ACTIVE'`
  );
  if (rcRes !== 1) fail("SR_RESERVATION", "sr: reservation renewal failed");
}

// ---------------------------------------------------------------------------
// §14.9 S6 — resolvex_orphan_charge (App. B procedure)
// ---------------------------------------------------------------------------

export async function s6(
  db: Db,
  p: { biz: string; key: string; attemptId: string; provider?: string; bytes: number; cleanupId: string }
): Promise<void> {
  await rows(
    db,
    Prisma.sql`SELECT COUNT(*)::int AS n FROM (SELECT resolvex_orphan_charge(${p.biz},${p.key},${p.attemptId},${p.provider ?? "local"},${p.bytes},${p.cleanupId}) AS v) s`
  );
}

// ---------------------------------------------------------------------------
// §14.10 S7 — orphan charge, no reservation (manual equivalent)
// ---------------------------------------------------------------------------

export async function s7(
  db: Db,
  p: { biz: string; key: string; attemptId: string; provider?: string; bytes: number; cleanupId: string }
): Promise<{ charged: boolean }> {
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
    const ex = await one<{
      id: string; businessId: string; attemptId: string; storageProvider: string;
      bytes: bigint; chargedToUsage: boolean; chargedFromReservation: boolean; reason: string;
    }>(
      db,
      Prisma.sql`SELECT "id","businessId","attemptId","storageProvider","bytes","chargedToUsage","chargedFromReservation","reason"
        FROM "AttachmentCleanupRecord" WHERE "storageKey"=${p.key} FOR UPDATE`
    );
    if (!ex) fail("S7_RECORD_VANISHED", "s7: cleanup record vanished");
    const match =
      ex!.businessId === p.biz &&
      ex!.attemptId === p.attemptId &&
      ex!.storageProvider === (p.provider ?? "local") &&
      Number(ex!.bytes) === p.bytes;
    if (!match) {
      fail("S7_IDENTITY_MISMATCH", "s7: cleanup identity mismatch — anomaly");
    }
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
    if (rc !== 1) fail("S7_USAGE", "s7: usage increment failed");
    return { charged: true };
  }
  return { charged: false };
}

/**
 * Uncharged durable cleanup record (§15.2 "pre-charge orphan record") —
 * used for staging-only residue whose bytes were never charged to usage
 * (reservation released by S4/S5). Identity fields identical to §14.10;
 * charge flags remain at schema defaults (false) — physical deletion is
 * the 6D.5 claim chain's concern (Q4).
 */
export async function createUnchargedCleanupRecord(
  db: Db,
  p: { biz: string; key: string; attemptId: string; provider?: string; bytes: bigint }
): Promise<void> {
  await exec(
    db,
    Prisma.sql`INSERT INTO "AttachmentCleanupRecord"
      ("id","businessId","storageKey","attemptId","storageProvider","bytes","reason","status","attempts","chargedToUsage","chargedFromReservation","createdAt","updatedAt")
      VALUES (${newCuid()},${p.biz},${p.key},${p.attemptId},${p.provider ?? "local"},${p.bytes},'ORPHAN','PENDING',0,false,false,now(),now())
      ON CONFLICT ("storageKey") DO NOTHING`
  );
}

// ---------------------------------------------------------------------------
// Orphan-charge dispatch (Q3): S6 preferred when attempt/key linkage exists
// and the reservation byte-consistency predicate permits; S7 is the manual
// equivalent. Each protocol runs in its OWN transaction — a raised S6
// assertion aborts its transaction, so S7 must never share it.
// ---------------------------------------------------------------------------

export interface OrphanChargeParams {
  biz: string;
  key: string;
  attemptId: string;
  provider?: string;
  /** p_bytes — actual physical size from StorageService.stat() (NR-12). */
  bytes: number;
  cleanupId: string;
}

/**
 * Narrow classifier for the ONE expected S6 failure that permits S7
 * fallback: the procedure's reservation byte-consistency assertion
 * (`reservation bytes % != accounted bytes %`, migration App. B). A PL/pgSQL
 * RAISE inside $queryRaw surfaces as PrismaClientKnownRequestError P2010.
 * Every other error (connection, constraint, programming, identity
 * mismatch) propagates — no broad catch-and-fallback.
 */
export function isOrphanChargeByteMismatch(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError &&
    err.code === "P2010" &&
    typeof err.message === "string" &&
    err.message.includes("reservation bytes") &&
    err.message.includes("accounted bytes")
  );
}

/**
 * Charge an orphaned quarantine object and create its durable cleanup
 * record. `reservationBytes` is the attempt reservation's bytes (null when
 * no reservation row exists). S6 is attempted only when the bytes are
 * consistent (single-file batches); the verified byte-mismatch assertion
 * is the only failure that falls through to S7.
 */
export async function chargeOrphan(
  p: OrphanChargeParams,
  reservationBytes: number | null
): Promise<void> {
  const useS6 = reservationBytes !== null && reservationBytes === p.bytes;
  if (useS6) {
    try {
      await prisma.$transaction((tx) => s6(tx, p));
      return;
    } catch (e) {
      if (!isOrphanChargeByteMismatch(e)) throw e;
      // Verified byte-consistency assertion → S7 manual equivalent (Q3).
    }
  }
  await prisma.$transaction((tx) => s7(tx, p));
}

// ---------------------------------------------------------------------------
// §14.13 S10 — expiry sweep driver (lock-free candidate scan)
// ---------------------------------------------------------------------------

export interface S10Candidate {
  id: string;
  businessId: string;
  idempotencyKeyId: string;
  set: "A" | "B";
}

export async function s10Candidates(): Promise<S10Candidate[]> {
  const a = await rows<{ id: string; businessId: string; idempotencyKeyId: string }>(
    prisma,
    Prisma.sql`SELECT a."id", a."businessId", a."idempotencyKeyId"
      FROM "AttachmentUploadAttempt" a
      WHERE a."status"='PROCESSING' AND a."leaseExpiresAt"<=now()`
  );
  const b = await rows<{ id: string; businessId: string; idempotencyKeyId: string }>(
    prisma,
    Prisma.sql`SELECT a."id", a."businessId", a."idempotencyKeyId"
      FROM "AttachmentUploadAttempt" a
      JOIN "AttachmentStorageReservation" r ON r."attemptId"=a."id"
      WHERE a."status"='EXPIRED' AND r."status"='ACTIVE'`
  );
  const seen = new Set<string>();
  const out: S10Candidate[] = [];
  for (const r of [...a.map((x) => ({ ...x, set: "A" as const })), ...b.map((x) => ({ ...x, set: "B" as const }))]) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    out.push(r);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Stage 6D.5 §8.1 — S8 cleanup-record claim chain (production port)
//
// Verbatim port of the DB-verified helpers in
// tests/integration/attachment-schema.test.ts (§14.11). Claim is AUTOCOMMIT
// per contract; renew/complete/fail run inside the caller's transaction.
// ---------------------------------------------------------------------------

export interface S8Claim {
  claimToken: string;
  leaseExpiresAt: Date;
}

/** §8.1 S8 claim — PENDING|FAILED due, or RETRYING with expired lease. */
export async function s8Claim(cid: string, worker: string): Promise<S8Claim | null> {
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

/** §8.1 S8 renew — live-claim lease extension; rc=1 required. */
export async function s8Renew(db: Db, p: { cid: string; tok: string }): Promise<boolean> {
  const rc = await exec(
    db,
    Prisma.sql`UPDATE "AttachmentCleanupRecord"
      SET "leaseExpiresAt"=now()+interval '5 minutes',"updatedAt"=now()
      WHERE "id"=${p.cid} AND "status"='RETRYING' AND "claimToken"=${p.tok} AND "leaseExpiresAt">now()`
  );
  return rc === 1;
}

/**
 * §8.1/§14.11 S8 complete — fenced RETRYING→COMPLETED then guarded
 * usedBytes decrement iff chargedToUsage; decRc=0 + charged ⇒
 * ACCOUNTING_UNDERFLOW marker (§14.11 verbatim).
 */
export async function s8Complete(
  db: Db,
  p: { biz: string; cid: string; tok: string; bytes: number }
): Promise<{ kind: "completed"; decremented: boolean }> {
  await usageLock(db, p.biz);
  const rc = await exec(
    db,
    Prisma.sql`UPDATE "AttachmentCleanupRecord"
      SET "status"='COMPLETED',"completedAt"=now(),"claimToken"=NULL,"leaseExpiresAt"=NULL,"updatedAt"=now()
      WHERE "id"=${p.cid} AND "status"='RETRYING' AND "claimToken"=${p.tok} AND "leaseExpiresAt">now()`
  );
  if (rc !== 1) fail("S8_COMPLETE_FENCE", "s8: completion fence failed");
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
  return { kind: "completed", decremented: decRc === 1 };
}

/**
 * §8.1/§14.11 S8 fail — fenced RETRYING→FAILED, attempts+1,
 * nextRetryAt backoff (caller supplies §14.0 backoff; default 30 s as in
 * the verified helper), permanent ⇒ nextRetryAt=NULL,lastError='PERMANENT'.
 * Returns affected-row count (0 ⇒ fence lost).
 */
export async function s8Fail(
  db: Db,
  p: { cid: string; tok: string; err: string; backoffSec?: number; permanent?: boolean }
): Promise<number> {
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

// ---------------------------------------------------------------------------
// Stage 6D.5 §8.2 — S9R reconciliation (verbatim port of §14.12 helper)
// ---------------------------------------------------------------------------

export type S9RResult = { kind: "reconciled" } | { kind: "underflow-persists" };

export async function s9r(
  db: Db,
  p: { biz: string; cid: string; bytes: number; backoffSec?: number }
): Promise<S9RResult> {
  await usageLock(db, p.biz);
  const claimRc = await exec(
    db,
    Prisma.sql`UPDATE "AttachmentCleanupRecord"
      SET "lastError"='RECONCILING',"updatedAt"=now()
      WHERE "id"=${p.cid} AND "lastError"='ACCOUNTING_UNDERFLOW'`
  );
  if (claimRc !== 1) fail("S9R_CLAIM", "s9r: reconciliation claim failed");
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
    return { kind: "reconciled" };
  }
  await exec(
    db,
    Prisma.sql`UPDATE "AttachmentCleanupRecord"
      SET "lastError"='ACCOUNTING_UNDERFLOW',"nextRetryAt"=now()+(${p.backoffSec ?? 30} || ' seconds')::interval,"updatedAt"=now()
      WHERE "id"=${p.cid} AND "lastError"='RECONCILING'`
  );
  return { kind: "underflow-persists" };
}
