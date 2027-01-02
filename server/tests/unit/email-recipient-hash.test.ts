import { describe, it, expect } from "vitest";
import { randomBytes } from "node:crypto";
import {
  parseEmailHashKeyring,
  hmacEmailHash,
  suppressionLookupHashes,
  currentSuppressionHash,
  normalizeEmailAddress,
  EmailHashKeyringError,
} from "../../src/lib/email-recipient-hash";

/**
 * Phase 7A S3b — recipient HMAC keyring tests (owner D1 / D-B4).
 * Platform-wide, versioned HMAC-SHA-256 for EmailSuppression.emailHash.
 */

const K1 = randomBytes(32).toString("base64");
const K2 = randomBytes(32).toString("base64");

describe("S3b email recipient hash — keyring parsing", () => {
  it("parses a valid versioned keyring", () => {
    const kr = parseEmailHashKeyring(`v1=${K1},v2=${K2}`, "v2");
    expect(kr.keys.size).toBe(2);
    expect(kr.currentVersion).toBe("v2");
  });

  it("rejects empty keys and empty current", () => {
    expect(() => parseEmailHashKeyring("", "v1")).toThrow(EmailHashKeyringError);
    expect(() => parseEmailHashKeyring(`v1=${K1}`, "")).toThrow(
      /EMAIL_HASH_KEY_CURRENT/
    );
  });

  it("rejects malformed entries", () => {
    expect(() => parseEmailHashKeyring("noequals", "v1")).toThrow(
      EmailHashKeyringError
    );
    expect(() => parseEmailHashKeyring("v1=", "v1")).toThrow(
      EmailHashKeyringError
    );
    expect(() => parseEmailHashKeyring("=abc", "v1")).toThrow(
      EmailHashKeyringError
    );
  });

  it("rejects non-32-byte and non-canonical base64 keys", () => {
    expect(() =>
      parseEmailHashKeyring(`v1=${Buffer.alloc(16).toString("base64")}`, "v1")
    ).toThrow(/32 bytes/);
    expect(() => parseEmailHashKeyring("v1=!!!notbase64!!!", "v1")).toThrow(
      EmailHashKeyringError
    );
  });

  it("rejects duplicate versions and missing current", () => {
    expect(() =>
      parseEmailHashKeyring(`v1=${K1},v1=${K2}`, "v1")
    ).toThrow(/duplicate/);
    expect(() => parseEmailHashKeyring(`v1=${K1}`, "v9")).toThrow(
      /not present/
    );
  });

  it("error messages never contain key material", () => {
    try {
      parseEmailHashKeyring(`v1=${K1},v1=${K2}`, "v1");
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(EmailHashKeyringError);
      expect((err as Error).message).not.toContain(K1);
      expect((err as Error).message).not.toContain(K2);
    }
  });
});

describe("S3b email recipient hash — hashing semantics", () => {
  const kr = parseEmailHashKeyring(`v1=${K1},v2=${K2}`, "v1");

  it("normalizes email (trim + lowercase) before hashing", () => {
    expect(normalizeEmailAddress("  User@Example.COM ")).toBe(
      "user@example.com"
    );
    const a = hmacEmailHash("user@example.com", Buffer.from(K1, "base64"));
    expect(
      suppressionLookupHashes("  USER@example.com ", kr)
    ).toContain(a);
  });

  it("is deterministic and platform-wide (no business input)", () => {
    const h1 = currentSuppressionHash("a@b.com", kr);
    const h2 = currentSuppressionHash("a@b.com", kr);
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
  });

  it("different keys produce different hashes; same email same key is stable", () => {
    const k1buf = Buffer.from(K1, "base64");
    const k2buf = Buffer.from(K2, "base64");
    expect(hmacEmailHash("x@y.z", k1buf)).not.toBe(
      hmacEmailHash("x@y.z", k2buf)
    );
  });

  it("lookup returns one candidate per configured version (rotation-safe)", () => {
    const hashes = suppressionLookupHashes("a@b.com", kr);
    expect(hashes).toHaveLength(2);
    expect(new Set(hashes).size).toBe(2);
    // A hash stored under v2 still matches after v1 becomes current.
    const storedV2 = hmacEmailHash(
      "a@b.com",
      Buffer.from(K2, "base64")
    );
    expect(hashes).toContain(storedV2);
  });

  it("currentSuppressionHash uses the current version only", () => {
    const current = currentSuppressionHash("a@b.com", kr);
    const expected = hmacEmailHash(
      "a@b.com",
      kr.keys.get(kr.currentVersion)!
    );
    expect(current).toBe(expected);
  });
});
