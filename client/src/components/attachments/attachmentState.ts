import type {
  AttachmentScanStatus,
  AttachmentStorageStatus,
  PortalAttachment,
  StaffAttachment,
} from "../../types/attachment";

/**
 * §10 lifecycle presentation precedence matrix (contract v0.2).
 * First matching row wins. A download affordance exists iff
 * `downloadAvailable === true` — everything else is non-interactive.
 */

export type AttachmentAudience = "staff" | "customer";

export type AttachmentViewState =
  | "ready" // CLEAN + CLEAN (+ downloadAvailable)
  | "scanning" // PENDING / SCANNING
  | "processing" // PROMOTION_PENDING / CLEAN+QUARANTINED / fallback
  | "finishing" // CLEAN + PROMOTION_PENDING → "Finishing security processing…"
  | "unavailable" // RECONCILIATION_REQUIRED
  | "infected" // INFECTED (terminal rejection)
  | "error"; // ERROR (scanner/infrastructure failure — NOT a rejection)

export interface AttachmentStateInfo {
  state: AttachmentViewState;
  /** Whether the chip may offer a download. */
  downloadable: boolean;
  /** Short badge label (null = no badge). */
  badge: string | null;
  badgeTone: "neutral" | "primary" | "success" | "warning" | "danger";
  /** Customer-facing status copy (null for ready state). */
  customerCopy: string | null;
  /** Staff-facing detail (raw statuses); null for ready. */
  staffDetail: string | null;
}

function stateInfo(
  state: AttachmentViewState,
  downloadable: boolean,
  badge: string | null,
  badgeTone: AttachmentStateInfo["badgeTone"],
  customerCopy: string | null,
  staffDetail: string | null
): AttachmentStateInfo {
  return { state, downloadable, badge, badgeTone, customerCopy, staffDetail };
}

export function attachmentState(
  att: Pick<
    StaffAttachment | PortalAttachment,
    "scanStatus" | "storageStatus" | "downloadAvailable"
  >
): AttachmentStateInfo {
  const scan = att.scanStatus as AttachmentScanStatus;
  const storage = att.storageStatus as AttachmentStorageStatus;

  // Row 1: deletedAt-set rows never reach the list (deletedAt:null predicate).
  // Row 2: reconciliation required.
  if (storage === "RECONCILIATION_REQUIRED") {
    return stateInfo(
      "unavailable",
      false,
      "Unavailable",
      "neutral",
      "Attachment unavailable — we're resolving an issue.",
      `storageStatus=${storage}`
    );
  }
  // Row 3: promotion pending (incl. CLEAN+PROMOTION_PENDING SC7 recovery).
  if (storage === "PROMOTION_PENDING") {
    return stateInfo(
      "finishing",
      false,
      "Processing",
      "primary",
      "Finishing security processing…",
      `scanStatus=${scan} storageStatus=${storage}`
    );
  }
  // Row 4: INFECTED — the only malware-rejection verdict (terminal).
  if (scan === "INFECTED") {
    return stateInfo(
      "infected",
      false,
      "Rejected",
      "danger",
      "Rejected by security scan.",
      "Infected — quarantined."
    );
  }
  // Row 5: ERROR — scanner/infrastructure failure, NOT a rejection.
  // May auto-transition ERROR→SCANNING→CLEAN (6D.5 §6.6).
  if (scan === "ERROR") {
    return stateInfo(
      "error",
      false,
      "Check failed",
      "warning",
      "Security check couldn't be completed — retrying automatically.",
      `scanStatus=${scan} storageStatus=${storage}`
    );
  }
  // Row 6: PENDING / SCANNING.
  if (scan === "PENDING" || scan === "SCANNING") {
    return stateInfo(
      "scanning",
      false,
      "Scanning",
      "primary",
      "Security check in progress…",
      `scanStatus=${scan}`
    );
  }
  // Row 7: downloadable — backend predicate is authoritative.
  if (att.downloadAvailable && scan === "CLEAN" && storage === "CLEAN") {
    return stateInfo("ready", true, null, "neutral", null, null);
  }
  // Row 8: fallback (e.g. CLEAN+QUARANTINED transient) — never downloadable.
  return stateInfo(
    "processing",
    false,
    "Processing",
    "neutral",
    "Processing…",
    `scanStatus=${scan} storageStatus=${storage}`
  );
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
