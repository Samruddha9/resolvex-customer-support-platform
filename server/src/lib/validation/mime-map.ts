/**
 * Stage 6D.3 — extension ↔ MIME agreement map (contract §16.3).
 * Allowed formats: pdf, jpg, jpeg, png, webp, txt, docx.
 */

export type AllowedFormat = "pdf" | "jpg" | "jpeg" | "png" | "webp" | "txt" | "docx";

/** Canonical MIME per format (docx is the full OOXML main-document type). */
export const FORMAT_MIME: Record<AllowedFormat, string> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  txt: "text/plain",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml",
};

/** Filename extension (lowercase, no dot) → format. */
const EXT_TO_FORMAT: Record<string, AllowedFormat> = {
  pdf: "pdf",
  jpg: "jpg",
  jpeg: "jpeg",
  png: "png",
  webp: "webp",
  txt: "txt",
  docx: "docx",
};

/** MIME → format (exact match required for agreement). */
const MIME_TO_FORMAT: Record<string, AllowedFormat> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "text/plain": "txt",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml": "docx",
  // Common client aliases that still resolve to the same format.
  "application/x-pdf": "pdf",
};

export function formatForExtension(extLower: string): AllowedFormat | null {
  return EXT_TO_FORMAT[extLower] ?? null;
}

export function formatForMime(mime: string): AllowedFormat | null {
  return MIME_TO_FORMAT[mime.trim().toLowerCase()] ?? null;
}

export function extensionOf(filename: string): string {
  const i = filename.lastIndexOf(".");
  if (i < 0 || i === filename.length - 1) return "";
  return filename.slice(i + 1).toLowerCase();
}

/** Canonical verified MIME string for a format (jpg/jpeg both → image/jpeg). */
export function canonicalMime(format: AllowedFormat): string {
  return FORMAT_MIME[format];
}
