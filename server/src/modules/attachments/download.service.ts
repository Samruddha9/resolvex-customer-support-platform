/**
 * Stage 6D.6 — secure downloads service (accepted contract v0.7).
 *
 * Implements §6 authorization/tenant isolation, §7 eligibility state machine,
 * §8.2 pre-open storage verification, §11 audit ordering, §12 logical delete
 * + mandatory CDP cleanup-record production (6D.5 §8.6).
 *
 * Audit ordering (§11.2 canonical):
 *   authz → scoped lookup → eligibility → stat verify → readStream resolve
 *   → SUCCEEDED audit commit → (controller) headers → pipe.
 * REJECTED is written only for pre-SUCCEEDED failures; never after commit.
 */

import { Readable } from "node:stream";
import { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { AppError } from "../../middleware/error-handler";
import { cleanPath } from "../../integrations/storage";
import type { StorageStat } from "../../integrations/storage";
import { getStorageService } from "./storage-runtime";
import { createCdpCleanupRecord } from "../../lib/db/attachment-cleanup";

// ---------------------------------------------------------------------------
// Actors / scope
// ---------------------------------------------------------------------------

export interface DownloadActor {
  kind: "STAFF" | "CUSTOMER";
  businessId: string;
  userId: string | null;
  customerId: string | null;
}

export interface AttachmentRecord {
  id: string;
  businessId: string;
  ticketId: string;
  messageId: string | null;
  internalNoteId: string | null;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  storageKey: string;
  scanStatus: string;
  storageStatus: string;
  deletedAt: Date | null;
  uploadedByUserId: string | null;
  uploadedByCustomerId: string | null;
  createdAt: Date;
}

const ATTACHMENT_SELECT = {
  id: true,
  businessId: true,
  ticketId: true,
  messageId: true,
  internalNoteId: true,
  filename: true,
  mimeType: true,
  sizeBytes: true,
  storageKey: true,
  scanStatus: true,
  storageStatus: true,
  deletedAt: true,
  uploadedByUserId: true,
  uploadedByCustomerId: true,
  createdAt: true,
} as const;

function notFound(): AppError {
  return new AppError(404, "NOT_FOUND", "Resource not found.");
}

// ---------------------------------------------------------------------------
// Audit (§11)
// ---------------------------------------------------------------------------

type DownloadAuditAction =
  | "ATTACHMENT_DOWNLOAD_SUCCEEDED"
  | "ATTACHMENT_DOWNLOAD_REJECTED";

async function auditDownload(
  businessId: string,
  action: DownloadAuditAction,
  attachmentId: string,
  actor: DownloadActor,
  metadata: Record<string, unknown>
): Promise<void> {
  await prisma.auditLog.create({
    data: {
      businessId,
      actorUserId: actor.userId,
      actorCustomerId: actor.customerId,
      action,
      targetType: "ATTACHMENT",
      targetId: attachmentId,
      metadata: metadata as Prisma.InputJsonValue,
    },
  });
}

function logAuditFailure(
  action: DownloadAuditAction,
  attachmentId: string,
  businessId: string,
  err: unknown
): void {
  console.error(
    JSON.stringify({
      event: "attachment_download_audit_failed",
      action,
      attachmentId,
      businessId,
      errorClass: err instanceof Error ? err.name : "unknown",
    })
  );
}

/**
 * REJECTED-path audit write: best-effort. An audit failure must never
 * mask the intended eligibility/storage response with a generic 500 —
 * the rejection itself is already fail-closed (no bytes are served), so
 * the anomaly is logged and the caller still throws its AppError.
 */
async function auditDownloadRejected(
  businessId: string,
  attachmentId: string,
  actor: DownloadActor,
  metadata: Record<string, unknown>
): Promise<void> {
  try {
    await auditDownload(businessId, "ATTACHMENT_DOWNLOAD_REJECTED", attachmentId, actor, metadata);
  } catch (err) {
    logAuditFailure("ATTACHMENT_DOWNLOAD_REJECTED", attachmentId, businessId, err);
  }
}

// ---------------------------------------------------------------------------
// §7 eligibility
// ---------------------------------------------------------------------------

function rejectionCode(att: AttachmentRecord): { status: number; code: string } {
  // §7.2 — terminal/not-downloaded states take precedence over pending states:
  // INFECTED/ERROR scan verdicts and DELETE_PENDING/DELETED/RECONCILIATION_REQUIRED
  // storage states are NOT_DOWNLOADABLE even when the other axis is pending
  // (e.g. INFECTED+QUARANTINED is the normal infected resting state).
  const terminal =
    att.scanStatus === "INFECTED" ||
    att.scanStatus === "ERROR" ||
    att.storageStatus === "DELETE_PENDING" ||
    att.storageStatus === "DELETED" ||
    att.storageStatus === "RECONCILIATION_REQUIRED";
  if (terminal) return { status: 409, code: "ATTACHMENT_NOT_DOWNLOADABLE" };
  return { status: 409, code: "ATTACHMENT_NOT_READY" };
}

// ---------------------------------------------------------------------------
// Scoped lookup (§6)
// ---------------------------------------------------------------------------

async function findScopedAttachment(
  actor: DownloadActor,
  ticketId: string,
  attachmentId: string,
  portal: boolean
): Promise<AttachmentRecord | null> {
  return prisma.attachment.findFirst({
    where: {
      id: attachmentId,
      ticketId,
      businessId: actor.businessId,
      deletedAt: null,
      // §6 D6 — portal structurally excludes internal-note attachments.
      ...(portal ? { messageId: { not: null }, internalNoteId: null } : {}),
    },
    select: ATTACHMENT_SELECT,
  });
}

// ---------------------------------------------------------------------------
// §5.3/§5.4 metadata DTOs
// ---------------------------------------------------------------------------

export interface StaffAttachmentDto {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  scanStatus: string;
  storageStatus: string;
  downloadAvailable: boolean;
  parentType: "MESSAGE" | "INTERNAL_NOTE" | null;
  parentId: string | null;
  uploadedByType: "STAFF" | "CUSTOMER" | null;
  createdAt: string;
}

export interface PortalAttachmentDto {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  scanStatus: string;
  storageStatus: string;
  downloadAvailable: boolean;
  /** Parent Message.id — always a customer-visible message (6D.7 D-A). */
  parentId: string;
  uploadedByType: "STAFF" | "CUSTOMER" | null;
  createdAt: string;
}

function toStaffDto(a: AttachmentRecord): StaffAttachmentDto {
  return {
    id: a.id,
    filename: a.filename,
    mimeType: a.mimeType,
    sizeBytes: a.sizeBytes,
    scanStatus: a.scanStatus,
    storageStatus: a.storageStatus,
    downloadAvailable:
      a.scanStatus === "CLEAN" &&
      a.storageStatus === "CLEAN" &&
      a.deletedAt === null,
    parentType: a.messageId ? "MESSAGE" : a.internalNoteId ? "INTERNAL_NOTE" : null,
    parentId: a.messageId ?? a.internalNoteId,
    uploadedByType: a.uploadedByUserId ? "STAFF" : a.uploadedByCustomerId ? "CUSTOMER" : null,
    createdAt: a.createdAt.toISOString(),
  };
}

function toPortalDto(a: AttachmentRecord): PortalAttachmentDto {
  // §9/D-A: portal rows are guaranteed messageId IS NOT NULL ∧ internalNoteId
  // IS NULL by the list predicate — fail loudly rather than emit a bad DTO.
  if (a.messageId === null) {
    throw new Error("PortalAttachmentDto invariant violated: messageId is null");
  }
  return {
    id: a.id,
    filename: a.filename,
    mimeType: a.mimeType,
    sizeBytes: a.sizeBytes,
    scanStatus: a.scanStatus,
    storageStatus: a.storageStatus,
    downloadAvailable:
      a.scanStatus === "CLEAN" &&
      a.storageStatus === "CLEAN" &&
      a.deletedAt === null,
    parentId: a.messageId,
    uploadedByType: a.uploadedByUserId ? "STAFF" : a.uploadedByCustomerId ? "CUSTOMER" : null,
    createdAt: a.createdAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// §5 metadata listing
// ---------------------------------------------------------------------------

export async function listAttachments(
  actor: DownloadActor,
  ticketId: string,
  portal: boolean
): Promise<{ attachments: (StaffAttachmentDto | PortalAttachmentDto)[] }> {
  const rows = await prisma.attachment.findMany({
    where: {
      ticketId,
      businessId: actor.businessId,
      deletedAt: null,
      ...(portal ? { messageId: { not: null }, internalNoteId: null } : {}),
    },
    select: ATTACHMENT_SELECT,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const dtos = rows.map((r) => (portal ? toPortalDto(r as AttachmentRecord) : toStaffDto(r as AttachmentRecord)));
  return { attachments: dtos };
}

// ---------------------------------------------------------------------------
// §4/§7/§8/§11 download
// ---------------------------------------------------------------------------

export interface DownloadReady {
  attachment: AttachmentRecord;
  stream: Readable;
  verifiedBytes: number;
}

/**
 * Runs authz-independent checks already guaranteed by route guards:
 * scoped lookup (404-hidden) → eligibility (409) → storage verify (503)
 * → readStream resolution → SUCCEEDED audit. Returns the resolved stream
 * for the controller to pipe. All failures before SUCCEEDED commit produce
 * REJECTED audit (in-scope requests only).
 */
export async function prepareDownload(
  actor: DownloadActor,
  ticketId: string,
  attachmentId: string,
  portal: boolean
): Promise<DownloadReady> {
  const att = await findScopedAttachment(actor, ticketId, attachmentId, portal);
  if (!att) throw notFound(); // hidden — no audit (§11.4)

  // §7.2 precedence: deletedAt already excluded by query (deletedAt:null).
  if (att.scanStatus !== "CLEAN" || att.storageStatus !== "CLEAN") {
    const { code } = rejectionCode(att);
    await auditDownloadRejected(att.businessId, att.id, actor, {
      ticketId,
      reason: code,
    });
    throw new AppError(409, code, "Attachment is not downloadable.");
  }

  // §8.2 step 1-2: stat ⇒ payload ∧ bytes=sizeBytes
  const storage = await getStorageService();
  const path = cleanPath(att.businessId, att.storageKey);
  let stat: StorageStat;
  try {
    stat = await storage.stat(path);
  } catch {
    await auditDownloadRejected(att.businessId, att.id, actor, {
      ticketId,
      reason: "STORAGE_UNAVAILABLE",
    });
    throw new AppError(503, "STORAGE_UNAVAILABLE", "Attachment storage is unavailable.");
  }
  if (stat.kind !== "payload" || stat.bytes !== att.sizeBytes) {
    await auditDownloadRejected(att.businessId, att.id, actor, {
      ticketId,
      reason: "STORAGE_VERIFY_FAILED",
    });
    throw new AppError(503, "STORAGE_UNAVAILABLE", "Attachment storage is unavailable.");
  }

  // §8.2 step 3: readStream resolution (pre-SUCCEEDED failure ⇒ REJECTED)
  let stream: Readable;
  try {
    stream = await storage.readStream(path);
  } catch {
    await auditDownloadRejected(att.businessId, att.id, actor, {
      ticketId,
      reason: "STORAGE_UNAVAILABLE",
    });
    throw new AppError(503, "STORAGE_UNAVAILABLE", "Attachment storage is unavailable.");
  }

  // §11.2 step 4: SUCCEEDED audit — fail closed; destroy stream on failure.
  // Contract: audit-write failure ⇒ 503 STORAGE_UNAVAILABLE, never a raw
  // 500, never bytes, SUCCEEDED remains uncommitted.
  try {
    await auditDownload(att.businessId, "ATTACHMENT_DOWNLOAD_SUCCEEDED", att.id, actor, {
      ticketId,
      filename: att.filename,
      sizeBytes: att.sizeBytes,
    });
  } catch (err) {
    stream.destroy();
    logAuditFailure("ATTACHMENT_DOWNLOAD_SUCCEEDED", att.id, att.businessId, err);
    throw new AppError(503, "STORAGE_UNAVAILABLE", "Attachment storage is unavailable.");
  }

  return { attachment: att, stream, verifiedBytes: stat.bytes };
}

// ---------------------------------------------------------------------------
// §12 staff logical delete + CDP
// ---------------------------------------------------------------------------

export interface DeleteResult {
  deleted: boolean;
}

/**
 * §12.1 — fenced logical delete + ATTACHMENT_DELETION_REQUESTED audit in one tx.
 * rc=0 ⇒ already deleted/nonexistent ⇒ caller maps to 404.
 */
export async function deleteAttachment(
  actor: DownloadActor,
  ticketId: string,
  attachmentId: string
): Promise<DeleteResult> {
  const result = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE "Attachment"
      SET "deletedAt"=now(), "deleteRequestedByUserId"=${actor.userId},
          "storageStatus"='DELETE_PENDING', "updatedAt"=now()
      WHERE "id"=${attachmentId} AND "businessId"=${actor.businessId}
        AND "ticketId"=${ticketId} AND "deletedAt" IS NULL
      RETURNING "id"
    `;
    if (rows.length === 0) return { deleted: false as const };
    await tx.auditLog.create({
      data: {
        businessId: actor.businessId,
        actorUserId: actor.userId,
        actorCustomerId: null,
        action: "ATTACHMENT_DELETION_REQUESTED",
        targetType: "ATTACHMENT",
        targetId: attachmentId,
        metadata: { ticketId } as Prisma.InputJsonValue,
      },
    });
    return { deleted: true as const };
  });
  if (!result.deleted) return result;

  // §12.2 — CDP record creation (6D.5 §8.6 verbatim semantics), post-commit
  // autocommit. The delete tx is the API success boundary (§16): a CDP
  // production failure — including identity mismatch — must NOT turn the
  // committed delete into a 500. Emit a structured anomaly and rely on the
  // 6D.5 §8.5 class-2 backfill sweep for recovery.
  try {
    await createCdpCleanupRecord(actor.businessId, attachmentId, "STAFF_DELETED");
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "attachment_cdp_production_failed",
        attachmentId,
        businessId: actor.businessId,
        errorClass: err instanceof Error ? err.name : "unknown",
      })
    );
  }
  return result;
}
