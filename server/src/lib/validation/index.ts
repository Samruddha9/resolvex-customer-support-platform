/**
 * Stage 6D.3 — file-content validation pipeline (contract §16.1).
 *
 *   bytes + clientFilename + clientMime + declaredSize
 *    → 1. envelope (§18) → 2. filename (§16.2) → 2b. reserved-magic (§12.1)
 *    → 3. magic sniff (§16.5) → 4. executable screen (§16.4)
 *    → 5. structural (§17) → 6. agreement (§16.3)
 *    → { verifiedMime, sanitizedFilename, sizeBytes }
 *
 * Fail closed at every stage. DOCX reaches §16.7 which is dependency-gated
 * → normative fail-closed reject (§16.7.6).
 */

import { LIMITS } from "./limits";
import { sanitizeFilename } from "./filename";
import {
  canonicalMime,
  extensionOf,
  formatForExtension,
  formatForMime,
  type AllowedFormat,
} from "./mime-map";
import { hasExecutableSignature, sniffSignature } from "./magic";
import { validateStructure } from "./structural";
import { validateTxt } from "./txt";
import { validateDocx } from "./docx";
import { TOMBSTONE_MAGIC } from "../../integrations/storage/tombstone";

export interface UploadValidationInput {
  data: Buffer;
  filename: string;
  /** Client-declared MIME (agreement check §16.3). */
  declaredMime: string;
  /** Client-declared size — must equal actual bytes when provided. */
  declaredSize?: number;
}

export type UploadValidationResult =
  | {
      ok: true;
      verifiedMime: string;
      sanitizedFilename: string;
      sizeBytes: number;
    }
  | { ok: false; stage: string; reason: string };

const fail = (stage: string, reason: string): UploadValidationResult => ({
  ok: false,
  stage,
  reason,
});

export function validateUpload(input: UploadValidationInput): UploadValidationResult {
  const { data, filename, declaredMime, declaredSize } = input;

  // 1. Envelope (§18 per-file caps; parent/envelope caps are 6D.5 scope).
  if (data.length > LIMITS.MAX_FILE_BYTES) {
    return fail("envelope", "file exceeds 10 MB");
  }
  if (declaredSize !== undefined && declaredSize !== data.length) {
    return fail("envelope", "declared size ≠ actual bytes");
  }

  // 2. Filename (§16.2).
  const fn = sanitizeFilename(filename);
  if (!fn.ok) return fail("filename", fn.reason);

  // 2b. Reserved-magic screen (§12.1 collision policy / §16.1 step 2b).
  const magicLen = Math.min(data.length, TOMBSTONE_MAGIC.length);
  if (magicLen === TOMBSTONE_MAGIC.length && data.subarray(0, magicLen).equals(TOMBSTONE_MAGIC)) {
    return fail("reserved-magic", "content begins with reserved tombstone magic");
  }

  // 3. Magic sniff (§16.5).
  const sniff = sniffSignature(data);

  // 4. Executable screen (§16.4 Check A — ANYWHERE in first 4096 B).
  if (hasExecutableSignature(data)) {
    return fail("executable-screen", "executable signature detected");
  }

  // 5. Structural (§17) + format resolution.
  let detected: AllowedFormat | null = null;
  if (sniff.kind === "signature") {
    detected = sniff.format;
  } else {
    // TXT via elimination: no signature matched → must validate as TXT.
    const t = validateTxt(data);
    if (!t.ok) return fail("structural-txt", t.reason);
    detected = "txt";
  }

  if (detected === "txt") {
    // Already validated above when reached via elimination; re-validate is
    // harmless and keeps the path explicit.
    const t = validateTxt(data);
    if (!t.ok) return fail("structural-txt", t.reason);
  } else if (detected === "docx") {
    const d = validateDocx(data);
    if (!d.ok) return fail("structural-docx", d.reason);
  } else {
    const s = validateStructure(detected, data);
    if (!s.ok) return fail("structural", s.reason);
  }

  // 6. Agreement (§16.3): ext ↔ MIME ↔ signature must all agree.
  const extFormat = formatForExtension(extensionOf(fn.sanitized));
  const mimeFormat = formatForMime(declaredMime);
  if (!extFormat) return fail("agreement", "filename extension not in allowed set");
  if (!mimeFormat) return fail("agreement", "declared MIME not in allowed set");
  // jpg/jpeg collapse: signature "jpg" agrees with ext "jpeg" and vice versa.
  const norm = (f: AllowedFormat) => (f === "jpeg" ? "jpg" : f);
  if (norm(extFormat) !== norm(detected) || norm(mimeFormat) !== norm(detected)) {
    return fail("agreement", "extension/MIME/signature disagreement");
  }

  return {
    ok: true,
    verifiedMime: canonicalMime(detected),
    sanitizedFilename: fn.sanitized,
    sizeBytes: data.length,
  };
}
