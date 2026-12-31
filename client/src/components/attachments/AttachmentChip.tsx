import { Download, Paperclip, Trash2 } from "lucide-react";
import { Badge } from "../ui/Badge";
import {
  attachmentState,
  formatBytes,
  type AttachmentAudience,
} from "./attachmentState";
import type { PortalAttachment, StaffAttachment } from "../../types/attachment";

interface AttachmentChipProps {
  attachment: StaffAttachment | PortalAttachment;
  audience: AttachmentAudience;
  /** Called for downloadable chips; parent handles the fetch. */
  onDownload?: (attachment: StaffAttachment | PortalAttachment) => void;
  /** Staff-only delete affordance; omit for customer audience. */
  onDelete?: (attachment: StaffAttachment | PortalAttachment) => void;
  deleting?: boolean;
  downloadPending?: boolean;
}

/**
 * Single attachment chip per §10 matrix + Stitch chip design. Download is
 * offered iff the backend `downloadAvailable` predicate is true; all other
 * states render non-interactive with badge + copy (no color-only cues).
 */
export function AttachmentChip({
  attachment,
  audience,
  onDownload,
  onDelete,
  deleting = false,
  downloadPending = false,
}: AttachmentChipProps) {
  const info = attachmentState(attachment);
  const size = formatBytes(attachment.sizeBytes);
  const label = `${attachment.filename} (${size})`;
  const statusText =
    audience === "staff" && info.staffDetail ? info.staffDetail : info.customerCopy;

  const chipClass =
    "inline-flex items-center gap-space-2 rounded border border-border bg-surface px-space-2 py-1 font-support text-support-sm text-on-surface max-w-full";

  return (
    <span className="inline-flex flex-wrap items-center gap-space-2" data-attachment-id={attachment.id} data-state={info.state}>
      {info.downloadable && onDownload ? (
        <button
          type="button"
          onClick={() => onDownload(attachment)}
          disabled={downloadPending}
          className={`${chipClass} hover:bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-60`}
          aria-label={`Download ${attachment.filename}`}
        >
          <Paperclip className="w-3.5 h-3.5 text-secondary-text shrink-0" aria-hidden="true" />
          <span className="truncate max-w-[16rem]">{label}</span>
          <Download className="w-3.5 h-3.5 text-secondary-text shrink-0" aria-hidden="true" />
        </button>
      ) : (
        <span className={chipClass} aria-label={`${label} — ${statusText ?? "unavailable"}`}>
          <Paperclip className="w-3.5 h-3.5 text-secondary-text shrink-0" aria-hidden="true" />
          <span className="truncate max-w-[16rem]">{label}</span>
          {info.badge && <Badge tone={info.badgeTone}>{info.badge}</Badge>}
        </span>
      )}

      {statusText && !info.downloadable && (
        <span className="font-support text-support-sm text-secondary-text">{statusText}</span>
      )}

      {audience === "staff" && onDelete && (
        <button
          type="button"
          onClick={() => onDelete(attachment)}
          disabled={deleting}
          className="inline-flex items-center gap-1 rounded border border-border bg-card px-space-2 py-1 font-support text-support-sm text-secondary-text hover:text-status-urgent-text hover:bg-subtle disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          aria-label={`Delete ${attachment.filename}`}
        >
          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
          <span>{deleting ? "Deleting…" : "Delete"}</span>
        </button>
      )}
    </span>
  );
}
