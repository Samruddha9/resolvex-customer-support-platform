import { describe, it, expect } from "vitest";
import { randomBytes } from "node:crypto";
import {
  parseEmailSecretKeyring,
  encryptEmailSecret,
  decryptEmailSecret,
  EmailSecretCryptoError,
} from "../../src/lib/email-secret-crypto";

const keyV1 = randomBytes(32).toString("base64");
const keyV2 = randomBytes(32).toString("base64");
const RAW_KEYS = `v1=${keyV1},v2=${keyV2}`;

function keyring(current = "v1") {
  return parseEmailSecretKeyring(RAW_KEYS, current);
}

describe("S3a email secret crypto — keyring parsing", () => {
  it("parses a valid versioned keyring", () => {
    const kr = keyring();
    expect(kr.currentVersion).toBe("v1");
    expect(kr.keys.size).toBe(2);
  });

  it("rejects empty current version", () => {
    expect(() => parseEmailSecretKeyring(RAW_KEYS, "")).toThrow(
      EmailSecretCryptoError
    );
  });

  it("rejects empty key material", () => {
    expect(() => parseEmailSecretKeyring("", "v1")).toThrow(/no entries/);
  });

  it("rejects malformed entry shape", () => {
    expect(() => parseEmailSecretKeyring("v1", "v1")).toThrow(/shape/);
  });

  it("rejects duplicate versions", () => {
    expect(() =>
      parseEmailSecretKeyring(`v1=${keyV1},v1=${keyV1}`, "v1")
    ).toThrow(/duplicate/);
  });

  it("rejects non-32-byte keys", () => {
    const short = randomBytes(16).toString("base64");
    expect(() => parseEmailSecretKeyring(`v1=${short}`, "v1")).toThrow(
      /32 bytes/
    );
  });

  it("rejects invalid base64", () => {
    expect(() => parseEmailSecretKeyring("v1=!!!notbase64!!!", "v1")).toThrow(
      EmailSecretCryptoError
    );
  });

  it("rejects current version absent from keyring", () => {
    expect(() => parseEmailSecretKeyring(RAW_KEYS, "v9")).toThrow(
      /not present/
    );
  });
});

describe("S3a email secret crypto — encrypt/decrypt", () => {
  it("round-trips a secret", () => {
    const kr = keyring();
    const secret = "raw-bearer-token-abcdefghijklmnopqrstuvwxyz";
    const enc = encryptEmailSecret(secret, kr);
    expect(enc.keyVersion).toBe("v1");
    expect(decryptEmailSecret(enc, kr)).toBe(secret);
  });

  it("produces unique nonces across encryptions", () => {
    const kr = keyring();
    const a = encryptEmailSecret("same-plaintext", kr);
    const b = encryptEmailSecret("same-plaintext", kr);
    expect(a.nonce).not.toBe(b.nonce);
    expect(a.ciphertext).not.toBe(b.ciphertext);
  });

  it("decrypts under the stored keyVersion, not the current version", () => {
    const kr = keyring();
    // Encrypt under v2 by making v2 current, then decrypt with a
    // keyring whose current is v1 — stored version must win.
    const krV2Current = parseEmailSecretKeyring(RAW_KEYS, "v2");
    const enc = encryptEmailSecret("rotated-secret", krV2Current);
    expect(enc.keyVersion).toBe("v2");
    expect(decryptEmailSecret(enc, kr)).toBe("rotated-secret");
  });

  it("fails with UNKNOWN_KEY_VERSION for unconfigured versions", () => {
    const kr = keyring();
    const enc = encryptEmailSecret("x", kr);
    expect(() =>
      decryptEmailSecret({ ...enc, keyVersion: "v9" }, kr)
    ).toThrowError(
      expect.objectContaining({ code: "UNKNOWN_KEY_VERSION" })
    );
  });

  it("fails DECRYPT_FAILED under a wrong key of the same version id", () => {
    const kr = keyring();
    const enc = encryptEmailSecret("secret", kr);
    const wrong = parseEmailSecretKeyring(
      `v1=${randomBytes(32).toString("base64")}`,
      "v1"
    );
    expect(() => decryptEmailSecret(enc, wrong)).toThrowError(
      expect.objectContaining({ code: "DECRYPT_FAILED" })
    );
  });

  it("fails DECRYPT_FAILED on tampered ciphertext", () => {
    const kr = keyring();
    const enc = encryptEmailSecret("secret", kr);
    const blob = Buffer.from(enc.ciphertext, "base64");
    blob[0] = blob[0]! ^ 0xff;
    expect(() =>
      decryptEmailSecret({ ...enc, ciphertext: blob.toString("base64") }, kr)
    ).toThrowError(expect.objectContaining({ code: "DECRYPT_FAILED" }));
  });

  it("fails DECRYPT_FAILED on tampered nonce", () => {
    const kr = keyring();
    const enc = encryptEmailSecret("secret", kr);
    const nonce = Buffer.from(enc.nonce, "base64");
    nonce[0] = nonce[0]! ^ 0xff;
    expect(() =>
      decryptEmailSecret({ ...enc, nonce: nonce.toString("base64") }, kr)
    ).toThrowError(expect.objectContaining({ code: "DECRYPT_FAILED" }));
  });

  it("fails DECRYPT_FAILED on malformed/truncated ciphertext", () => {
    const kr = keyring();
    const enc = encryptEmailSecret("secret", kr);
    expect(() =>
      decryptEmailSecret(
        { ...enc, ciphertext: Buffer.alloc(8).toString("base64") },
        kr
      )
    ).toThrowError(expect.objectContaining({ code: "DECRYPT_FAILED" }));
  });

  it("never includes key material or plaintext in error messages", () => {
    const kr = keyring();
    try {
      decryptEmailSecret(
        { ciphertext: "AAAA", nonce: "AAAA", keyVersion: "vX" },
        kr
      );
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(EmailSecretCryptoError);
      expect((err as Error).message).not.toContain(keyV1);
      expect((err as Error).message).not.toContain("raw-bearer");
    }
  });
});
