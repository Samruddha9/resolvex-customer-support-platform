import { useCallback, useRef, useState } from "react";
import { ApiError } from "../services/api";
import { newIdempotencyKey } from "../services/attachments";
import type { StagedFile } from "../components/attachments/AttachmentPicker";
import type { UploadedAttachment } from "../types/attachment";

/**
 * Staged per-file upload state machine (6D.7 contract v0.2 §8).
 *
 * Binding rules implemented here:
 *  - One idempotency key per staged file per upload parent (OI-2); the key
 *    is generated once at staging and reused for EVERY retry of that file —
 *    including uncertain outcomes (network errors, timeouts, lost responses)
 *    and 409 ATTACHMENT_UPLOAD_IN_PROGRESS backoff (same key, honors
 *    Retry-After). A new key is only ever minted for a newly staged file.
 *  - Uploads run sequentially; each file's outcome is independent.
 *  - The customer/staff message is created exactly once by the caller
 *    BEFORE uploads begin; retries here never resubmit it.
 */

export type UploadItemStatus =
  | "queued"
  | "uploading"
  | "waiting" // 409 ATTACHMENT_UPLOAD_IN_PROGRESS backoff
  | "done"
  | "failed";

export interface UploadItem extends StagedFile {
  status: UploadItemStatus;
  error: string | null;
  /** Set on success — the created attachment metadata. */
  attachment: UploadedAttachment | null;
}

export type UploadFn = (file: File, idempotencyKey: string) => Promise<{
  attachments: UploadedAttachment[];
  idempotency: { replayed: boolean };
}>;

const MAX_IN_PROGRESS_ATTEMPTS = 3;

function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return "Upload failed. Check your connection and try again.";
}

function backoffMs(retryAfterSeconds: number | undefined): number {
  const s = retryAfterSeconds ?? 5;
  return Math.min(Math.max(s, 1), 30) * 1000;
}

export function useStagedUploads() {
  const [items, setItems] = useState<UploadItem[]>([]);
  const itemsRef = useRef<UploadItem[]>([]);
  itemsRef.current = items;

  const patch = useCallback((id: string, p: Partial<UploadItem>) => {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...p } : it)));
  }, []);

  const stageFiles = useCallback((files: File[]) => {
    setItems((prev) => [
      ...prev,
      ...files.map((file) => ({
        id: crypto.randomUUID(),
        file,
        idempotencyKey: newIdempotencyKey(),
        status: "queued" as const,
        error: null,
        attachment: null,
      })),
    ]);
  }, []);

  const removeStaged = useCallback((id: string) => {
    setItems((prev) => prev.filter((it) => it.id !== id || it.status === "uploading" || it.status === "waiting"));
  }, []);

  /**
   * One upload attempt for a single item, including bounded 409 backoff.
   * Always uses the item's bound idempotencyKey — never a new one.
   */
  const attempt = useCallback(
    async (item: UploadItem, upload: UploadFn): Promise<void> => {
      let inProgressRetries = 0;
      for (;;) {
        patch(item.id, { status: "uploading", error: null });
        try {
          const result = await upload(item.file, item.idempotencyKey);
          const att = result.attachments[0] ?? null;
          patch(item.id, { status: "done", attachment: att });
          return;
        } catch (err) {
          const code = err instanceof ApiError ? err.code : null;
          const retryAfter =
            err instanceof ApiError
              ? (err as ApiError & { retryAfterSeconds?: number }).retryAfterSeconds
              : undefined;
          if (code === "ATTACHMENT_UPLOAD_IN_PROGRESS" && inProgressRetries < MAX_IN_PROGRESS_ATTEMPTS) {
            inProgressRetries += 1;
            patch(item.id, { status: "waiting", error: null });
            await new Promise((r) => setTimeout(r, backoffMs(retryAfter)));
            continue; // same idempotencyKey — never a new identity
          }
          patch(item.id, { status: "failed", error: errorMessage(err) });
          return;
        }
      }
    },
    [patch]
  );

  /**
   * Sequentially upload items. `onlyIds` scopes the batch (e.g. the files
   * staged for THIS reply); without it, all queued/failed items upload.
   * Failed items bound to earlier parents are never swept into a new batch.
   */
  const uploadAll = useCallback(
    async (upload: UploadFn, onlyIds?: ReadonlySet<string>) => {
      const snapshot = itemsRef.current.filter(
        (it) =>
          (it.status === "queued" || it.status === "failed") &&
          (onlyIds === undefined || onlyIds.has(it.id))
      );
      for (const item of snapshot) {
        await attempt(item, upload);
      }
    },
    [attempt]
  );

  const retryItem = useCallback(
    async (id: string, upload: UploadFn) => {
      const item = itemsRef.current.find((it) => it.id === id);
      if (!item || item.status === "uploading" || item.status === "waiting" || item.status === "done") return;
      await attempt(item, upload);
    },
    [attempt]
  );

  const hasUnfinished = items.some(
    (it) => it.status === "queued" || it.status === "uploading" || it.status === "waiting"
  );

  /**
   * True only while a batch is actively in flight (uploading/waiting).
   * Queued items must NOT disable staging — users can still add up to the
   * file cap and remove queued files before the reply is sent (B-1 fix).
   */
  const isUploading = items.some(
    (it) => it.status === "uploading" || it.status === "waiting"
  );

  /** Called by the parent after a successful reply+upload cycle to reset. */
  const clearFinished = useCallback(() => {
    setItems((prev) => prev.filter((it) => it.status !== "done"));
  }, []);

  return {
    items,
    stageFiles,
    removeStaged,
    uploadAll,
    retryItem,
    clearFinished,
    hasUnfinished,
    isUploading,
  };
}

export type { StagedFile };
