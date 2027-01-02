/**
 * Phase 7A S3b — platform-wide versioned HMAC-SHA-256 recipient hashing
 * (owner decision D1 / contract D-B4 direction).
 *
 * Used for EmailSuppression.emailHash lookups in the NON_ESSENTIAL send
 * gate. Deliberately SEPARATE from the AES-256-GCM EmailDeliverySecret
 * keyring — different key material, different lifecycle.
 *
 * Properties (D1):
 * - Platform-wide: one keyring for all businesses; no per-business hashing.
 * - Versioned: EMAIL_HASH_KEYS="v1=<base64-32B>,v2=<base64-32B>" +
 *   EMAIL_HASH_KEY_CURRENT selects the write version.
 * - Input is the normalized email (trim + lowercase — platform convention).
 * - Old versions remain in the keyring so previously stored hashes still
 *   match: suppressionLookupHashes() returns a candidate hash for EVERY
 *   configured version; callers match any of them.
 * - Survives business deletion (no businessId anywhere in the design).
 *
 * Keys are never logged; errors carry no key material.
 */

import { createHmac } from "node:crypto";

const KEY_BYTES = 32;

export type EmailHashErrorCode = "INVALID_HASH_KEYRING";

export class EmailHashKeyringError extends Error {
  readonly code: EmailHashErrorCode;
  constructor(code: EmailHashErrorCode, message: string) {
    super(message);
    this.name = "EmailHashKeyringError";
    this.code = code;
  }
}

export interface EmailHashKeyring {
  /** version id → 32-byte HMAC key */
  readonly keys: ReadonlyMap<string, Buffer>;
  /** Version used when WRITING new suppression hashes (S3e). */
  readonly currentVersion: string;
}

/** Platform email normalization — identical convention to public.service /
 *  customers.service (trim + lowercase). */
export function normalizeEmailAddress(email: string): string {
  return email.trim().toLowerCase();
}

/** Parse EMAIL_HASH_KEYS + EMAIL_HASH_KEY_CURRENT. Fail-fast, strict. */
export function parseEmailHashKeyring(
  rawKeys: string,
  rawCurrent: string
): EmailHashKeyring {
  const current = rawCurrent.trim();
  if (current === "") {
    throw new EmailHashKeyringError(
      "INVALID_HASH_KEYRING",
      "EMAIL_HASH_KEY_CURRENT is required"
    );
  }
  const keys = new Map<string, Buffer>();
  const entries = rawKeys.split(",").map((e) => e.trim()).filter(Boolean);
  if (entries.length === 0) {
    throw new EmailHashKeyringError(
      "INVALID_HASH_KEYRING",
      "EMAIL_HASH_KEYS contains no entries"
    );
  }
  for (const entry of entries) {
    const eq = entry.indexOf("=");
    if (eq <= 0) {
      throw new EmailHashKeyringError(
        "INVALID_HASH_KEYRING",
        "EMAIL_HASH_KEYS entry missing '<version>=<base64>' shape"
      );
    }
    const version = entry.slice(0, eq).trim();
    const b64 = entry.slice(eq + 1).trim();
    if (version === "" || b64 === "") {
      throw new EmailHashKeyringError(
        "INVALID_HASH_KEYRING",
        "EMAIL_HASH_KEYS entry has empty version or key material"
      );
    }
    if (keys.has(version)) {
      throw new EmailHashKeyringError(
        "INVALID_HASH_KEYRING",
        `duplicate key version ${JSON.stringify(version)}`
      );
    }
    const key = Buffer.from(b64, "base64");
    if (key.length !== KEY_BYTES || key.toString("base64") !== b64) {
      throw new EmailHashKeyringError(
        "INVALID_HASH_KEYRING",
        `key version ${JSON.stringify(version)} must be ${KEY_BYTES} bytes of base64`
      );
    }
    keys.set(version, key);
  }
  if (!keys.has(current)) {
    throw new EmailHashKeyringError(
      "INVALID_HASH_KEYRING",
      `EMAIL_HASH_KEY_CURRENT ${JSON.stringify(current)} not present in EMAIL_HASH_KEYS`
    );
  }
  return { keys, currentVersion: current };
}

/** HMAC-SHA-256 hex under a specific key version. */
export function hmacEmailHash(
  normalizedEmail: string,
  key: Buffer
): string {
  return createHmac("sha256", key).update(normalizedEmail, "utf8").digest("hex");
}

/**
 * All candidate suppression hashes for an email — one per configured key
 * version, so hashes written under older versions still match after
 * rotation. Lookup = `emailHash IN (candidates)`.
 */
export function suppressionLookupHashes(
  email: string,
  keyring: EmailHashKeyring
): string[] {
  const normalized = normalizeEmailAddress(email);
  return [...keyring.keys.values()].map((k) => hmacEmailHash(normalized, k));
}

/** Write-path hash (S3e) — current version only. */
export function currentSuppressionHash(
  email: string,
  keyring: EmailHashKeyring
): string {
  const key = keyring.keys.get(keyring.currentVersion);
  if (!key) {
    throw new EmailHashKeyringError(
      "INVALID_HASH_KEYRING",
      "current hash key version missing from keyring"
    );
  }
  return hmacEmailHash(normalizeEmailAddress(email), key);
}
