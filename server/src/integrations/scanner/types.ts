/**
 * Stage 6D.5-C — scanner client type contracts (contract v0.2 §5, §7.5, C1–C8).
 *
 * Pure type/constant/validation surface — no I/O, no Prisma, no storage
 * authority. The scanner module is an external-system boundary: it receives
 * a Readable stream from its caller and never sees filesystem paths.
 */

import type { Readable } from "node:stream";

// ---------------------------------------------------------------------------
// §5.2 — produced ScanErrorClass vocabulary (identical to the accepted
// 6D.5-A set in scan-protocols.ts). CONNECT_TIMEOUT / SCANNER_UNAVAILABLE are
// reserved upstream and never produced here.
// ---------------------------------------------------------------------------

export type ScanErrorClass =
  | "SCAN_TIMEOUT"
  | "PROTOCOL_ERROR"
  | "MALFORMED_RESULT"
  | "SIZE_REJECTED"
  | "INTERNAL";

export type ScanOutcome =
  | { kind: "clean" }
  | { kind: "infected" }
  | {
      kind: "error";
      errorClass: ScanErrorClass;
      /**
       * F-03/§6.2 attempt-accounting boundary. false ⇒ the failure happened
       * before the nINSTREAM\n command-line write completed; the worker must
       * invoke SC0 (claim release, attempt refund). true ⇒ the scan command
       * was accepted by the transport; the worker routes through SC6.
       * The INTERNAL+false pair is the C8 sentinel — never persisted as a
       * scan error, never passed to SC6.
       */
      consumesAttempt: boolean;
    };

// ---------------------------------------------------------------------------
// §5.3/§8 — ScannerHealth
// ---------------------------------------------------------------------------

export type ScannerHealthFailure =
  | "HEALTH_ENDPOINT_UNAVAILABLE"
  | "HEALTH_RESPONSE_INVALID"
  | "HEALTH_TIMESTAMP_INVALID"
  | "HEALTH_TIMESTAMP_STALE"
  | "SCANNER_IDENTITY_MISMATCH"
  | "SIGNATURE_METADATA_UNAVAILABLE"
  | "SIGNATURE_METADATA_INVALID"
  | "SIGNATURE_METADATA_STALE"
  | "SIGNATURE_IDENTITY_MISMATCH"
  | "SCANNER_DISABLED";

export type ScannerHealth =
  | {
      healthy: true;
      /** Local observation time. */
      checkedAt: Date;
      /** Timestamp supplied by the scanner-host health endpoint. */
      healthTimestamp: Date;
      scannerIdentity: string;
      signatureVersion: string;
      signatureUpdatedAt: Date;
    }
  | {
      healthy: false;
      checkedAt: Date;
      failureReason: ScannerHealthFailure;
    };

// ---------------------------------------------------------------------------
// §5.4 — session interface (C1: openSession before SC1, same connection for
// INSTREAM). Single-use: one scan attempt per connected session.
// ---------------------------------------------------------------------------

export interface ScanInput {
  /** Quarantine object stream supplied by the caller (D88 — never a path). */
  source: Readable;
  sizeBytes: number;
}

export interface AttachmentScannerSession {
  scan(input: ScanInput): Promise<ScanOutcome>;
  /** Idempotent. */
  close(): Promise<void>;
}

export interface AttachmentScanner {
  health(): Promise<ScannerHealth>;
  /** Resolves only after the TLS handshake completes; sends no scan data. */
  openSession(): Promise<AttachmentScannerSession>;
  /** Convenience composition of openSession + session.scan + close. */
  scan(input: ScanInput): Promise<ScanOutcome>;
  close(): Promise<void>;
}

// ---------------------------------------------------------------------------
// §10.2 — fixed contract constants (not environment-overridable)
// ---------------------------------------------------------------------------

/** C4 — maximum scan size. */
export const MAX_SCAN_BYTES = 10_485_760;
/** §7.4 — INSTREAM chunk frame payload maximum. */
export const INSTREAM_CHUNK_BYTES = 65_536;
/** §7.7 — scanner response buffer bound. */
export const MAX_SCAN_RESPONSE_BYTES = 4 * 1024;
/** §8.2/§10.2 — health request timeout. */
export const HEALTH_TIMEOUT_MS = 5_000;
/** §8.2 — health response body bound. */
export const HEALTH_MAX_BODY_BYTES = 16 * 1024;
/** C3 — maximum accepted health timestamp age. */
export const HEALTH_MAX_AGE_MS = 90_000;
/** C5/OI-10 — maximum signature metadata age. */
export const SIGNATURE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Configuration shapes
// ---------------------------------------------------------------------------

/** Resolved TLS + scan-channel configuration (PEM contents, not paths). */
export interface ScannerTlsConfig {
  host: string;
  port: number;
  /** PEM contents of the trusted CA bundle. */
  ca: string;
  /** PEM contents of the mandatory client certificate (C6/mTLS). */
  cert: string;
  /** PEM contents of the client private key. */
  key: string;
  /** Expected TLS server name (SNI + hostname verification). */
  servername: string;
  connectTimeoutMs: number;
  scanTimeoutMs: number;
}

/** Full scanner runtime configuration consumed by ClamavScanner. */
export interface ScannerRuntimeConfig extends ScannerTlsConfig {
  /** Expected scanner identity (CLAMAV_SCANNER_ID) for health + meta. */
  scannerId: string;
  healthUrl: string;
  healthToken: string;
  signatureMetaFile: string;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** TLS connect/handshake failure before SC1 — never consumes an attempt. */
export class ScannerConnectError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ScannerConnectError";
  }
}

/** Disabled/unavailable scanner — worker must treat as DEGRADED, never scan. */
export class ScannerUnavailableError extends Error {
  constructor(message = "scanner unavailable") {
    super(message);
    this.name = "ScannerUnavailableError";
  }
}

// ---------------------------------------------------------------------------
// §8.4/§9.2 — strict UTC ISO-8601 timestamp validation
// ---------------------------------------------------------------------------

const STRICT_UTC_ISO_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?Z$/;

/**
 * Strict UTC ISO-8601 parse: requires the `Z` designator (no offsets, no
 * local time), valid calendar date/time fields, optional fractional seconds.
 * Returns null for anything else — callers must not fall back to Date.parse.
 */
export function parseStrictUtcTimestamp(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const m = STRICT_UTC_ISO_RE.exec(value);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  const dt = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  // Round-trip rejects impossible calendar dates (e.g. 2026-02-30).
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day ||
    dt.getUTCHours() !== hour ||
    dt.getUTCMinutes() !== minute ||
    dt.getUTCSeconds() !== second
  ) {
    return null;
  }
  const frac = m[7];
  if (frac) {
    // Fractional digits beyond millisecond precision are truncated — the
    // grammar already guarantees digits-only.
    dt.setUTCMilliseconds(Number(frac.slice(1, 4).padEnd(3, "0")));
  }
  return dt;
}
