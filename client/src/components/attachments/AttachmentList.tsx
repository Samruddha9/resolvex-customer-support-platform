import { AttachmentChip } from "./AttachmentChip";
import type { AttachmentAudience } from "./attachmentState";
import type { PortalAttachment, StaffAttachment } from "../../types/attachment";

interface AttachmentListProps {
  attachments: Array<StaffAttachment | PortalAttachment>;
  audience: AttachmentAudience;
  onDownload?: (attachment: StaffAttachment | PortalAttachment) => void;
  /** Staff-only: called with the attachment pending deletion. */
  onDeleteRequest?: (attachment: StaffAttachment | PortalAttachment) => void;
  deletingId?: string | null;
  downloadingId?: string | null;
  /** Optional heading (e.g. "Attachments"). */
  label?: string;
}

/**
 * Renders a group of attachment chips (already filtered to one parent —
 * message or internal note). Empty list renders nothing; callers show
 * their own empty state when appropriate.
 */
export function AttachmentList({
  attachments,
  audience,
  onDownload,
  onDeleteRequest,
  deletingId = null,
  downloadingId = null,
  label,
}: AttachmentListProps) {
  if (attachments.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-space-2" aria-label={label ?? "Attachments"}>
      {attachments.map((att) => (
        <AttachmentChip
          key={att.id}
          attachment={att}
          audience={audience}
          onDownload={onDownload}
          onDelete={audience === "staff" ? onDeleteRequest : undefined}
          deleting={deletingId === att.id}
          downloadPending={downloadingId === att.id}
        />
      ))}
    </div>
  );
}
