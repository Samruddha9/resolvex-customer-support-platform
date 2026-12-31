/**
 * Stage 6D.4 — upload pipeline orchestration (contract v0.1 §5–§13).
 *
 * P-2 ordering (C-7.1, owner-approved):
 *   1. authZ + rate limit + Idempotency-Key + parent resolution
 *   2. multipart spool (bounded, temps outside storage root)
 *   3. validateUpload + content SHA-256 per file (no storage/DB writes)
 *   4. D72 requestHash over the VERIFIED batch
 *   5. S1/S1R (idempotency + attempt + reservation + quota)
 *   6. S2 → putStaging → §16.8 verify → publishIfAbsent → quarantine
 *   7. S3 atomic commit (QUARANTINED audit inside the same tx — Q5)
 *   8. 201 response
 *
 * Failure compensation (§13.3): pre-S1 → direct error + REJECTED audit;
 * post-S1 → S4 release (live lease) + orphan charges for published files
 * (S6 where reservation bytes equal the file's physical bytes, else S7 —
 * Q3) + uncharged cleanup records for staged residue (Q4: durable records
 * only — 6D.5 performs claim-based physical deletion).
 */

import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import type { Request } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { AppError } from "../../middleware/error-handler";
import { validateUpload } from "../../lib/validation";
import { computeRequestFingerprint } from "../../lib/validation/fingerprint";
import { LIMITS } from "../../lib/validation/limits";
import { hashReadable } from "../../integrations/storage/content-verify";
import {
  generateStorageKey,
  stagingObjectPath,
  quarantinePath,
  isStorageError,
} from "../../integrations/storage";
import type { AttemptContext, StorageService } from "../../integrations/storage";
import {
  newCuid,
  runS1,
  s1f,
  s2,
  s3,
  s4,
  sr,
  chargeOrphan,
  createUnchargedCleanupRecord,
  UploadProtocolError,
  type Db,
  type IdemParams,
  type S3File,
} from "./protocols";
import { resolveEffectiveQuotaBytes } from "./quota";
import { getStorageService } from "./storage-runtime";
import { spoolMultipart, cleanupSpooled, type SpooledFile } from "./multipart";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface UploadActor {
  kind: "STAFF" | "CUSTOMER";
  businessId: string;
  userId: string | null;
  customerId: string | null;
}

export interface UploadParent {
  parentType: "MESSAGE" | "INTERNAL_NOTE";
  /** messageId or internalNoteId — the S-protocol parentId. */
  parentId: string;
  ticketId: string;
  businessId: string;
}

export interface UploadResult {
  status: number;
  body: unknown;
  retryAfterSeconds?: number;
}

const IDEM_KEY_RE = /^[A-Za-z0-9_-]{16,128}$/;

export function parseIdempotencyKey(raw: string | undefined): string {
  if (!raw || !IDEM_KEY_RE.test(raw)) {
    throw new AppError(
      400,
      "ATTACHMENT_IDEMPOTENCY_KEY_INVALID",
      "A valid Idempotency-Key header (16–128 chars, [A-Za-z0-9_-]) is required."
    );
  }
  return raw;
}

function actorKeyOf(actor: UploadActor): string {
  return actor.kind === "STAFF" ? `STAFF:${actor.userId}` : `CUSTOMER:${actor.customerId}`;
}

type UploadAuditAction =
  | "ATTACHMENT_UPLOAD_REQUESTED"
  | "ATTACHMENT_UPLOAD_ACCEPTED"
  | "ATTACHMENT_UPLOAD_REJECTED"
  | "ATTACHMENT_QUARANTINED";

/** Standalone audit write — fail closed (Q5): failure aborts the request. */
async function audit(
  businessId: string,
  action: UploadAuditAction,
  targetType: string,
  targetId: string,
  actor: UploadActor,
  metadata: Record<string, unknown>
): Promise<void> {
  await prisma.auditLog.create({
    data: {
      businessId,
      actorUserId: actor.userId,
      actorCustomerId: actor.customerId,
      action,
      targetType,
      targetId,
      metadata: metadata as Prisma.InputJsonValue,
    },
  });
}

/** Audit write inside a caller-supplied transaction (Q5 atomic variant). */
async function auditTx(
  db: Db,
  businessId: string,
  action: UploadAuditAction,
  targetType: string,
  targetId: string,
  actor: UploadActor,
  metadata: Record<string, unknown>
): Promise<void> {
  await (db as Prisma.TransactionClient).auditLog.create({
    data: {
      businessId,
      actorUserId: actor.userId,
      actorCustomerId: actor.customerId,
      action,
      targetType,
      targetId,
      metadata: metadata as Prisma.InputJsonValue,
    },
  });
}

/**
 * §12.1/§13.3 row 1 — REJECTED audit for failures that occur before
 * processUpload runs (parent resolution, Idempotency-Key parse). Uses only
 * server-auth context (actor + route params); never fabricates parent
 * state. Standalone write — fail closed per Q5.
 */
export async function recordUploadRejection(
  businessId: string,
  actor: UploadActor,
  ticketId: string,
  parentType: "MESSAGE" | "INTERNAL_NOTE",
  parentId: string,
  stage: string
): Promise<void> {
  await audit(businessId, "ATTACHMENT_UPLOAD_REJECTED", "TICKET", ticketId, actor, {
    parentType,
    parentId,
    stage,
  });
}

// ---------------------------------------------------------------------------
// Parent resolution (FR-02, §5.2)
// ---------------------------------------------------------------------------

export async function resolveStaffMessageParent(
  businessId: string,
  ticketId: string,
  messageId: string
): Promise<UploadParent> {
  const message = await prisma.message.findFirst({
    where: { id: messageId, ticketId, ticket: { businessId } },
    select: { id: true, ticketId: true },
  });
  if (!message) throw new AppError(404, "NOT_FOUND", "Message not found.");
  return { parentType: "MESSAGE", parentId: message.id, ticketId, businessId };
}

export async function resolveStaffNoteParent(
  businessId: string,
  ticketId: string,
  noteId: string
): Promise<UploadParent> {
  const note = await prisma.internalNote.findFirst({
    where: { id: noteId, ticketId, businessId },
    select: { id: true, ticketId: true },
  });
  if (!note) throw new AppError(404, "NOT_FOUND", "Internal note not found.");
  return { parentType: "INTERNAL_NOTE", parentId: note.id, ticketId, businessId };
}

/**
 * Customer parent: route guards already bound ticket+session; the parent
 * Message must be a customer-authored reply on that ticket (C-6.2).
 */
export async function resolveCustomerMessageParent(
  customerId: string,
  ticketId: string,
  messageId: string
): Promise<UploadParent> {
  const ticket = await prisma.ticket.findUnique({
    where: { id: ticketId },
    select: { id: true, businessId: true, customerId: true },
  });
  if (!ticket || ticket.customerId !== customerId) {
    throw new AppError(404, "NOT_FOUND", "Ticket not found.");
  }
  const message = await prisma.message.findFirst({
    where: {
      id: messageId,
      ticketId,
      senderType: "CUSTOMER",
      customerId,
    },
    select: { id: true, ticketId: true },
  });
  if (!message) throw new AppError(404, "NOT_FOUND", "Message not found.");
  return {
    parentType: "MESSAGE",
    parentId: message.id,
    ticketId,
    businessId: ticket.businessId,
  };
}

// ---------------------------------------------------------------------------
// Orchestrator
// ---------------------------------------------------------------------------

interface VerifiedFile {
  attachmentId: string;
  storageKey: string;
  filename: string; // sanitized
  mimeType: string; // verified
  sizeBytes: number;
  contentSha256: string;
  content: Buffer;
  tempPath: string;
  staged: boolean;
  published: boolean;
}

const LEASE_RENEW_MS = 60_000; // §9 approved heartbeat cadence

export async function processUpload(
  req: Request,
  actor: UploadActor,
  parent: UploadParent,
  idempotencyKey: string
): Promise<UploadResult> {
  const { businessId } = parent;
  const parentType = parent.parentType;

  await audit(businessId, "ATTACHMENT_UPLOAD_REQUESTED", "TICKET", parent.ticketId, actor, {
    parentType,
    parentId: parent.parentId,
  });

  // ---- Step 2: multipart spool (pre-S1; failures → REJECTED audit) --------
  let spooled: SpooledFile[];
  try {
    spooled = (await spoolMultipart(req)).files;
  } catch (err) {
    await audit(
      businessId,
      "ATTACHMENT_UPLOAD_REJECTED",
      "TICKET",
      parent.ticketId,
      actor,
      { parentType, parentId: parent.parentId, stage: "multipart" }
    );
    throw err;
  }

  try {
    return await processSpooled(actor, parent, idempotencyKey, spooled);
  } finally {
    await cleanupSpooled(spooled);
  }
}

async function processSpooled(
  actor: UploadActor,
  parent: UploadParent,
  idempotencyKey: string,
  spooled: SpooledFile[]
): Promise<UploadResult> {
  const { businessId } = parent;
  const parentType = parent.parentType;
  const rejectAudit = () =>
    audit(businessId, "ATTACHMENT_UPLOAD_REJECTED", "TICKET", parent.ticketId, actor, {
      parentType,
      parentId: parent.parentId,
    });

  // ---- Step 3: per-file validation + content hash (buffers ≤ 10 MB each) --
  const verified: VerifiedFile[] = [];
  let combinedBytes = 0;
  try {
    for (const f of spooled) {
      const data = await readFile(f.tempPath);
      const result = validateUpload({
        data,
        filename: f.filename,
        declaredMime: f.declaredMime,
      });
      if (!result.ok) {
        console.error(
          `[6D.4] validation reject stage=${result.stage} reason=${result.reason}`
        );
        throw new AppError(400, "ATTACHMENT_INVALID_FILE", `File rejected: ${result.reason}`);
      }
      combinedBytes += result.sizeBytes;
      verified.push({
        attachmentId: newCuid(),
        storageKey: "",
        filename: result.sanitizedFilename,
        mimeType: result.verifiedMime,
        sizeBytes: result.sizeBytes,
        contentSha256: createHash("sha256").update(data).digest("hex"),
        content: data,
        tempPath: f.tempPath,
        staged: false,
        published: false,
      });
    }
  } catch (err) {
    await rejectAudit();
    throw err;
  }

  if (combinedBytes > LIMITS.MAX_PARENT_BYTES) {
    await rejectAudit();
    throw new AppError(413, "ATTACHMENT_REQUEST_TOO_LARGE", "Combined files exceed the limit.");
  }

  // ---- Step 4: D72 request fingerprint over the verified batch -------------
  const requestHash = computeRequestFingerprint(
    verified.map((v) => ({ name: v.filename, mime: v.mimeType, content: v.content }))
  );

  // ---- ACCEPTED audit (standalone, fail closed) ----------------------------
  try {
    await audit(businessId, "ATTACHMENT_UPLOAD_ACCEPTED", "TICKET", parent.ticketId, actor, {
      parentType,
      parentId: parent.parentId,
      fileCount: verified.length,
      totalBytes: combinedBytes,
    });
  } catch (err) {
    await rejectAudit();
    throw err;
  }

  // ---- Step 5: effective quota (OI-1) then S1/S1R ---------------------------
  const quotaLimit = await resolveEffectiveQuotaBytes(businessId); // 503 fail-closed

  const idem: IdemParams = {
    biz: businessId,
    akey: actorKeyOf(actor),
    auid: actor.userId,
    acid: actor.customerId,
    ptype: parentType,
    pid: parent.parentId,
    khash: createHash("sha256").update(idempotencyKey).digest("hex"),
  };
  const tok = `lease_${randomUUID()}`;
  const aid = newCuid();
  const rid = newCuid();

  let s1;
  try {
    s1 = await prisma.$transaction((tx) =>
      runS1(tx, {
        ...idem,
        rhash: requestHash,
        bytes: combinedBytes,
        quotaLimit,
        tok,
        aid,
        rid,
      })
    );
  } catch (err) {
    if (err instanceof UploadProtocolError && err.code === "QUOTA_EXCEEDED") {
      // §14.2 rc=0 → rollback (done) → S1F deterministic failure record.
      const body = {
        error: {
          code: "ATTACHMENT_QUOTA_EXCEEDED",
          message: "Attachment storage quota exceeded.",
        },
      };
      await prisma.$transaction((tx) => s1f(tx, idem, body)).catch(() => undefined);
      await rejectAudit();
      throw new AppError(507, "ATTACHMENT_QUOTA_EXCEEDED", "Attachment storage quota exceeded.");
    }
    throw err;
  }

  if (s1.kind === "replay") {
    const stored = s1.responseBody as Record<string, unknown> | null;
    return {
      status: 201,
      body: stored
        ? { ...stored, idempotency: { replayed: true } }
        : { attachments: [], idempotency: { replayed: true } },
    };
  }
  if (s1.kind === "inprogress") {
    return {
      status: 409,
      retryAfterSeconds: 5,
      body: {
        error: {
          code: "ATTACHMENT_UPLOAD_IN_PROGRESS",
          message: "An upload with this idempotency key is already in progress.",
        },
      },
    };
  }
  // ---- Steps 6–8: publish + S3 commit --------------------------------------
  const storage = await getStorageService();
  const baseCtx = {
    authority: "upload-attempt" as const,
    businessId,
    attemptId: aid,
    fencingToken: tok,
  };

  // S-R renewal — §9: 60 s heartbeat while lease is live; loss aborts.
  let leaseLost = false;
  const renewTimer = setInterval(() => {
    // §14.16: all three S-R statements must commit atomically — wrap the
    // protocol in one transaction so a late failure cannot leave the
    // attempt lease renewed while the reservation lease stays stale.
    prisma
      .$transaction((tx) => sr(tx, { biz: businessId, aid, tok }))
      .catch(() => {
        leaseLost = true;
      });
  }, LEASE_RENEW_MS);
  renewTimer.unref?.();

  try {
    // S2 + staging + publish per file (route order preserved).
    for (const v of verified) {
      if (leaseLost) {
        throw new AppError(503, "ATTACHMENT_SUBSYSTEM_UNAVAILABLE", "Upload lease lost.");
      }
      const key = generateStorageKey();
      const s2res = await s2(businessId, key, aid);
      if (!s2res.ok) {
        throw new AppError(503, "ATTACHMENT_SUBSYSTEM_UNAVAILABLE", "Storage key allocation failed.");
      }
      v.storageKey = key;
      const fileCtx: AttemptContext = { ...baseCtx, storageKey: key };
      const staging = stagingObjectPath(businessId, key, aid);
      const quarantine = quarantinePath(businessId, key);

      await storage.putStaging(staging, createReadStream(v.tempPath), v.sizeBytes, fileCtx);
      v.staged = true;
      // §16.8 — verify staged bytes equal the validated content before publish.
      const stagedHash = await hashReadable(await storage.readStream(staging));
      if (stagedHash.toString("hex") !== v.contentSha256) {
        throw new AppError(503, "ATTACHMENT_SUBSYSTEM_UNAVAILABLE", "Staged content mismatch.");
      }
      const pub = await storage.publishIfAbsent(staging, quarantine, fileCtx);
      if (pub !== "published") {
        throw new AppError(503, "ATTACHMENT_SUBSYSTEM_UNAVAILABLE", "Publish failed.");
      }
      v.published = true;
      // Post-publish equivalence check (staging retained until 6D.5 R8).
      const equal = await storage.verifyObjectsEqual(staging, quarantine);
      if (!equal) {
        throw new AppError(503, "ATTACHMENT_SUBSYSTEM_UNAVAILABLE", "Published content mismatch.");
      }
    }

    // S3 commit — QUARANTINED audit rows inside the same transaction (Q5).
    const filesJson: S3File[] = verified.map((v) => ({
      id: v.attachmentId,
      ticketId: parent.ticketId,
      messageId: parentType === "MESSAGE" ? parent.parentId : null,
      internalNoteId: parentType === "INTERNAL_NOTE" ? parent.parentId : null,
      filename: v.filename,
      mimeType: v.mimeType,
      sizeBytes: v.sizeBytes,
      storageKey: v.storageKey,
      uploadedByUserId: actor.userId,
      uploadedByCustomerId: actor.customerId,
    }));

    const now = new Date().toISOString();
    const responseBody = {
      attachments: verified.map((v) => ({
        id: v.attachmentId,
        filename: v.filename,
        mimeType: v.mimeType,
        sizeBytes: v.sizeBytes,
        scanStatus: "PENDING",
        storageStatus: "QUARANTINED",
        downloadAvailable: false,
        createdAt: now,
      })),
      parent: { type: parentType, id: parent.parentId, ticketId: parent.ticketId },
      idempotency: { replayed: false },
    };

    await prisma.$transaction(async (tx) => {
      await s3(tx, {
        biz: businessId,
        kid: s1.kid,
        aid,
        rhash: requestHash,
        tok,
        files: filesJson,
        responseBody,
        beforeCommit: async (db) => {
          for (const v of verified) {
            await auditTx(db, businessId, "ATTACHMENT_QUARANTINED", "ATTACHMENT", v.attachmentId, actor, {
              attemptId: aid,
              parentType,
              parentId: parent.parentId,
            });
          }
        },
      });
    });

    return { status: 201, body: responseBody };
  } catch (err) {
    // ---- Compensation (§13.3) — never masks the original error ------------
    await compensateUpload({
      businessId,
      actor,
      parent,
      idem,
      kid: s1.kid,
      aid,
      rid,
      tok,
      combinedBytes,
      verified,
      storage,
    });
    await rejectAudit();
    throw toClientError(err);
  } finally {
    clearInterval(renewTimer);
  }
}

// ---------------------------------------------------------------------------
// Failure compensation
// ---------------------------------------------------------------------------

interface CompensateArgs {
  businessId: string;
  actor: UploadActor;
  parent: UploadParent;
  idem: IdemParams;
  kid: string;
  aid: string;
  rid: string;
  tok: string;
  combinedBytes: number;
  verified: VerifiedFile[];
  storage: StorageService;
}

/**
 * Post-S1 failure compensation. Order:
 *  1. S4 release FIRST (live lease) — reservation→RELEASED, attempt→FAILED,
 *     idempotency→FAILED + responseBody. Running it before orphan charges
 *     lets single-file S6 take the RELEASED→fresh-charge branch while the
 *     attempt can still be terminally failed.
 *  2. Orphan charges for PUBLISHED files — S6 when the file's physical
 *     bytes equal the attempt reservation bytes (single-file batch), S7
 *     otherwise. p_bytes = provider.stat() physical size (NR-12).
 *  3. Uncharged cleanup records for staged-but-unpublished residue.
 * Each step is independently guarded; nothing here performs physical
 * deletion (Q4 — 6D.5 owns claim-based R8).
 */
async function compensateUpload(args: CompensateArgs): Promise<void> {
  const { businessId, aid, tok, verified, storage } = args;

  // S4 — release reservation + fail attempt/idempotency (live lease only).
  try {
    await prisma.$transaction((tx) =>
      s4(tx, {
        biz: businessId,
        kid: args.kid,
        aid,
        rid: args.rid,
        tok,
        bytes: args.combinedBytes,
        responseBody: { error: { code: "ATTACHMENT_UPLOAD_FAILED" } },
      })
    );
  } catch (err) {
    // Lease lost / already terminal — S5/S10 + 6D.5 reconciliation own it.
    console.error("[6D.4] S4 compensation skipped/failed:", err);
  }

  // Reservation bytes for S6/S7 dispatch (row survives S4 as RELEASED).
  const resRow = await prisma.attachmentStorageReservation
    .findUnique({ where: { attemptId: aid }, select: { bytes: true } })
    .catch(() => null);
  const reservationBytes = resRow ? Number(resRow.bytes) : null;

  for (const v of verified) {
    try {
      if (v.published && v.storageKey) {
        const quarantine = quarantinePath(businessId, v.storageKey);
        const st = await storage.stat(quarantine);
        const bytes = st.kind === "payload" ? st.bytes : v.sizeBytes;
        const chargeArgs = {
          biz: businessId,
          key: v.storageKey,
          attemptId: aid,
          provider: "local",
          bytes,
          cleanupId: newCuid(),
        };
        // Q3 dispatch: S6 when reservation bytes equal the file's physical
        // bytes, verified byte-mismatch → S7. Each protocol runs in its own
        // transaction inside chargeOrphan.
        await chargeOrphan(chargeArgs, reservationBytes);
      } else if (v.staged && v.storageKey) {
        // Staged residue only (no quarantine object) — durable uncharged
        // record so 6D.5's claim chain can execute R8 staging deletion.
        await prisma.$transaction((tx) =>
          createUnchargedCleanupRecord(tx, {
            biz: businessId,
            key: v.storageKey,
            attemptId: aid,
            provider: "local",
            bytes: BigInt(v.sizeBytes),
          })
        );
      }
    } catch (compErr) {
      console.error("[6D.4] compensation step failed:", compErr);
    }
  }
}

function toClientError(err: unknown): unknown {
  if (err instanceof AppError) return err;
  if (isStorageError(err)) {
    return new AppError(
      503,
      "ATTACHMENT_SUBSYSTEM_UNAVAILABLE",
      "Attachment storage operation failed."
    );
  }
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    return new AppError(
      503,
      "ATTACHMENT_SUBSYSTEM_UNAVAILABLE",
      "Attachment storage operation failed."
    );
  }
  return err;
}
