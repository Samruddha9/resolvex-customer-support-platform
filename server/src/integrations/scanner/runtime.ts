/**
 * Stage 6D.5-C — scanner configuration resolution and runtime factory
 * (contract v0.2 §10, §12, C6/C7).
 *
 * Fail-closed: CLAMAV_ENABLED=true with any missing/invalid required
 * value prevents construction; production refuses a disabled scanner.
 * CLAMAV_ENABLED=false is permitted only outside production and yields a
 * DisabledScanner that reports unhealthy and never produces outcomes.
 * TLS material is read once at construction — unreadable/missing files
 * fail startup rather than mid-scan.
 */

import { readFile } from "node:fs/promises";
import { env } from "../../config/env";
import { ClamavScanner, DisabledScanner } from "./scanner";
import type {
  AttachmentScanner,
  ScannerRuntimeConfig,
} from "./types";

/** Env-var surface consumed by resolveScannerEnv (contract §10.1). */
export interface ScannerEnvVars {
  CLAMAV_ENABLED?: string;
  CLAMAV_HOST?: string;
  CLAMAV_PORT?: string;
  CLAMAV_TLS_CA_FILE?: string;
  CLAMAV_TLS_CERT_FILE?: string;
  CLAMAV_TLS_KEY_FILE?: string;
  CLAMAV_TLS_SERVER_NAME?: string;
  CLAMAV_SCANNER_ID?: string;
  CLAMAV_SCAN_TIMEOUT_MS?: string;
  CLAMAV_CONNECT_TIMEOUT_MS?: string;
  CLAMAV_HEALTH_URL?: string;
  CLAMAV_HEALTH_TOKEN?: string;
  CLAMAV_SIGNATURE_META_FILE?: string;
}

/** Validated configuration with TLS material still as file paths. */
export interface ScannerEnvConfig {
  host: string;
  port: number;
  tlsCaFile: string;
  tlsCertFile: string;
  tlsKeyFile: string;
  tlsServerName: string;
  scannerId: string;
  scanTimeoutMs: number;
  connectTimeoutMs: number;
  healthUrl: string;
  healthToken: string;
  signatureMetaFile: string;
}

export type ScannerEnvResolution =
  | { enabled: false }
  | { enabled: true; config: ScannerEnvConfig };

function parseEnabled(raw: string | undefined): boolean {
  if (raw === undefined || raw.trim() === "") return false;
  const v = raw.trim().toLowerCase();
  if (v === "true") return true;
  if (v === "false") return false;
  throw new Error(`[scanner] CLAMAV_ENABLED must be 'true' or 'false', got ${JSON.stringify(raw)}`);
}

function required(vars: ScannerEnvVars, name: keyof ScannerEnvVars): string {
  const v = vars[name];
  if (typeof v !== "string" || v.trim() === "") {
    throw new Error(`[scanner] ${name} is required when CLAMAV_ENABLED=true`);
  }
  return v.trim();
}

function positiveIntVar(
  vars: ScannerEnvVars,
  name: keyof ScannerEnvVars,
  fallback: number
): number {
  const raw = vars[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  if (!/^[0-9]+$/.test(raw.trim())) {
    throw new Error(`[scanner] ${name} must be a positive integer`);
  }
  const v = Number(raw.trim());
  if (!Number.isSafeInteger(v) || v <= 0) {
    throw new Error(`[scanner] ${name} must be a positive integer`);
  }
  return v;
}

/**
 * Validate the CLAMAV_* environment surface. Pure — vars and the
 * production flag are injectable for tests. Throws on any invalid or
 * missing required value (fail-closed); never returns partial config.
 */
export function resolveScannerEnv(
  vars: ScannerEnvVars,
  isProduction: boolean
): ScannerEnvResolution {
  const enabled = parseEnabled(vars.CLAMAV_ENABLED);
  if (!enabled) {
    if (isProduction) {
      throw new Error(
        "[scanner] CLAMAV_ENABLED must be 'true' in production (D87/D99)"
      );
    }
    return { enabled: false };
  }

  const portRaw = required(vars, "CLAMAV_PORT");
  if (!/^[0-9]+$/.test(portRaw)) {
    throw new Error("[scanner] CLAMAV_PORT must be an integer 1-65535");
  }
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("[scanner] CLAMAV_PORT must be an integer 1-65535");
  }

  const healthUrl = required(vars, "CLAMAV_HEALTH_URL");
  let parsed: URL;
  try {
    parsed = new URL(healthUrl);
  } catch {
    throw new Error("[scanner] CLAMAV_HEALTH_URL is not a valid URL");
  }
  // §8.2 — HTTPS mandatory; no plaintext health endpoint.
  if (parsed.protocol !== "https:") {
    throw new Error("[scanner] CLAMAV_HEALTH_URL must use https:");
  }

  return {
    enabled: true,
    config: {
      host: required(vars, "CLAMAV_HOST"),
      port,
      tlsCaFile: required(vars, "CLAMAV_TLS_CA_FILE"),
      tlsCertFile: required(vars, "CLAMAV_TLS_CERT_FILE"),
      tlsKeyFile: required(vars, "CLAMAV_TLS_KEY_FILE"),
      tlsServerName: required(vars, "CLAMAV_TLS_SERVER_NAME"),
      scannerId: required(vars, "CLAMAV_SCANNER_ID"),
      scanTimeoutMs: positiveIntVar(vars, "CLAMAV_SCAN_TIMEOUT_MS", 120_000),
      connectTimeoutMs: positiveIntVar(vars, "CLAMAV_CONNECT_TIMEOUT_MS", 5_000),
      healthUrl,
      healthToken: required(vars, "CLAMAV_HEALTH_TOKEN"),
      signatureMetaFile: required(vars, "CLAMAV_SIGNATURE_META_FILE"),
    },
  };
}

/**
 * Production factory — resolves process.env, reads TLS material once,
 * returns a ready AttachmentScanner (or DisabledScanner outside prod).
 */
export async function createScannerFromEnv(): Promise<AttachmentScanner> {
  const resolution = resolveScannerEnv(process.env, env.isProduction);
  if (!resolution.enabled) return new DisabledScanner();
  const c = resolution.config;
  const [ca, cert, key] = await Promise.all([
    readFile(c.tlsCaFile, "utf8"),
    readFile(c.tlsCertFile, "utf8"),
    readFile(c.tlsKeyFile, "utf8"),
  ]);
  const config: ScannerRuntimeConfig = {
    host: c.host,
    port: c.port,
    ca,
    cert,
    key,
    servername: c.tlsServerName,
    connectTimeoutMs: c.connectTimeoutMs,
    scanTimeoutMs: c.scanTimeoutMs,
    scannerId: c.scannerId,
    healthUrl: c.healthUrl,
    healthToken: c.healthToken,
    signatureMetaFile: c.signatureMetaFile,
  };
  return new ClamavScanner(config);
}
