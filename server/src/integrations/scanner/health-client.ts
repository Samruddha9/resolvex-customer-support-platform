/**
 * Stage 6D.5-C — scanner-host health endpoint client
 * (contract v0.2 §8, OI-13, C3).
 *
 * - HTTPS only; system-CA certificate/hostname verification (no override
 *   in production — the optional `ca` exists solely for explicit test
 *   injection and still enforces full verification).
 * - `Authorization: Bearer <CLAMAV_HEALTH_TOKEN>`; the token is never
 *   logged. Redirects are NOT followed — a 3xx is a non-200 ⇒ unhealthy,
 *   and the Bearer token is never forwarded.
 * - Bounded 16 KiB body, 5 s timeout, strict versioned JSON schema,
 *   strict UTC timestamp (Z only, no future, ≤90 s old), exact scanner
 *   identity match. Every failure is a typed unhealthy result — never a
 *   throw of raw endpoint data.
 */

import https from "node:https";
import {
  HEALTH_MAX_AGE_MS,
  HEALTH_MAX_BODY_BYTES,
  HEALTH_TIMEOUT_MS,
  parseStrictUtcTimestamp,
} from "./types";
import type { ScannerHealthFailure } from "./types";

export interface HealthObservation {
  /** Timestamp supplied by the scanner-host endpoint (validated). */
  healthTimestamp: Date;
  scannerIdentity: string;
}

export type HealthCheckResult =
  | { ok: true; observation: HealthObservation }
  | { ok: false; failure: ScannerHealthFailure };

const fail = (failure: ScannerHealthFailure): HealthCheckResult => ({
  ok: false,
  failure,
});

const HEALTH_SCHEMA_KEYS = new Set([
  "schemaVersion",
  "status",
  "timestamp",
  "scannerIdentity",
]);

export interface HealthCheckOptions {
  url: string;
  token: string;
  expectedIdentity: string;
  /** Defaults to HEALTH_TIMEOUT_MS (5 s, §10.2 fixed). */
  timeoutMs?: number;
  /** Test-only CA injection; production leaves this undefined (system CAs). */
  ca?: string | Buffer;
  /** Injectable clock for deterministic freshness tests. */
  now?: () => number;
}

/** Single health observation — C performs no caching or scheduling (D owns cadence). */
export async function checkScannerHealth(
  opts: HealthCheckOptions
): Promise<HealthCheckResult> {
  const timeoutMs = opts.timeoutMs ?? HEALTH_TIMEOUT_MS;
  const now = opts.now ?? Date.now;

  let url: URL;
  try {
    url = new URL(opts.url);
  } catch {
    return fail("HEALTH_ENDPOINT_UNAVAILABLE");
  }
  // §8.2 — HTTPS mandatory; no plaintext fallback.
  if (url.protocol !== "https:") return fail("HEALTH_ENDPOINT_UNAVAILABLE");

  const body = await new Promise<Buffer | ScannerHealthFailure>((resolve) => {
    let settled = false;
    const done = (v: Buffer | ScannerHealthFailure) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };

    const req = https.request(
      {
        protocol: "https:",
        hostname: url.hostname,
        port: url.port === "" ? 443 : Number(url.port),
        path: `${url.pathname}${url.search}`,
        method: "GET",
        ca: opts.ca,
        rejectUnauthorized: true,
        headers: {
          Authorization: `Bearer ${opts.token}`,
          Accept: "application/json",
        },
        timeout: timeoutMs,
      },
      (res) => {
        // Redirects are not followed (§8.2): any non-200 — including 3xx —
        // is unhealthy and the token is never forwarded.
        if (res.statusCode !== 200) {
          res.resume();
          done("HEALTH_ENDPOINT_UNAVAILABLE");
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > HEALTH_MAX_BODY_BYTES) {
            res.destroy();
            done("HEALTH_RESPONSE_INVALID");
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => done(Buffer.concat(chunks)));
        res.on("error", () => done("HEALTH_ENDPOINT_UNAVAILABLE"));
      }
    );
    req.on("timeout", () => {
      req.destroy();
      done("HEALTH_ENDPOINT_UNAVAILABLE");
    });
    req.on("error", () => done("HEALTH_ENDPOINT_UNAVAILABLE"));
    req.end();
  });

  if (typeof body === "string") return fail(body);

  let json: unknown;
  try {
    json = JSON.parse(body.toString("utf8"));
  } catch {
    return fail("HEALTH_RESPONSE_INVALID");
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    return fail("HEALTH_RESPONSE_INVALID");
  }
  const record = json as Record<string, unknown>;
  // §8.3 — all fields required; unknown fields invalidate the response.
  for (const key of Object.keys(record)) {
    if (!HEALTH_SCHEMA_KEYS.has(key)) return fail("HEALTH_RESPONSE_INVALID");
  }
  if (
    record.schemaVersion !== 1 ||
    record.status !== "ok" ||
    typeof record.timestamp !== "string" ||
    typeof record.scannerIdentity !== "string"
  ) {
    return fail("HEALTH_RESPONSE_INVALID");
  }
  if (record.scannerIdentity !== opts.expectedIdentity) {
    return fail("SCANNER_IDENTITY_MISMATCH");
  }
  const healthTimestamp = parseStrictUtcTimestamp(record.timestamp);
  if (healthTimestamp === null) return fail("HEALTH_TIMESTAMP_INVALID");
  const t = now();
  if (healthTimestamp.getTime() > t) return fail("HEALTH_TIMESTAMP_INVALID");
  if (t - healthTimestamp.getTime() > HEALTH_MAX_AGE_MS) {
    return fail("HEALTH_TIMESTAMP_STALE");
  }
  return {
    ok: true,
    observation: {
      healthTimestamp,
      scannerIdentity: record.scannerIdentity,
    },
  };
}
