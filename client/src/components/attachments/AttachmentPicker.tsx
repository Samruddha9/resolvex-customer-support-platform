import { useRef, useState, type ChangeEvent } from "react";
import { Paperclip, X } from "lucide-react";
import { formatBytes } from "./attachmentState";

/** Client-side display limits mirroring 6D.4 server rules (server stays authoritative). */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_STAGED_FILES = 5;

export interface StagedFile {
  /** Client-generated row id (not the idempotency key). */
  id: string;
  file: File;
  /** Idempotency key bound to this file+parent for its lifetime (v0.2 §8.3/OI-2). */
  idempotencyKey: string;
}

interface AttachmentPickerProps {
  staged: StagedFile[];
  onStage: (files: File[]) => void;
  onRemove: (id: string) => void;
  disabled?: boolean;
  /** aria-label for the pick button. */
  ariaLabel?: string;
}

/**
 * File staging control. Enforces only client-side display checks
 * (per-file ≤10 MB, staged count ≤5); the server remains authoritative
 * for all validation. Does NOT implement cumulative per-parent limits
 * (retained 6D.4 observation — server rejections surface normally).
 */
export function AttachmentPicker({
  staged,
  onStage,
  onRemove,
  disabled = false,
  ariaLabel = "Attach files",
}: AttachmentPickerProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = ""; // allow re-picking the same file
    if (files.length === 0) return;

    const oversized = files.find((f) => f.size > MAX_FILE_BYTES);
    if (oversized) {
      setError(`"${oversized.name}" exceeds the 10 MB per-file limit.`);
      return;
    }
    const remaining = MAX_STAGED_FILES - staged.length;
    if (remaining <= 0) {
      setError(`You can attach up to ${MAX_STAGED_FILES} files per reply.`);
      return;
    }
    if (files.length > remaining) {
      setError(`You can attach up to ${MAX_STAGED_FILES} files per reply.`);
      return;
    }
    setError(null);
    onStage(files);
  };

  return (
    <div className="flex flex-col gap-space-2">
      <input
        ref={inputRef}
        type="file"
        multiple
        className="hidden"
        onChange={handleChange}
        aria-hidden="true"
        tabIndex={-1}
      />
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        disabled={disabled}
        className="inline-flex items-center gap-space-2 rounded border border-border bg-card px-space-4 py-space-2 font-body text-body-medium text-on-card hover:bg-subtle disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        aria-label={ariaLabel}
      >
        <Paperclip className="w-4 h-4 text-secondary-text" aria-hidden="true" />
        <span>Attach file</span>
      </button>

      {staged.length > 0 && (
        <ul className="flex flex-col gap-space-1" aria-label="Staged files">
          {staged.map((s) => (
            <li
              key={s.id}
              className="inline-flex items-center gap-space-2 rounded border border-border bg-surface px-space-2 py-1 font-support text-support-sm text-on-surface"
            >
              <span className="truncate max-w-[14rem]">{s.file.name}</span>
              <span className="text-secondary-text tabular-nums">{formatBytes(s.file.size)}</span>
              <button
                type="button"
                onClick={() => onRemove(s.id)}
                disabled={disabled}
                aria-label={`Remove ${s.file.name}`}
                className="rounded p-0.5 text-secondary-text hover:text-status-urgent-text disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {error && (
        <p className="font-support text-support-sm text-status-urgent-text" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
