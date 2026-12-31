/**
 * Stage 6D.3 — durable-authority resolution (contract §7.2/§7.4).
 *
 * The StorageService MUST verify every mutation context against the
 * durable row BEFORE any filesystem access — fail closed on mismatch.
 * This module defines the resolver seam (DB-free interface) plus the
 * Prisma-backed implementation used in production wiring.
 *
 * Token/lease semantics (verified v1.10):
 *  - tokens generated once per attempt/claim/scan grant; renewal extends
 *    expiry WITHOUT rotating the token;
 *  - terminal transitions NULL the tokens;
 *  - stale = status change | token cleared/rotated | lease expiry.
 */

import { prisma } from "../../lib/prisma";

// ---------------------------------------------------------------------------
// Resolver contract (row projections — only fields authority needs)
// ---------------------------------------------------------------------------

export interface AttemptAuthority {
  status: string;
  leaseToken: string | null;
  leaseExpiresAt: Date | null;
}

export interface AttachmentAuthority {
  businessId: string;
  storageKey: string;
  storageStatus: string;
  scanLeaseToken: string | null;
  scanLeaseExpiresAt: Date | null;
}

export interface CleanupAuthority {
  businessId: string;
  storageKey: string;
  attemptId: string;
  status: string;
  claimToken: string | null;
  leaseExpiresAt: Date | null;
}

/**
 * §7.2 B2 owner-row lookup result.
 *  - "found": row exists (businessId reported for CASE 4 cross-tenant check,
 *    terminal flag for CASE 1).
 *  - "absent": lookup executed, zero rows (CASE 2 candidate).
 *  - "error": lookup failed/unreachable (CASE 3 — always DENY).
 */
export type OwnerLookup =
  | { state: "found"; businessId: string; terminal: boolean }
  | { state: "absent" }
  | { state: "error" };

export interface AuthorityResolver {
  /**
   * Attempt authority for (businessId, attemptId) AND the immutable
   * StorageObjectKey binding (businessId, storageKey, attemptId).
   * Returns null when the attempt row is absent OR the key binding is absent
   * (no registered key ⇒ no authority over that key's paths).
   */
  getAttemptAuthority(
    businessId: string,
    attemptId: string,
    storageKey: string
  ): Promise<AttemptAuthority | null>;

  getAttachmentAuthority(
    businessId: string,
    attachmentId: string
  ): Promise<AttachmentAuthority | null>;

  getCleanupAuthority(
    businessId: string,
    cleanupRecordId: string
  ): Promise<CleanupAuthority | null>;

  /**
   * B2 owner-row lookup for TerminalSweepContext — by ownerKind+ownerId,
   * WITHOUT businessId pre-filter so CASE 4 (cross-business) is detectable.
   */
  lookupOwnerRow(ownerKind: "attachment" | "cleanup", ownerId: string): Promise<OwnerLookup>;

  /**
   * §8.1.2 support: does a StorageObjectKey binding exist for
   * (businessId, storageKey, attemptId)? Used by ScanContext staging deletes
   * (R4) where the attemptId comes from the path, not the context.
   */
  stagingAttemptBound(
    businessId: string,
    storageKey: string,
    attemptId: string
  ): Promise<boolean>;
}

// ---------------------------------------------------------------------------
// Terminal-state definitions (contract §7.2 CASE 1 "TERMINAL/DELETED-lifecycle")
// ---------------------------------------------------------------------------

/** AttachmentUploadAttempt terminal statuses (schema enum). */
export const ATTEMPT_TERMINAL = new Set(["COMPLETED", "FAILED", "EXPIRED", "SUPERSEDED"]);
/** Attachment terminal lifecycle state. */
export const ATTACHMENT_TERMINAL_STORAGE = new Set(["DELETED"]);
/** AttachmentCleanupRecord terminal state. Records are deletable (no
 *  DELETE restriction in the 6D.2 schema) — "terminal" for CASE 1 means
 *  COMPLETED lifecycle; an ABSENT cln row is a CASE 2 candidate evaluated
 *  under the same dual tombstone-v1 predicate as attachments (§7.2). */
export const CLEANUP_TERMINAL = new Set(["COMPLETED"]);

// ---------------------------------------------------------------------------
// Prisma implementation
// ---------------------------------------------------------------------------

export class PrismaAuthorityResolver implements AuthorityResolver {
  async getAttemptAuthority(
    businessId: string,
    attemptId: string,
    storageKey: string
  ): Promise<AttemptAuthority | null> {
    const [attempt, binding] = await Promise.all([
      prisma.attachmentUploadAttempt.findFirst({
        where: { id: attemptId, businessId },
        select: { status: true, leaseToken: true, leaseExpiresAt: true },
      }),
      prisma.storageObjectKey.findFirst({
        where: { businessId, key: storageKey, attemptId },
        select: { key: true },
      }),
    ]);
    if (!attempt || !binding) return null;
    return attempt;
  }

  async getAttachmentAuthority(
    businessId: string,
    attachmentId: string
  ): Promise<AttachmentAuthority | null> {
    return prisma.attachment.findFirst({
      where: { id: attachmentId, businessId },
      select: {
        businessId: true,
        storageKey: true,
        storageStatus: true,
        scanLeaseToken: true,
        scanLeaseExpiresAt: true,
      },
    });
  }

  async getCleanupAuthority(
    businessId: string,
    cleanupRecordId: string
  ): Promise<CleanupAuthority | null> {
    return prisma.attachmentCleanupRecord.findFirst({
      where: { id: cleanupRecordId, businessId },
      select: {
        businessId: true,
        storageKey: true,
        attemptId: true,
        status: true,
        claimToken: true,
        leaseExpiresAt: true,
      },
    });
  }

  async lookupOwnerRow(
    ownerKind: "attachment" | "cleanup",
    ownerId: string
  ): Promise<OwnerLookup> {
    try {
      if (ownerKind === "attachment") {
        const row = await prisma.attachment.findUnique({
          where: { id: ownerId },
          select: { businessId: true, storageStatus: true },
        });
        if (!row) return { state: "absent" };
        return {
          state: "found",
          businessId: row.businessId,
          terminal: ATTACHMENT_TERMINAL_STORAGE.has(row.storageStatus),
        };
      }
      const row = await prisma.attachmentCleanupRecord.findUnique({
        where: { id: ownerId },
        select: { businessId: true, status: true },
      });
      if (!row) return { state: "absent" };
      return {
        state: "found",
        businessId: row.businessId,
        terminal: CLEANUP_TERMINAL.has(row.status),
      };
    } catch {
      return { state: "error" };
    }
  }

  async stagingAttemptBound(
    businessId: string,
    storageKey: string,
    attemptId: string
  ): Promise<boolean> {
    const row = await prisma.storageObjectKey.findFirst({
      where: { businessId, key: storageKey, attemptId },
      select: { key: true },
    });
    return row !== null;
  }
}
