import { describe, it, expect } from "vitest";
import {
  verifySvixSignature,
  signSvixPayload,
  decodeSvixSecret,
  resolveResendWebhookSecret,
  SVIX_TIMESTAMP_TOLERANCE_SECONDS,
} from "../../src/lib/svix-signature";

/**
 * Phase 7A S3e — Svix signature verification unit tests (contract §15.2).
 * Pure — no DB, no HTTP.
 */

const SECRET = "whsec_dGVzdC13ZWJob29rLXNlY3JldC1rZXktbWF0ZXJpYWwtMDEyMzQ1Njc4OQ==";
const NOW = 1_800_000_000;

function signedInput(
  overrides: Partial<Parameters<typeof verifySvixSignature>[0]> = {}
) {
  const rawBody = overrides.rawBody ?? Buffer.from('{"type":"email.bounced"}');
  const id = overrides.id ?? "msg_1";
  const timestamp = overrides.timestamp ?? String(NOW);
  const signature =
    overrides.signature ??
    signSvixPayload(id, timestamp, rawBody, SECRET);
  return { id, timestamp, signature, rawBody };
}

describe("decodeSvixSecret", () => {
  it("decodes a canonical whsec_ secret", () => {
    const key = decodeSvixSecret(SECRET);
    expect(key).not.toBeNull();
    expect(key!.length).toBeGreaterThan(0);
  });
  it("rejects missing prefix, empty payload and non-canonical base64", () => {
    expect(decodeSvixSecret("dGVzdA==")).toBeNull();
    expect(decodeSvixSecret("whsec_")).toBeNull();
    expect(decodeSvixSecret("whsec_!!!not-base64!!!")).toBeNull();
  });
});

describe("resolveResendWebhookSecret", () => {
  it("returns null for unset/blank (fail-closed 503 path)", () => {
    expect(resolveResendWebhookSecret(undefined)).toBeNull();
    expect(resolveResendWebhookSecret("")).toBeNull();
    expect(resolveResendWebhookSecret("   ")).toBeNull();
  });
  it("returns the trimmed secret", () => {
    expect(resolveResendWebhookSecret(`  ${SECRET}  `)).toBe(SECRET);
  });
});

describe("verifySvixSignature", () => {
  it("accepts a valid signature with fresh timestamp", () => {
    const result = verifySvixSignature(signedInput(), SECRET, {
      nowSeconds: NOW,
    });
    expect(result).toEqual({ ok: true });
  });

  it("rejects a tampered body", () => {
    const input = signedInput();
    input.rawBody = Buffer.from('{"type":"email.complained"}');
    const result = verifySvixSignature(input, SECRET, { nowSeconds: NOW });
    expect(result).toEqual({ ok: false, reason: "BAD_SIGNATURE" });
  });

  it("rejects a wrong secret", () => {
    const result = verifySvixSignature(signedInput(), "whsec_AAAA", {
      nowSeconds: NOW,
    });
    expect(result.ok).toBe(false);
  });

  it("rejects a malformed secret as BAD_SECRET", () => {
    const result = verifySvixSignature(signedInput(), "not-a-secret", {
      nowSeconds: NOW,
    });
    expect(result).toEqual({ ok: false, reason: "BAD_SECRET" });
  });

  it("rejects stale and future timestamps outside tolerance", () => {
    const stale = signedInput({
      timestamp: String(NOW - SVIX_TIMESTAMP_TOLERANCE_SECONDS - 1),
    });
    // Re-sign for the stale timestamp so ONLY the clock check fails.
    stale.signature = signSvixPayload(
      stale.id,
      stale.timestamp,
      stale.rawBody,
      SECRET
    );
    expect(
      verifySvixSignature(stale, SECRET, { nowSeconds: NOW })
    ).toEqual({ ok: false, reason: "STALE_TIMESTAMP" });

    const future = signedInput({
      timestamp: String(NOW + SVIX_TIMESTAMP_TOLERANCE_SECONDS + 1),
    });
    future.signature = signSvixPayload(
      future.id,
      future.timestamp,
      future.rawBody,
      SECRET
    );
    expect(
      verifySvixSignature(future, SECRET, { nowSeconds: NOW })
    ).toEqual({ ok: false, reason: "STALE_TIMESTAMP" });
  });

  it("accepts timestamps at the tolerance boundary", () => {
    for (const ts of [
      NOW - SVIX_TIMESTAMP_TOLERANCE_SECONDS,
      NOW + SVIX_TIMESTAMP_TOLERANCE_SECONDS,
    ]) {
      const input = signedInput({ timestamp: String(ts) });
      input.signature = signSvixPayload(
        input.id,
        input.timestamp,
        input.rawBody,
        SECRET
      );
      expect(
        verifySvixSignature(input, SECRET, { nowSeconds: NOW }).ok
      ).toBe(true);
    }
  });

  it("rejects non-numeric timestamps", () => {
    const input = signedInput({ timestamp: "not-a-number" });
    input.signature = "v1,AAAA";
    expect(
      verifySvixSignature(input, SECRET, { nowSeconds: NOW })
    ).toEqual({ ok: false, reason: "STALE_TIMESTAMP" });
  });

  it("accepts when ANY v1 entry in a multi-signature header matches (rotation)", () => {
    const input = signedInput();
    const otherSecret =
      "whsec_" +
      Buffer.from("a-different-rotation-key-0123456789abcdef").toString(
        "base64"
      );
    const oldSig = signSvixPayload(
      input.id,
      input.timestamp,
      input.rawBody,
      otherSecret
    );
    input.signature = `${oldSig} ${input.signature}`;
    expect(
      verifySvixSignature(input, SECRET, { nowSeconds: NOW }).ok
    ).toBe(true);
  });

  it("ignores non-v1 signature versions", () => {
    const input = signedInput();
    input.signature = `v2,AAAA ${input.signature}`;
    expect(
      verifySvixSignature(input, SECRET, { nowSeconds: NOW }).ok
    ).toBe(true);
  });

  it("rejects when no v1 candidate matches", () => {
    const input = signedInput();
    input.signature = "v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
    expect(
      verifySvixSignature(input, SECRET, { nowSeconds: NOW })
    ).toEqual({ ok: false, reason: "BAD_SIGNATURE" });
  });
});
