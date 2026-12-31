import { CheckCircle2, Loader2, RotateCcw, XCircle } from "lucide-react";
import { Badge } from "../ui/Badge";
import { formatBytes } from "./attachmentState";
import type { UploadItem } from "../../hooks/useStagedUploads";

interface AttachmentUploadStatusProps {
  items: UploadItem[];
  onRetry?: (id: string) => void;
}

/**
 * Per-file upload outcome list (v0.2 §8/§10). Progress is indeterminate —
 * "Uploading…" with an icon; outcomes are independent per file.
 */
export function AttachmentUploadStatus({ items, onRetry }: AttachmentUploadStatusProps) {
  if (items.length === 0) return null;

  return (
    <ul className="flex flex-col gap-space-2" aria-label="Attachment upload status">
      {items.map((item) => (
        <li
          key={item.id}
          className="flex flex-wrap items-center gap-space-2 rounded border border-border bg-surface px-space-3 py-space-2"
          data-upload-status={item.status}
        >
          <span className="font-support text-support-sm text-on-surface truncate max-w-[14rem]">
            {item.file.name}
          </span>
          <span className="font-support text-support-sm text-secondary-text tabular-nums">
            {formatBytes(item.file.size)}
          </span>

          {item.status === "queued" && (
            <Badge tone="neutral">Queued</Badge>
          )}
          {(item.status === "uploading" || item.status === "waiting") && (
            <span className="inline-flex items-center gap-1 font-support text-support-sm text-secondary-text" role="status">
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              {item.status === "waiting" ? "Retrying shortly…" : "Uploading…"}
            </span>
          )}
          {item.status === "done" && (
            <span className="inline-flex items-center gap-1 font-support text-support-sm text-status-resolved-text" role="status">
              <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
              Uploaded — security check pending
            </span>
          )}
          {item.status === "failed" && (
            <span className="inline-flex items-center gap-2">
              <span className="inline-flex items-center gap-1 font-support text-support-sm text-status-urgent-text" role="alert">
                <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                {item.error ?? "Upload failed"}
              </span>
              {onRetry && (
                <button
                  type="button"
                  onClick={() => onRetry(item.id)}
                  className="inline-flex items-center gap-1 rounded border border-border bg-card px-space-2 py-0.5 font-support text-support-sm text-on-card hover:bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <RotateCcw className="w-3 h-3" aria-hidden="true" />
                  Retry
                </button>
              )}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
