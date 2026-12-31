/**
 * Stage 6D.3 — file validation limits (contract §18).
 * Envelope limits (§18 "envelope 32 MB/5 parts/10 MB part") are enforced
 * by the 6D.5 multipart layer; the per-file constants live here.
 */

export const LIMITS = {
  /** §18 — max files per parent. */
  MAX_FILES_PER_PARENT: 5,
  /** §18 — max bytes per file. */
  MAX_FILE_BYTES: 10 * 1024 * 1024,
  /** §18 — max aggregate bytes per parent. */
  MAX_PARENT_BYTES: 30 * 1024 * 1024,
  /** §18 — envelope (6D.5 consumes; declared here for completeness). */
  ENVELOPE_MAX_BYTES: 32 * 1024 * 1024,
  ENVELOPE_MAX_PARTS: 5,
  ENVELOPE_MAX_PART_BYTES: 10 * 1024 * 1024,
  /** §16.2 — filename cap in code points. */
  FILENAME_MAX_CODEPOINTS: 255,
  /** §16.6 — TXT cap. */
  TXT_MAX_BYTES: 10 * 1024 * 1024,
  /** §16.7.6 — DOCX caps (measured actuals). */
  DOCX_MAX_ENTRIES: 1000,
  DOCX_MAX_EMITTED_BYTES: 50_000_000,
  DOCX_MAX_RATIO: 100,
} as const;
