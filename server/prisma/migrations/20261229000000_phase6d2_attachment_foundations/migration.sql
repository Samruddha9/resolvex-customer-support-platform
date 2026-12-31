-- ===== 1. ENUMS =====
CREATE TYPE "AttachmentScanStatus" AS ENUM ('PENDING','SCANNING','CLEAN','INFECTED','ERROR');
CREATE TYPE "AttachmentStorageStatus" AS ENUM ('QUARANTINED','PROMOTION_PENDING','CLEAN','DELETE_PENDING','DELETED','RECONCILIATION_REQUIRED');
CREATE TYPE "AttachmentReservationStatus" AS ENUM ('ACTIVE','COMMITTED','RELEASED','EXPIRED');
CREATE TYPE "AttachmentCleanupStatus" AS ENUM ('PENDING','RETRYING','COMPLETED','FAILED');
CREATE TYPE "AttachmentUploadStatus" AS ENUM ('PROCESSING','COMPLETED','FAILED');
CREATE TYPE "AttachmentAttemptStatus" AS ENUM ('PROCESSING','COMPLETED','FAILED','EXPIRED','SUPERSEDED');
CREATE TYPE "AttachmentParentType" AS ENUM ('MESSAGE','INTERNAL_NOTE');
CREATE TYPE "WorkerHeartbeatStatus" AS ENUM ('ALIVE','STALE','STOPPED');

-- ===== 2. AUDIT ENUM — 13 values (download events owner-gated, §24) =====
ALTER TYPE "AuditAction" ADD VALUE 'ATTACHMENT_UPLOAD_REQUESTED';
ALTER TYPE "AuditAction" ADD VALUE 'ATTACHMENT_UPLOAD_ACCEPTED';
ALTER TYPE "AuditAction" ADD VALUE 'ATTACHMENT_UPLOAD_REJECTED';
ALTER TYPE "AuditAction" ADD VALUE 'ATTACHMENT_SCAN_STARTED';
ALTER TYPE "AuditAction" ADD VALUE 'ATTACHMENT_SCAN_PASSED';
ALTER TYPE "AuditAction" ADD VALUE 'ATTACHMENT_SCAN_FAILED';
ALTER TYPE "AuditAction" ADD VALUE 'ATTACHMENT_SCAN_RETRY_REQUESTED';
ALTER TYPE "AuditAction" ADD VALUE 'ATTACHMENT_SCAN_INFECTED';
ALTER TYPE "AuditAction" ADD VALUE 'ATTACHMENT_DELETION_REQUESTED';
ALTER TYPE "AuditAction" ADD VALUE 'ATTACHMENT_DELETED';
ALTER TYPE "AuditAction" ADD VALUE 'ATTACHMENT_CLEANUP_FAILED';
ALTER TYPE "AuditAction" ADD VALUE 'ATTACHMENT_CLEANUP_RETRIED';
ALTER TYPE "AuditAction" ADD VALUE 'ATTACHMENT_QUARANTINED';

-- ===== 3. SUPPORTING UNIQUES =====
ALTER TABLE "Ticket" ADD CONSTRAINT "Ticket_businessId_id_key" UNIQUE ("businessId","id");
ALTER TABLE "Message" ADD CONSTRAINT "Message_ticketId_id_key" UNIQUE ("ticketId","id");
ALTER TABLE "InternalNote" ADD CONSTRAINT "InternalNote_businessId_ticketId_id_key" UNIQUE ("businessId","ticketId","id");
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_businessId_id_key" UNIQUE ("businessId","id");

-- ===== 4. TABLES =====
CREATE TABLE "StorageObjectKey" (
    "key" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,          -- v1.4 B2: NOT NULL, immutable from INSERT
    "boundAttachmentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StorageObjectKey_pkey" PRIMARY KEY ("key")
);
CREATE UNIQUE INDEX "StorageObjectKey_businessId_key_key" ON "StorageObjectKey"("businessId","key");
CREATE UNIQUE INDEX "StorageObjectKey_businessId_key_attemptId_key" ON "StorageObjectKey"("businessId","key","attemptId");  -- v1.3 B2: FK #12 target
CREATE INDEX "StorageObjectKey_attemptId_idx" ON "StorageObjectKey"("attemptId");

CREATE TABLE "AttachmentUploadIdempotency" (
    "id" TEXT NOT NULL, "businessId" TEXT NOT NULL, "actorKey" TEXT NOT NULL,
    "actorUserId" TEXT, "actorCustomerId" TEXT,
    "parentType" "AttachmentParentType" NOT NULL, "parentId" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "status" "AttachmentUploadStatus" NOT NULL DEFAULT 'PROCESSING',
    "responseBody" JSONB,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AttachmentUploadIdempotency_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AttachmentUploadIdempotency_businessId_id_key" ON "AttachmentUploadIdempotency"("businessId","id");
CREATE UNIQUE INDEX "AttachmentUploadIdempotency_businessId_actorKey_parentType_parentId_keyHash_key"
  ON "AttachmentUploadIdempotency"("businessId","actorKey","parentType","parentId","keyHash");
CREATE INDEX "AttachmentUploadIdempotency_expiresAt_idx" ON "AttachmentUploadIdempotency"("expiresAt");

CREATE TABLE "AttachmentUploadAttempt" (
    "id" TEXT NOT NULL, "idempotencyKeyId" TEXT NOT NULL, "businessId" TEXT NOT NULL,
    "attemptNo" INTEGER NOT NULL,
    "status" "AttachmentAttemptStatus" NOT NULL DEFAULT 'PROCESSING',
    "requestHash" TEXT NOT NULL, "responseBody" JSONB,
    "leaseToken" TEXT, "leaseExpiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AttachmentUploadAttempt_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AttachmentUploadAttempt_businessId_id_key" ON "AttachmentUploadAttempt"("businessId","id");
CREATE UNIQUE INDEX "AttachmentUploadAttempt_idempotencyKeyId_attemptNo_key" ON "AttachmentUploadAttempt"("idempotencyKeyId","attemptNo");
CREATE INDEX "AttachmentUploadAttempt_idempotencyKeyId_status_idx" ON "AttachmentUploadAttempt"("idempotencyKeyId","status");
CREATE INDEX "AttachmentUploadAttempt_status_leaseExpiresAt_idx" ON "AttachmentUploadAttempt"("status","leaseExpiresAt");
CREATE UNIQUE INDEX "AttachmentUploadAttempt_one_live" ON "AttachmentUploadAttempt"("idempotencyKeyId") WHERE "status"='PROCESSING';

CREATE TABLE "AttachmentStorageReservation" (
    "id" TEXT NOT NULL, "attemptId" TEXT NOT NULL, "businessId" TEXT NOT NULL,
    "bytes" BIGINT NOT NULL,
    "status" "AttachmentReservationStatus" NOT NULL DEFAULT 'ACTIVE',
    "leaseExpiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AttachmentStorageReservation_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AttachmentStorageReservation_attemptId_key" ON "AttachmentStorageReservation"("attemptId");
CREATE INDEX "AttachmentStorageReservation_businessId_status_idx" ON "AttachmentStorageReservation"("businessId","status");
CREATE INDEX "AttachmentStorageReservation_status_leaseExpiresAt_idx" ON "AttachmentStorageReservation"("status","leaseExpiresAt");

CREATE TABLE "BusinessAttachmentUsage" (
    "businessId" TEXT NOT NULL,
    "usedBytes" BIGINT NOT NULL DEFAULT 0,
    "reservedBytes" BIGINT NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "BusinessAttachmentUsage_pkey" PRIMARY KEY ("businessId")
);

CREATE TABLE "AttachmentCleanupRecord" (
    "id" TEXT NOT NULL, "businessId" TEXT NOT NULL, "storageKey" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,          -- v1.4 B2: NOT NULL — must equal registry.attemptId
    "storageProvider" TEXT NOT NULL DEFAULT 'local',
    "bytes" BIGINT NOT NULL, "reason" TEXT NOT NULL,
    "status" "AttachmentCleanupStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "chargedToUsage" BOOLEAN NOT NULL DEFAULT false,
    "chargedFromReservation" BOOLEAN NOT NULL DEFAULT false,
    "claimedBy" TEXT, "claimToken" TEXT, "leaseExpiresAt" TIMESTAMP(3),
    "lastError" TEXT, "nextRetryAt" TIMESTAMP(3), "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AttachmentCleanupRecord_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AttachmentCleanupRecord_storageKey_key" ON "AttachmentCleanupRecord"("storageKey");
CREATE UNIQUE INDEX "AttachmentCleanupRecord_claimToken_key" ON "AttachmentCleanupRecord"("claimToken") WHERE "claimToken" IS NOT NULL;
CREATE INDEX "AttachmentCleanupRecord_status_nextRetryAt_idx" ON "AttachmentCleanupRecord"("status","nextRetryAt");
CREATE INDEX "AttachmentCleanupRecord_status_leaseExpiresAt_idx" ON "AttachmentCleanupRecord"("status","leaseExpiresAt");
CREATE INDEX "AttachmentCleanupRecord_businessId_idx" ON "AttachmentCleanupRecord"("businessId");
CREATE INDEX "AttachmentCleanupRecord_attemptId_idx" ON "AttachmentCleanupRecord"("attemptId");

CREATE TABLE "Attachment" (
    "id" TEXT NOT NULL, "businessId" TEXT NOT NULL, "ticketId" TEXT NOT NULL,
    "messageId" TEXT, "internalNoteId" TEXT,
    "filename" TEXT NOT NULL, "mimeType" TEXT NOT NULL, "sizeBytes" INTEGER NOT NULL,
    "storageKey" TEXT NOT NULL, "storageProvider" TEXT NOT NULL DEFAULT 'local',
    "scanStatus" "AttachmentScanStatus" NOT NULL DEFAULT 'PENDING',
    "storageStatus" "AttachmentStorageStatus" NOT NULL DEFAULT 'QUARANTINED',
    "scanAttempts" INTEGER NOT NULL DEFAULT 0, "scanErrorClass" TEXT,
    "scanLeaseToken" TEXT, "scanLeaseExpiresAt" TIMESTAMP(3),
    "scanStartedAt" TIMESTAMP(3), "lastScannedAt" TIMESTAMP(3),
    "uploadAttemptId" TEXT NOT NULL, "uploadedByUserId" TEXT, "uploadedByCustomerId" TEXT,
    "deletedAt" TIMESTAMP(3), "deleteRequestedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Attachment_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Attachment_storageKey_key" ON "Attachment"("storageKey");
CREATE INDEX "Attachment_businessId_createdAt_idx" ON "Attachment"("businessId","createdAt");
CREATE INDEX "Attachment_ticketId_createdAt_idx" ON "Attachment"("ticketId","createdAt");
CREATE INDEX "Attachment_messageId_idx" ON "Attachment"("messageId");
CREATE INDEX "Attachment_internalNoteId_idx" ON "Attachment"("internalNoteId");
CREATE INDEX "Attachment_uploadAttemptId_idx" ON "Attachment"("uploadAttemptId");
CREATE INDEX "Attachment_scanStatus_storageStatus_idx" ON "Attachment"("scanStatus","storageStatus");
CREATE INDEX "Attachment_storageStatus_scanLeaseExpiresAt_idx" ON "Attachment"("storageStatus","scanLeaseExpiresAt");
CREATE INDEX "Attachment_businessId_deletedAt_idx" ON "Attachment"("businessId","deletedAt");

CREATE TABLE "WorkerHeartbeat" (
    "workerId" TEXT NOT NULL, "businessId" TEXT,
    "lastBeatAt" TIMESTAMP(3) NOT NULL,
    "status" "WorkerHeartbeatStatus" NOT NULL DEFAULT 'ALIVE',
    "metadata" JSONB, "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "WorkerHeartbeat_pkey" PRIMARY KEY ("workerId")
);
CREATE INDEX "WorkerHeartbeat_lastBeatAt_idx" ON "WorkerHeartbeat"("lastBeatAt");
CREATE INDEX "WorkerHeartbeat_businessId_idx" ON "WorkerHeartbeat"("businessId");

-- ===== 5. CHECK CONSTRAINTS (10) =====
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_exactly_one_parent"
  CHECK (("messageId" IS NULL) <> ("internalNoteId" IS NULL));
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_size_bounds"
  CHECK ("sizeBytes" > 0 AND "sizeBytes" <= 10000000);
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_single_uploader"
  CHECK (("uploadedByUserId" IS NULL) <> ("uploadedByCustomerId" IS NULL));
ALTER TABLE "AttachmentUploadIdempotency" ADD CONSTRAINT "AttachmentUploadIdempotency_actor_consistency"
  CHECK (
    ("actorUserId" IS NOT NULL AND "actorCustomerId" IS NULL AND "actorKey" = 'STAFF:' || "actorUserId")
    OR
    ("actorCustomerId" IS NOT NULL AND "actorUserId" IS NULL AND "actorKey" = 'CUSTOMER:' || "actorCustomerId")
  );
ALTER TABLE "BusinessAttachmentUsage" ADD CONSTRAINT "BusinessAttachmentUsage_usedBytes_nonneg" CHECK ("usedBytes" >= 0);
ALTER TABLE "BusinessAttachmentUsage" ADD CONSTRAINT "BusinessAttachmentUsage_reservedBytes_nonneg" CHECK ("reservedBytes" >= 0);
ALTER TABLE "AttachmentStorageReservation" ADD CONSTRAINT "AttachmentStorageReservation_bytes_pos" CHECK ("bytes" > 0);
ALTER TABLE "AttachmentCleanupRecord" ADD CONSTRAINT "AttachmentCleanupRecord_bytes_pos" CHECK ("bytes" > 0);
ALTER TABLE "AttachmentUploadAttempt" ADD CONSTRAINT "AttachmentUploadAttempt_attemptNo_pos" CHECK ("attemptNo" > 0);
ALTER TABLE "AttachmentCleanupRecord" ADD CONSTRAINT "AttachmentCleanupRecord_flag_consistency"
  CHECK (NOT "chargedFromReservation" OR "chargedToUsage");

-- ===== 6. FOREIGN KEYS — exactly 13 =====
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_businessId_fkey"
  FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_businessId_ticketId_fkey"
  FOREIGN KEY ("businessId","ticketId") REFERENCES "Ticket"("businessId","id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_ticketId_messageId_fkey"
  FOREIGN KEY ("ticketId","messageId") REFERENCES "Message"("ticketId","id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_businessId_ticketId_internalNoteId_fkey"
  FOREIGN KEY ("businessId","ticketId","internalNoteId") REFERENCES "InternalNote"("businessId","ticketId","id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_businessId_storageKey_fkey"
  FOREIGN KEY ("businessId","storageKey") REFERENCES "StorageObjectKey"("businessId","key") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_businessId_uploadAttemptId_fkey"
  FOREIGN KEY ("businessId","uploadAttemptId") REFERENCES "AttachmentUploadAttempt"("businessId","id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_uploadedByUserId_fkey"
  FOREIGN KEY ("uploadedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_uploadedByCustomerId_fkey"
  FOREIGN KEY ("businessId","uploadedByCustomerId") REFERENCES "Customer"("businessId","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_deleteRequestedByUserId_fkey"
  FOREIGN KEY ("deleteRequestedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AttachmentUploadAttempt" ADD CONSTRAINT "AttachmentUploadAttempt_businessId_idempotencyKeyId_fkey"
  FOREIGN KEY ("businessId","idempotencyKeyId") REFERENCES "AttachmentUploadIdempotency"("businessId","id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "AttachmentStorageReservation" ADD CONSTRAINT "AttachmentStorageReservation_businessId_attemptId_fkey"
  FOREIGN KEY ("businessId","attemptId") REFERENCES "AttachmentUploadAttempt"("businessId","id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "AttachmentCleanupRecord" ADD CONSTRAINT "AttachmentCleanupRecord_businessId_storageKey_attemptId_fkey"
  FOREIGN KEY ("businessId","storageKey","attemptId") REFERENCES "StorageObjectKey"("businessId","key","attemptId") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "StorageObjectKey" ADD CONSTRAINT "StorageObjectKey_businessId_attemptId_fkey"
  FOREIGN KEY ("businessId","attemptId") REFERENCES "AttachmentUploadAttempt"("businessId","id") ON DELETE NO ACTION ON UPDATE CASCADE;
-- NOTE (v1.4 B2): FK #12 is 3-column — unconditionally enforces cleanup.attemptId = registry.attemptId
-- (both columns NOT NULL; no NULL component can bypass MATCH SIMPLE). Identity trigger §7i adds immutability.
-- Still references ONLY the registry row — no FK on CleanupRecord→Attempt (v1.2 B3 deadlock fix preserved).

-- ===== 7. TRIGGER FUNCTIONS AND TRIGGERS =====
CREATE OR REPLACE FUNCTION "storage_key_no_preset_binding"() RETURNS trigger AS $$
BEGIN
  IF NEW."boundAttachmentId" IS NOT NULL THEN
    RAISE EXCEPTION 'StorageObjectKey must be allocated unbound';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "StorageObjectKey_no_preset_binding"
  BEFORE INSERT ON "StorageObjectKey" FOR EACH ROW EXECUTE FUNCTION "storage_key_no_preset_binding"();

CREATE OR REPLACE FUNCTION "storage_key_binding_guard"() RETURNS trigger AS $$
BEGIN
  IF NEW."key" IS DISTINCT FROM OLD."key" OR NEW."businessId" IS DISTINCT FROM OLD."businessId" THEN
    RAISE EXCEPTION 'StorageObjectKey key/businessId are immutable';
  END IF;
  IF OLD."boundAttachmentId" IS NOT NULL
     AND NEW."boundAttachmentId" IS DISTINCT FROM OLD."boundAttachmentId" THEN
    RAISE EXCEPTION 'StorageObjectKey binding is permanent';
  END IF;
  IF OLD."boundAttachmentId" IS NULL AND NEW."boundAttachmentId" IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM "Attachment" a
       WHERE a."id" = NEW."boundAttachmentId"
         AND a."businessId" = OLD."businessId"
         AND a."storageKey" = OLD."key"
         AND a."uploadAttemptId" IS NOT DISTINCT FROM OLD."attemptId"
    ) THEN
      RAISE EXCEPTION 'invalid binding: attachment % does not match key % for business % attempt %',
        NEW."boundAttachmentId", OLD."key", OLD."businessId", OLD."attemptId";
    END IF;
  END IF;
  IF NEW."attemptId" IS DISTINCT FROM OLD."attemptId" THEN
    RAISE EXCEPTION 'StorageObjectKey attemptId is immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "StorageObjectKey_binding_guard"
  BEFORE UPDATE ON "StorageObjectKey" FOR EACH ROW EXECUTE FUNCTION "storage_key_binding_guard"();

CREATE OR REPLACE FUNCTION "storage_key_no_delete"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'StorageObjectKey rows are permanent and cannot be deleted';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "StorageObjectKey_no_delete"
  BEFORE DELETE ON "StorageObjectKey" FOR EACH ROW EXECUTE FUNCTION "storage_key_no_delete"();

CREATE OR REPLACE FUNCTION "attachment_bind_storage_key"() RETURNS trigger AS $$
BEGIN
  UPDATE "StorageObjectKey"
     SET "boundAttachmentId" = NEW."id"
   WHERE "key" = NEW."storageKey"
     AND "businessId" = NEW."businessId"
     AND "attemptId" IS NOT DISTINCT FROM NEW."uploadAttemptId"
     AND "boundAttachmentId" IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'storage key % already bound, unallocated, or attempt-mismatched for business %',
      NEW."storageKey", NEW."businessId";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "Attachment_bind_storage_key"
  AFTER INSERT ON "Attachment" FOR EACH ROW EXECUTE FUNCTION "attachment_bind_storage_key"();

CREATE OR REPLACE FUNCTION "attachment_verify_attempt_authorization"() RETURNS trigger AS $$
DECLARE v_ok     BOOLEAN;
        v_actorU TEXT;
        v_actorC TEXT;
BEGIN
  -- A7 (v1.2): uploadAttemptId is NOT NULL — every Attachment requires an authorized attempt.
  SELECT (a."status"='PROCESSING' AND a."leaseExpiresAt" IS NOT NULL AND a."leaseExpiresAt" > now()),
         i."actorUserId", i."actorCustomerId"
    INTO v_ok, v_actorU, v_actorC
    FROM "AttachmentUploadAttempt" a
    JOIN "AttachmentUploadIdempotency" i
      ON i."id"=a."idempotencyKeyId" AND i."businessId"=a."businessId"
   WHERE a."id" = NEW."uploadAttemptId" AND a."businessId" = NEW."businessId";
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'upload attempt % is not authorized for writes', NEW."uploadAttemptId";
  END IF;
  -- A6 (v1.2): uploader must equal the attempt's idempotency actor (tenant/actor binding;
  -- User is global so staff binding is enforced here, Customer additionally via composite FK)
  IF NEW."uploadedByUserId" IS NOT NULL AND NEW."uploadedByUserId" IS DISTINCT FROM v_actorU THEN
    RAISE EXCEPTION 'uploadedByUserId % is not the actor of attempt %', NEW."uploadedByUserId", NEW."uploadAttemptId";
  END IF;
  IF NEW."uploadedByCustomerId" IS NOT NULL AND NEW."uploadedByCustomerId" IS DISTINCT FROM v_actorC THEN
    RAISE EXCEPTION 'uploadedByCustomerId % is not the actor of attempt %', NEW."uploadedByCustomerId", NEW."uploadAttemptId";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "Attachment_verify_attempt_authorization"
  BEFORE INSERT ON "Attachment" FOR EACH ROW EXECUTE FUNCTION "attachment_verify_attempt_authorization"();

CREATE OR REPLACE FUNCTION "attachment_immutable_fields"() RETURNS trigger AS $$
BEGIN
  IF NEW."businessId" IS DISTINCT FROM OLD."businessId"
     OR NEW."ticketId" IS DISTINCT FROM OLD."ticketId"
     OR NEW."messageId" IS DISTINCT FROM OLD."messageId"
     OR NEW."internalNoteId" IS DISTINCT FROM OLD."internalNoteId"
     OR NEW."storageKey" IS DISTINCT FROM OLD."storageKey"
     OR NEW."uploadAttemptId" IS DISTINCT FROM OLD."uploadAttemptId"
     OR NEW."sizeBytes" IS DISTINCT FROM OLD."sizeBytes"
     OR NEW."uploadedByUserId" IS DISTINCT FROM OLD."uploadedByUserId"
     OR NEW."uploadedByCustomerId" IS DISTINCT FROM OLD."uploadedByCustomerId"
     OR NEW."filename" IS DISTINCT FROM OLD."filename"
     OR NEW."mimeType" IS DISTINCT FROM OLD."mimeType" THEN
    RAISE EXCEPTION 'Attachment identity fields are immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "Attachment_immutable_fields"
  BEFORE UPDATE ON "Attachment" FOR EACH ROW EXECUTE FUNCTION "attachment_immutable_fields"();

CREATE OR REPLACE FUNCTION "attempt_immutable_fields"() RETURNS trigger AS $$
BEGIN
  IF NEW."businessId" IS DISTINCT FROM OLD."businessId"
     OR NEW."idempotencyKeyId" IS DISTINCT FROM OLD."idempotencyKeyId"
     OR NEW."attemptNo" IS DISTINCT FROM OLD."attemptNo"
     OR NEW."requestHash" IS DISTINCT FROM OLD."requestHash" THEN
    RAISE EXCEPTION 'AttachmentUploadAttempt identity fields are immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "AttachmentUploadAttempt_immutable_fields"
  BEFORE UPDATE ON "AttachmentUploadAttempt" FOR EACH ROW EXECUTE FUNCTION "attempt_immutable_fields"();

CREATE OR REPLACE FUNCTION "attachment_enqueue_cleanup"() RETURNS trigger AS $$
BEGIN
  IF OLD."storageKey" IS NOT NULL AND OLD."storageStatus" <> 'DELETED' THEN
    INSERT INTO "AttachmentCleanupRecord"
      ("id","businessId","storageKey","attemptId","storageProvider","bytes","reason","status","attempts","chargedToUsage","chargedFromReservation","createdAt","updatedAt")
    VALUES
      ('cl_' || replace(gen_random_uuid()::text,'-',''), OLD."businessId", OLD."storageKey", OLD."uploadAttemptId",
       OLD."storageProvider", OLD."sizeBytes", 'PARENT_DELETED', 'PENDING', 0,
       true,    -- bytes already charged to usedBytes at commit
       false,
       CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    ON CONFLICT ("storageKey") DO NOTHING;
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "Attachment_enqueue_cleanup_on_delete"
  AFTER DELETE ON "Attachment" FOR EACH ROW EXECUTE FUNCTION "attachment_enqueue_cleanup"();

-- ===== 7i. CLEANUP RECORD IDENTITY GUARD (v1.4 B2) =====
CREATE OR REPLACE FUNCTION "cleanup_record_identity_guard"() RETURNS trigger AS $$
DECLARE v_attempt TEXT;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."businessId" IS DISTINCT FROM OLD."businessId"
       OR NEW."storageKey" IS DISTINCT FROM OLD."storageKey"
       OR NEW."attemptId" IS DISTINCT FROM OLD."attemptId"
       OR NEW."storageProvider" IS DISTINCT FROM OLD."storageProvider"
       OR NEW."bytes" IS DISTINCT FROM OLD."bytes"
       OR NEW."reason" IS DISTINCT FROM OLD."reason" THEN
      RAISE EXCEPTION 'AttachmentCleanupRecord identity fields are immutable';
    END IF;
  END IF;
  -- v1.4 B2: attemptId equality is unconditional — both columns NOT NULL and immutable,
  -- so this plain SELECT reads a value that cannot change (no lock needed, none taken).
  SELECT "attemptId" INTO v_attempt FROM "StorageObjectKey"
   WHERE "businessId" = NEW."businessId" AND "key" = NEW."storageKey";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cleanup record requires existing StorageObjectKey registry row';
  END IF;
  IF NEW."attemptId" <> v_attempt THEN
    RAISE EXCEPTION 'cleanup attemptId % must equal registry attemptId %', NEW."attemptId", v_attempt;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "AttachmentCleanupRecord_identity_guard"
  BEFORE INSERT OR UPDATE ON "AttachmentCleanupRecord" FOR EACH ROW EXECUTE FUNCTION "cleanup_record_identity_guard"();
CREATE OR REPLACE FUNCTION resolvex_orphan_charge(
  p_business_id   TEXT,
  p_key           TEXT,
  p_attempt_id    TEXT,
  p_provider      TEXT,
  p_bytes         BIGINT,
  p_cleanup_id    TEXT
) RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
  v_res      RECORD;
  v_clean    RECORD;
  v_ins_rc   INTEGER;
  v_upd_rc   INTEGER;
BEGIN
  -- L1 usage upsert + lock
  INSERT INTO "BusinessAttachmentUsage" ("businessId","usedBytes","reservedBytes","updatedAt")
  VALUES (p_business_id,0,0,now()) ON CONFLICT ("businessId") DO NOTHING;
  PERFORM 1 FROM "BusinessAttachmentUsage" WHERE "businessId"=p_business_id FOR UPDATE;

  -- v1.4 B2: p_attempt_id must equal the registry row's attemptId (both NOT NULL — plain equality).
  -- Plain SELECT — no row lock; also enforced at cleanup INSERT by FK #12 + identity trigger.
  IF NOT EXISTS (SELECT 1 FROM "StorageObjectKey"
                  WHERE "businessId"=p_business_id AND "key"=p_key
                    AND "attemptId" = p_attempt_id) THEN
    RAISE EXCEPTION 'p_attempt_id does not match registry attempt identity for key %', p_key;
  END IF;

  -- L3 attempt lock (if linked) — hierarchy before reservation
  IF p_attempt_id IS NOT NULL THEN
    PERFORM 1 FROM "AttachmentUploadAttempt"
     WHERE "id"=p_attempt_id AND "businessId"=p_business_id FOR UPDATE;
  END IF;

  -- L4 reservation lock (unique per attemptId → 0 or 1 row)
  IF p_attempt_id IS NOT NULL THEN
    SELECT "id","status","bytes" INTO v_res
      FROM "AttachmentStorageReservation" WHERE "attemptId"=p_attempt_id FOR UPDATE;
  END IF;

  -- L6 cleanup record: insert-or-lock (unique storageKey)
  INSERT INTO "AttachmentCleanupRecord"
   ("id","businessId","storageKey","attemptId","storageProvider","bytes","reason","status","attempts","chargedToUsage","chargedFromReservation","createdAt","updatedAt")
  VALUES (p_cleanup_id,p_business_id,p_key,p_attempt_id,p_provider,p_bytes,'ORPHAN','PENDING',0,false,false,now(),now())
  ON CONFLICT ("storageKey") DO NOTHING
  RETURNING "id","chargedToUsage","chargedFromReservation","status" INTO v_clean;
  GET DIAGNOSTICS v_ins_rc = ROW_COUNT;
  IF v_ins_rc = 0 THEN
    -- v1.2 B4: verify immutable identity of the existing record before any accounting
    SELECT "id","businessId","attemptId","storageProvider","bytes","chargedToUsage","chargedFromReservation","reason","status"
      INTO v_clean
      FROM "AttachmentCleanupRecord" WHERE "storageKey"=p_key FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'cleanup record vanished'; END IF;
    IF v_clean."businessId" <> p_business_id
       OR v_clean."attemptId" IS DISTINCT FROM p_attempt_id
       OR v_clean."storageProvider" <> p_provider
       OR v_clean."bytes" <> p_bytes THEN
      RAISE EXCEPTION 'cleanup identity mismatch for key % — anomaly, no accounting performed', p_key;
    END IF;
  END IF;

  -- already charged → exactly-once exit
  -- v1.7 B3: COMPLETED is also terminal for charging — S8 may have completed the
  -- record uncharged (physical delete done, chargedToUsage=false); a late charge
  -- would increment usedBytes for already-deleted bytes and strand the counter
  -- forever. Return without touching counters. (charged=true + COMPLETED is the
  -- normal charged-then-released path and also returns here.)
  IF v_clean."chargedToUsage" OR v_clean."status" = 'COMPLETED' THEN RETURN; END IF;

  -- byte consistency
  IF v_res.id IS NOT NULL AND v_res."bytes" <> p_bytes THEN
    RAISE EXCEPTION 'reservation bytes % != accounted bytes %', v_res."bytes", p_bytes;
  END IF;

  IF v_res.id IS NOT NULL AND v_res."status" = 'ACTIVE' THEN
    -- A1: move reserved→used exactly once
    UPDATE "AttachmentStorageReservation" SET "status"='COMMITTED',"updatedAt"=now()
     WHERE "id"=v_res."id" AND "status"='ACTIVE';
    GET DIAGNOSTICS v_upd_rc = ROW_COUNT;
    IF v_upd_rc <> 1 THEN RAISE EXCEPTION 'reservation transition failed'; END IF;
    UPDATE "BusinessAttachmentUsage"
       SET "reservedBytes"="reservedBytes"-p_bytes,"usedBytes"="usedBytes"+p_bytes,"updatedAt"=now()
     WHERE "businessId"=p_business_id AND "reservedBytes">=p_bytes;
    GET DIAGNOSTICS v_upd_rc = ROW_COUNT;
    IF v_upd_rc <> 1 THEN RAISE EXCEPTION 'usage counter move failed/underflow'; END IF;
    UPDATE "AttachmentCleanupRecord"
       SET "chargedToUsage"=true,"chargedFromReservation"=true,"updatedAt"=now()
     WHERE "storageKey"=p_key AND "chargedToUsage"=false;
    GET DIAGNOSTICS v_upd_rc = ROW_COUNT;
    IF v_upd_rc <> 1 THEN RAISE EXCEPTION 'charge flag update failed'; END IF;
  ELSIF v_res.id IS NOT NULL AND v_res."status" = 'COMMITTED' THEN
    -- B4: bytes already in usedBytes via S3 commit → record becomes decrement obligation; NO counter change; durable record preserved
    UPDATE "AttachmentCleanupRecord"
       SET "chargedToUsage"=true,"chargedFromReservation"=false,"updatedAt"=now()
     WHERE "storageKey"=p_key AND "chargedToUsage"=false;
    GET DIAGNOSTICS v_upd_rc = ROW_COUNT;
    IF v_upd_rc <> 1 THEN RAISE EXCEPTION 'charge flag update failed'; END IF;
  ELSE
    -- A3: RELEASED / EXPIRED / absent → fresh usedBytes charge
    UPDATE "BusinessAttachmentUsage" SET "usedBytes"="usedBytes"+p_bytes,"updatedAt"=now()
     WHERE "businessId"=p_business_id;
    GET DIAGNOSTICS v_upd_rc = ROW_COUNT;
    IF v_upd_rc <> 1 THEN RAISE EXCEPTION 'usage upsert missing'; END IF;
    UPDATE "AttachmentCleanupRecord"
       SET "chargedToUsage"=true,"chargedFromReservation"=false,"updatedAt"=now()
     WHERE "storageKey"=p_key AND "chargedToUsage"=false;
    GET DIAGNOSTICS v_upd_rc = ROW_COUNT;
    IF v_upd_rc <> 1 THEN RAISE EXCEPTION 'charge flag update failed'; END IF;
  END IF;
END;
$$;
