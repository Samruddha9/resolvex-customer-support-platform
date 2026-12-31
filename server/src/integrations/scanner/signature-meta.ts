/**
 * Stage 6D.5-C — trusted signature metadata reader/validator
 * (contract v0.2 §9, OI-10, C5).
 *
 * Reads the deployment-managed JSON file named by CLAMAV_SIGNATURE_META_FILE.
 * Read-only: never modifies the file, never triggers freshclam, never owns
 * signature deployment, never infers freshness from file mtime.
 *
 * Healthy requires: schemaVersion 1, exact scanner-identity match,
 * non-empty bounded signatureVersion, strict UTC signatureUpdatedAt not in
 * the future and ≤24 h old (D93–D95).
 */

import { readFile } from "node:fs/promises";
import {
  SIGNATURE_MAX_AGE_MS,
  parseStrictUtcTimestamp,
} from "./types";
import type { ScannerHealthFailure } from "./types";

export interface SignatureMetadata {
  signatureVersion: string;
  signatureUpdatedAt: Date;
}

export type SignatureMetaResult =
  | { ok: true; meta: SignatureMetadata }
  | { ok: false; failure: ScannerHealthFailure };

const META_SCHEMA_KEYS = new Set([
  "schemaVersion",
  "scannerIdentity",
  "signatureVersion",
  "signatureUpdatedAt",
]);

const MAX_SIGNATURE_VERSION_LEN = 512;

const fail = (failure: ScannerHealthFailure): SignatureMetaResult => ({
  ok: false,
  failure,
});

export async function loadSignatureMetadata(
  filePath: string,
  expectedIdentity: string,
  now: () => number = Date.now
): Promise<SignatureMetaResult> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch {
    return fail("SIGNATURE_METADATA_UNAVAILABLE");
  }

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return fail("SIGNATURE_METADATA_INVALID");
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    return fail("SIGNATURE_METADATA_INVALID");
  }
  const record = json as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!META_SCHEMA_KEYS.has(key)) return fail("SIGNATURE_METADATA_INVALID");
  }
  if (record.schemaVersion !== 1) return fail("SIGNATURE_METADATA_INVALID");
  if (record.scannerIdentity !== expectedIdentity) {
    return fail("SIGNATURE_IDENTITY_MISMATCH");
  }
  if (
    typeof record.signatureVersion !== "string" ||
    record.signatureVersion.trim().length === 0 ||
    record.signatureVersion.length > MAX_SIGNATURE_VERSION_LEN
  ) {
    return fail("SIGNATURE_METADATA_INVALID");
  }
  const updatedAt = parseStrictUtcTimestamp(record.signatureUpdatedAt);
  if (updatedAt === null) return fail("SIGNATURE_METADATA_INVALID");
  const t = now();
  if (updatedAt.getTime() > t) return fail("SIGNATURE_METADATA_INVALID");
  if (t - updatedAt.getTime() > SIGNATURE_MAX_AGE_MS) {
    return fail("SIGNATURE_METADATA_STALE");
  }
  return {
    ok: true,
    meta: {
      signatureVersion: record.signatureVersion,
      signatureUpdatedAt: updatedAt,
    },
  };
}
