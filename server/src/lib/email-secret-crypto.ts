/**
 * Phase 7A S3a — EmailDeliverySecret field-level encryption.
 *
 * AES-256-GCM with a random 12-byte nonce per encryption and the 16-byte
 * GCM auth tag appended to the ciphertext. Persisted shape maps onto the
 * existing EmailDeliverySecret columns (schema.prisma:892-900):
 *   ciphertext = base64(encrypted || authTag)
 *   nonce      = base64(12-byte nonce)
 *   keyVersion = keyring version id (e.g. "v1")
 *
 * Keyring is versioned: EMAIL_SECRET_KEYS="v1=<base64-32B>,v2=<base64-32B>"
 * plus EMAIL_SECRET_KEY_CURRENT selecting the write version. Encrypt always
 * uses the current version; decrypt uses the row's stored keyVersion so old
 * versions remain readable until rotated out (contract D-B4 direction;
 * rotation/migration lifecycle is S3e/S3f scope).
 *
 * Failure behavior — no silent fallback:
 *   unknown keyVersion      → UNKNOWN_KEY_VERSION
 *   auth-tag/decrypt failure→ DECRYPT_FAILED
 *   malformed key/keyring   → INVALID_KEYRING at parse time
 * Plaintext secrets and key material are never logged or included in
 * error messages.
 */

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const NONCE_BYTES = 12;
const KEY_BYTES = 32;
const TAG_BYTES = 16;

export type EmailSecretCryptoErrorCode =
  | "UNKNOWN_KEY_VERSION"
  | "DECRYPT_FAILED"
  | "INVALID_KEYRING";

export class EmailSecretCryptoError extends Error {
  readonly code: EmailSecretCryptoErrorCode;
  constructor(code: EmailSecretCryptoErrorCode, message: string) {
    super(message);
    this.name = "EmailSecretCryptoError";
    this.code = code;
  }
}

export interface EmailSecretKeyring {
  /** version id → 32-byte key */
  readonly keys: ReadonlyMap<string, Buffer>;
  /** Version used for all new encryptions. */
  readonly currentVersion: string;
}

/**
 * Parse `EMAIL_SECRET_KEYS` ("v1=<base64>,v2=<base64>") and
 * `EMAIL_SECRET_KEY_CURRENT`. Fails fast on any malformed entry — a
 * partially valid keyring is never accepted.
 */
export function parseEmailSecretKeyring(
  rawKeys: string,
  rawCurrent: string
): EmailSecretKeyring {
  const current = rawCurrent.trim();
  if (current === "") {
    throw new EmailSecretCryptoError(
      "INVALID_KEYRING",
      "EMAIL_SECRET_KEY_CURRENT is required"
    );
  }

  const keys = new Map<string, Buffer>();
  const entries = rawKeys.split(",").map((e) => e.trim()).filter(Boolean);
  if (entries.length === 0) {
    throw new EmailSecretCryptoError(
      "INVALID_KEYRING",
      "EMAIL_SECRET_KEYS contains no entries"
    );
  }

  for (const entry of entries) {
    const eq = entry.indexOf("=");
    if (eq <= 0) {
      throw new EmailSecretCryptoError(
        "INVALID_KEYRING",
        "EMAIL_SECRET_KEYS entry missing '<version>=<base64>' shape"
      );
    }
    const version = entry.slice(0, eq).trim();
    const b64 = entry.slice(eq + 1).trim();
    if (version === "" || b64 === "") {
      throw new EmailSecretCryptoError(
        "INVALID_KEYRING",
        "EMAIL_SECRET_KEYS entry has empty version or key material"
      );
    }
    if (keys.has(version)) {
      throw new EmailSecretCryptoError(
        "INVALID_KEYRING",
        `duplicate key version ${JSON.stringify(version)}`
      );
    }
    const key = Buffer.from(b64, "base64");
    if (key.length !== KEY_BYTES || key.toString("base64") !== b64) {
      throw new EmailSecretCryptoError(
        "INVALID_KEYRING",
        `key version ${JSON.stringify(version)} must be ${KEY_BYTES} bytes of base64`
      );
    }
    keys.set(version, key);
  }

  if (!keys.has(current)) {
    throw new EmailSecretCryptoError(
      "INVALID_KEYRING",
      `EMAIL_SECRET_KEY_CURRENT ${JSON.stringify(current)} not present in EMAIL_SECRET_KEYS`
    );
  }

  return { keys, currentVersion: current };
}

export interface EncryptedSecret {
  ciphertext: string;
  nonce: string;
  keyVersion: string;
}

/** Encrypt a UTF-8 secret under the keyring's current version. */
export function encryptEmailSecret(
  plaintext: string,
  keyring: EmailSecretKeyring
): EncryptedSecret {
  const key = keyring.keys.get(keyring.currentVersion);
  if (!key) {
    // Unreachable after parse validation — defensive, never silent.
    throw new EmailSecretCryptoError(
      "INVALID_KEYRING",
      "current key version missing from keyring"
    );
  }
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return {
    ciphertext: Buffer.concat([encrypted, tag]).toString("base64"),
    nonce: nonce.toString("base64"),
    keyVersion: keyring.currentVersion,
  };
}

/**
 * Decrypt using the keyVersion stored alongside the ciphertext. Unknown
 * versions and authentication failures throw EmailSecretCryptoError —
 * callers must treat them as deterministic corruption, never retry with
 * a different key silently.
 */
export function decryptEmailSecret(
  parts: { ciphertext: string; nonce: string; keyVersion: string },
  keyring: EmailSecretKeyring
): string {
  const key = keyring.keys.get(parts.keyVersion);
  if (!key) {
    throw new EmailSecretCryptoError(
      "UNKNOWN_KEY_VERSION",
      `no key configured for version ${JSON.stringify(parts.keyVersion)}`
    );
  }

  let blob: Buffer;
  let nonce: Buffer;
  try {
    blob = Buffer.from(parts.ciphertext, "base64");
    nonce = Buffer.from(parts.nonce, "base64");
  } catch {
    throw new EmailSecretCryptoError("DECRYPT_FAILED", "malformed encoding");
  }
  if (blob.length <= TAG_BYTES || nonce.length !== NONCE_BYTES) {
    throw new EmailSecretCryptoError("DECRYPT_FAILED", "malformed ciphertext");
  }

  const encrypted = blob.subarray(0, blob.length - TAG_BYTES);
  const tag = blob.subarray(blob.length - TAG_BYTES);
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, nonce);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString(
      "utf8"
    );
  } catch {
    throw new EmailSecretCryptoError(
      "DECRYPT_FAILED",
      "authentication failed or ciphertext corrupt"
    );
  }
}
