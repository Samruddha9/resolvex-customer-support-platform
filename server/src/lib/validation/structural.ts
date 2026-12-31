/**
 * Stage 6D.3 — minimal structural validation per contract §17.
 * Signature-level checks ONLY; deep parsing is explicitly deferred.
 */

import type { AllowedFormat } from "./mime-map";

export type StructuralResult = { ok: true } | { ok: false; reason: string };

const ok: StructuralResult = { ok: true };
const bad = (reason: string): StructuralResult => ({ ok: false, reason });

/** PDF — %PDF- header (sniffed) + "%%EOF" within last 1 KB. */
export function validatePdfStructure(buf: Buffer): StructuralResult {
  const tail = buf.subarray(Math.max(0, buf.length - 1024));
  if (!tail.includes("%%EOF")) return bad("missing %%EOF in last 1 KB");
  return ok;
}

/** JPEG — SOI (sniffed) + FFD9 EOI marker at end. */
export function validateJpegStructure(buf: Buffer): StructuralResult {
  const n = buf.length;
  if (n < 4 || buf[n - 2] !== 0xff || buf[n - 1] !== 0xd9) {
    return bad("missing FFD9 EOI");
  }
  return ok;
}

/** PNG — signature (sniffed) + IHDR chunk + IEND chunk present. */
export function validatePngStructure(buf: Buffer): StructuralResult {
  // IHDR: bytes 12..15 must be "IHDR" (8B sig + 4B length + 4B type).
  if (buf.length < 33 || buf.subarray(12, 16).toString("latin1") !== "IHDR") {
    return bad("missing IHDR");
  }
  // IEND chunk type bytes 49 45 4E 44 within the final 16 bytes.
  const tail = buf.subarray(Math.max(0, buf.length - 16));
  let found = false;
  for (let i = 0; i + 4 <= tail.length; i++) {
    if (
      tail[i] === 0x49 &&
      tail[i + 1] === 0x45 &&
      tail[i + 2] === 0x4e &&
      tail[i + 3] === 0x44
    ) {
      found = true;
      break;
    }
  }
  if (!found) return bad("missing IEND");
  return ok;
}

/** WebP — RIFF size consistent ±1000 B + VP8-chunk FourCC (VP8 / VP8L / VP8X). */
export function validateWebpStructure(buf: Buffer): StructuralResult {
  if (buf.length < 20) return bad("truncated WebP");
  const riffSize = buf.readUInt32LE(4);
  const expected = riffSize + 8;
  if (Math.abs(buf.length - expected) > 1000) {
    return bad("RIFF size inconsistent");
  }
  const fourcc = buf.subarray(12, 16).toString("latin1");
  if (!["VP8 ", "VP8L", "VP8X"].includes(fourcc)) {
    return bad("missing VP8 chunk");
  }
  return ok;
}

/** Dispatch §17 minimal structural check by sniffed format. */
export function validateStructure(format: AllowedFormat, buf: Buffer): StructuralResult {
  switch (format) {
    case "pdf":
      return validatePdfStructure(buf);
    case "jpg":
    case "jpeg":
      return validateJpegStructure(buf);
    case "png":
      return validatePngStructure(buf);
    case "webp":
      return validateWebpStructure(buf);
    // txt → §16.6 (handled by caller); docx → §16.7 (gated, handled by caller)
    default:
      return ok;
  }
}
