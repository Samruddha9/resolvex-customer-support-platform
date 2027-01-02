/**
 * Phase 7A S3e — Svix webhook signature verification (contract Rev 3.0 §15.2).
 *
 * Resend delivers webhooks signed by Svix. Verification is mandatory
 * before any payload field is trusted:
 *
 *   signed content = `${svix-id}.${svix-timestamp}.${rawBody}`
 *   key            = base64-decoded bytes after the `whsec_` prefix
 *   MAC            = HMAC-SHA256(key, signed content), base64
 *   header         = space-separated `v1,<base64>` entries — accept if
 *                    ANY entry matches (supports secret rotation).
 *
 * Properties:
 * - Constant-time comparison per candidate signature.
 * - Timestamp tolerance (Svix convention ±300 s) — replay protection
 *   for captured requests.
 * - No oracle: every failure collapses to the same verdict; callers
 *   return an identical 401 for all authentication failures.
 * - Keys/secrets are never logged; errors carry no key material.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

/** Svix default timestamp tolerance — five minutes either direction. */
export const SVIX_TIMESTAMP_TOLERANCE_SECONDS = 300;

export interface SvixSignatureInput {
  /** `svix-id` header — becomes EmailWebhookEvent.providerEventId. */
  id: string;
  /** `svix-timestamp` header — unix seconds, string form. */
  timestamp: string;
  /** `svix-signature` header — space-separated `v1,<base64>` list. */
  signature: string;
  /** Exact raw request body bytes (express.raw — re-serialization banned). */
  rawBody: Buffer;
}

export type SvixVerifyResult =
  | { ok: true }
  | { ok: false; reason: "BAD_SECRET" | "STALE_TIMESTAMP" | "BAD_SIGNATURE" };

/**
 * Resolve the webhook secret. Returns null when unset/blank — the route
 * fails closed with 503 (contract §15.2: never verify with an empty
 * secret). Read live from process.env so configuration changes do not
 * require a process restart contract change; malformed values are
 * treated as verification failures, not crashes.
 */
export function resolveResendWebhookSecret(
  raw: string | undefined
): string | null {
  const secret = (raw ?? "").trim();
  return secret === "" ? null : secret;
}

/** Decode the `whsec_`-prefixed base64 signing key. Null when malformed. */
export function decodeSvixSecret(secret: string): Buffer | null {
  if (!secret.startsWith("whsec_")) return null;
  const b64 = secret.slice("whsec_".length);
  if (b64 === "") return null;
  const key = Buffer.from(b64, "base64");
  // Reject non-canonical base64 (decodes to different bytes than encoded).
  if (key.length === 0 || key.toString("base64") !== b64) return null;
  return key;
}

function signaturesMatch(expectedB64: string, candidateB64: string): boolean {
  const expected = Buffer.from(expectedB64, "utf8");
  const candidate = Buffer.from(candidateB64, "utf8");
  return (
    expected.length === candidate.length &&
    timingSafeEqual(expected, candidate)
  );
}

/**
 * Verify a Svix-signed webhook request. Pure — no I/O, no clock reads
 * unless `nowSeconds` is omitted (defaults to current time).
 */
export function verifySvixSignature(
  input: SvixSignatureInput,
  secret: string,
  opts: { toleranceSeconds?: number; nowSeconds?: number } = {}
): SvixVerifyResult {
  const key = decodeSvixSecret(secret);
  if (!key) return { ok: false, reason: "BAD_SECRET" };

  const tolerance =
    opts.toleranceSeconds ?? SVIX_TIMESTAMP_TOLERANCE_SECONDS;
  const ts = Number(input.timestamp);
  if (!Number.isFinite(ts) || !Number.isInteger(ts)) {
    return { ok: false, reason: "STALE_TIMESTAMP" };
  }
  const now = opts.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - ts) > tolerance) {
    return { ok: false, reason: "STALE_TIMESTAMP" };
  }

  const signed = `${input.id}.${input.timestamp}.${input.rawBody.toString("utf8")}`;
  const expected = createHmac("sha256", key).update(signed, "utf8").digest("base64");

  const candidates = input.signature
    .split(/\s+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.startsWith("v1,"));
  for (const entry of candidates) {
    if (signaturesMatch(expected, entry.slice("v1,".length))) {
      return { ok: true };
    }
  }
  return { ok: false, reason: "BAD_SIGNATURE" };
}

/** Test/dev helper — produce a valid `svix-signature` header value. */
export function signSvixPayload(
  id: string,
  timestamp: string,
  rawBody: string | Buffer,
  secret: string
): string {
  const key = decodeSvixSecret(secret);
  if (!key) throw new Error("signSvixPayload: malformed whsec_ secret");
  const body =
    typeof rawBody === "string" ? rawBody : rawBody.toString("utf8");
  const mac = createHmac("sha256", key)
    .update(`${id}.${timestamp}.${body}`, "utf8")
    .digest("base64");
  return `v1,${mac}`;
}
