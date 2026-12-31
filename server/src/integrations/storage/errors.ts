/**
 * Stage 6D.3 — storage error taxonomy (contract §7.3, §22).
 * CLOSED set — do not extend without contract amendment.
 */

export type StorageErrorCode =
  | "NOT_FOUND"
  | "EXISTS"
  | "TOMBSTONE_PRESENT"
  | "CONTENT_MISMATCH"
  | "INVALID_MARKER"
  | "PERMISSION"
  | "VOLUME"
  | "DISK_FULL"
  | "TIMEOUT_AMBIGUOUS"
  | "PROVIDER_UNSUPPORTED"
  | "INTERNAL"
  | "CONTEXT_MISMATCH";

export class StorageError extends Error {
  readonly code: StorageErrorCode;

  constructor(code: StorageErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "StorageError";
    this.code = code;
  }

  /**
   * §13.3/§11.4 — a timeout NEVER proves the underlying operation stopped.
   * TIMEOUT_AMBIGUOUS marks outcomes where the op may or may not have
   * committed; callers MUST resolve via exists/stat before retrying.
   */
  isAmbiguous(): boolean {
    return this.code === "TIMEOUT_AMBIGUOUS";
  }
}

export function isStorageError(err: unknown): err is StorageError {
  return err instanceof StorageError;
}

/** Map a Node fs error to the taxonomy where a mapping exists. */
export function mapFsError(err: unknown, fallback: StorageErrorCode = "INTERNAL"): StorageError {
  if (isStorageError(err)) return err;
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  switch (code) {
    case "ENOENT":
      return new StorageError("NOT_FOUND", "path does not exist", { cause: err });
    case "EEXIST":
      return new StorageError("EXISTS", "destination already exists", { cause: err });
    case "EXDEV":
      return new StorageError("VOLUME", "cross-volume operation rejected", { cause: err });
    case "ENOSPC":
      return new StorageError("DISK_FULL", "no space left on device", { cause: err });
    case "EACCES":
    case "EPERM":
      return new StorageError("PERMISSION", "permission denied", { cause: err });
    case "EISDIR":
    case "ENOTDIR":
      return new StorageError("INTERNAL", `not a usable path component: ${code}`, { cause: err });
    default:
      return new StorageError(fallback, code ?? "unknown fs error", { cause: err });
  }
}
