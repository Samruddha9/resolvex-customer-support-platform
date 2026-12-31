/**
 * Stage 6D.3 — filename validation (contract §16.2).
 * Basename only; reject CR/LF/NUL/empty; ≤255 code points; metadata only —
 * client filenames are NEVER path components (§9).
 */

import { LIMITS } from "./limits";

export type FilenameResult =
  | { ok: true; sanitized: string }
  | { ok: false; reason: string };

/**
 * Reduce to basename and validate. Rejects path separators, drive/UNC
 * forms, control characters, empty result, and over-length names.
 * Returns the sanitized basename (never used as a storage path component).
 */
export function sanitizeFilename(input: string): FilenameResult {
  if (typeof input !== "string" || input.length === 0) {
    return { ok: false, reason: "empty filename" };
  }
  // Reject control characters anywhere in the raw input first.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(input)) {
    return { ok: false, reason: "control character in filename" };
  }
  // Basename only — strip any directory components (both separators).
  const normalized = input.replace(/\\/g, "/");
  const base = normalized.slice(normalized.lastIndexOf("/") + 1);
  if (base.length === 0 || base === "." || base === "..") {
    return { ok: false, reason: "empty or dot basename" };
  }
  // Code-point length (not UTF-16 units).
  const cps = [...base].length;
  if (cps > LIMITS.FILENAME_MAX_CODEPOINTS) {
    return { ok: false, reason: "filename exceeds 255 code points" };
  }
  return { ok: true, sanitized: base };
}
