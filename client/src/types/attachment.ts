/**
 * Attachment DTOs — Stage 6D.7 contract v0.2.
 * Base: GET /api/v1/tickets/:ticketId/attachments (staff) and
 * GET /api/v1/portal/tickets/:ticketId/attachments (customer portal),
 * plus the 6D.4 upload endpoints and 6D.6 download/delete endpoints.
 * Enum values are backend literals; UI state mapping lives in
 * components/attachments/attachmentState.ts.
 */

export type AttachmentScanStatus =
  | "PENDING"
  | "SCANNING"
  | "CLEAN"
  | "INFECTED"
  | "ERROR";

export type AttachmentStorageStatus =
  | "QUARANTINED"
  | "PROMOTION_PENDING"
  | "CLEAN"
  | "DELETE_PENDING"
  | "DELETED"
  | "RECONCILIATION_REQUIRED";

export type AttachmentParentType = "MESSAGE" | "INTERNAL_NOTE";
export type AttachmentUploaderType = "STAFF" | "CUSTOMER";

/** Staff metadata DTO — includes parentType/parentId for grouping. */
export interface StaffAttachment {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  scanStatus: AttachmentScanStatus;
  storageStatus: AttachmentStorageStatus;
  /** Advisory only — the download endpoint re-verifies eligibility. */
  downloadAvailable: boolean;
  parentType: AttachmentParentType | null;
  parentId: string | null;
  uploadedByType: AttachmentUploaderType | null;
  createdAt: string;
}

/**
 * Customer portal DTO — parentId is always a customer-visible Message.id
 * (6D.7 D-A); internal-note attachments are structurally excluded.
 */
export interface PortalAttachment {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  scanStatus: AttachmentScanStatus;
  storageStatus: AttachmentStorageStatus;
  downloadAvailable: boolean;
  parentId: string;
  uploadedByType: AttachmentUploaderType | null;
  createdAt: string;
}

export interface StaffAttachmentListResponse {
  attachments: StaffAttachment[];
}

export interface PortalAttachmentListResponse {
  attachments: PortalAttachment[];
}

/** Single element of the 6D.4 upload 201 response `attachments[]`. */
export interface UploadedAttachment {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  scanStatus: AttachmentScanStatus;
  storageStatus: AttachmentStorageStatus;
  downloadAvailable: boolean;
  createdAt: string;
}

export interface AttachmentUploadResponse {
  attachments: UploadedAttachment[];
  parent: { type: AttachmentParentType; id: string; ticketId: string };
  idempotency: { replayed: boolean };
}

export interface AttachmentDeleteResponse {
  deleted: boolean;
}
