/**
 * Phase 7A S3a — email provider configuration resolution and factory
 * (frozen contract §10 S3a; mirrors scanner/runtime.ts fail-closed pattern).
 *
 * EMAIL_PROVIDER: "resend" | "fake" | unset.
 *   unset/""  → disabled; permitted outside production only.
 *   "fake"    → FakeEmailProvider; prohibited in production.
 *   "resend"  → ResendEmailProvider; requires RESEND_API_KEY + EMAIL_FROM.
 *
 * EMAIL_SECRET_KEYS + EMAIL_SECRET_KEY_CURRENT are required whenever a
 * provider is enabled (deliveries persist encrypted secrets from S3b on).
 * Malformed values fail fast at resolution — never partial config, never
 * silent fallback. No credential or key material appears in error text.
 */

import { env } from "../../config/env";
import { parseEmailSecretKeyring } from "../../lib/email-secret-crypto";
import type { EmailSecretKeyring } from "../../lib/email-secret-crypto";
import { FakeEmailProvider } from "./fake";
import { ResendEmailProvider } from "./resend";
import type { EmailProvider } from "./types";

/** Env-var surface consumed by resolveEmailEnv (injectable for tests). */
export interface EmailEnvVars {
  EMAIL_PROVIDER?: string;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  EMAIL_SEND_TIMEOUT_MS?: string;
  EMAIL_SECRET_KEYS?: string;
  EMAIL_SECRET_KEY_CURRENT?: string;
}

export interface EmailRuntimeConfig {
  provider: "resend" | "fake";
  resendApiKey?: string;
  emailFrom: string;
  sendTimeoutMs: number;
  secretKeyring: EmailSecretKeyring;
}

export type EmailEnvResolution =
  | { enabled: false }
  | { enabled: true; config: EmailRuntimeConfig };

function required(vars: EmailEnvVars, name: keyof EmailEnvVars): string {
  const v = vars[name];
  if (typeof v !== "string" || v.trim() === "") {
    throw new Error(`[email] ${name} is required when EMAIL_PROVIDER is set`);
  }
  return v.trim();
}

function positiveIntVar(
  vars: EmailEnvVars,
  name: keyof EmailEnvVars,
  fallback: number
): number {
  const raw = vars[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  if (!/^[0-9]+$/.test(raw.trim())) {
    throw new Error(`[email] ${name} must be a positive integer`);
  }
  const v = Number(raw.trim());
  if (!Number.isSafeInteger(v) || v <= 0) {
    throw new Error(`[email] ${name} must be a positive integer`);
  }
  return v;
}

function parseProvider(raw: string | undefined): "resend" | "fake" | "" {
  if (raw === undefined || raw.trim() === "") return "";
  const v = raw.trim().toLowerCase();
  if (v === "resend" || v === "fake") return v;
  throw new Error(
    `[email] EMAIL_PROVIDER must be 'resend' or 'fake', got ${JSON.stringify(raw)}`
  );
}

/**
 * Validate the EMAIL_/RESEND_ environment surface. Pure — vars and the
 * production flag are injectable. Throws on any invalid or missing
 * required value; never returns partial config.
 */
export function resolveEmailEnv(
  vars: EmailEnvVars,
  isProduction: boolean
): EmailEnvResolution {
  const provider = parseProvider(vars.EMAIL_PROVIDER);
  if (provider === "") {
    if (isProduction) {
      throw new Error(
        "[email] EMAIL_PROVIDER must be 'resend' in production"
      );
    }
    return { enabled: false };
  }
  if (provider === "fake" && isProduction) {
    throw new Error("[email] EMAIL_PROVIDER=fake is prohibited in production");
  }

  // Secret keyring is mandatory whenever a provider is enabled — S3b
  // persists encrypted bearer credentials for every access-link delivery.
  const secretKeyring = parseEmailSecretKeyring(
    required(vars, "EMAIL_SECRET_KEYS"),
    required(vars, "EMAIL_SECRET_KEY_CURRENT")
  );

  const base = {
    emailFrom: required(vars, "EMAIL_FROM"),
    sendTimeoutMs: positiveIntVar(vars, "EMAIL_SEND_TIMEOUT_MS", 10_000),
    secretKeyring,
  };

  if (provider === "fake") {
    return { enabled: true, config: { provider: "fake", ...base } };
  }

  return {
    enabled: true,
    config: {
      provider: "resend",
      resendApiKey: required(vars, "RESEND_API_KEY"),
      ...base,
    },
  };
}

/** Provider that fails every send — used when email is disabled (non-prod). */
class DisabledEmailProvider implements EmailProvider {
  readonly name = "disabled";
  async send() {
    return {
      ok: false as const,
      errorClass: "PERMANENT" as const,
      safeMessage: "email provider is not configured",
    };
  }
}

/**
 * Resolve process.env and construct the configured provider (or the
 * disabled provider outside production).
 */
export function createEmailProviderFromEnv(): EmailProvider {
  const resolution = resolveEmailEnv(process.env, env.isProduction);
  if (!resolution.enabled) return new DisabledEmailProvider();
  const c = resolution.config;
  if (c.provider === "fake") return new FakeEmailProvider();
  return new ResendEmailProvider({
    apiKey: c.resendApiKey!,
    from: c.emailFrom,
    timeoutMs: c.sendTimeoutMs,
  });
}

/**
 * Resolve the secret keyring independently of provider enablement —
 * encryption is usable even when delivery is disabled (e.g. tests).
 * Returns null when unconfigured; throws on malformed values.
 */
export function resolveEmailSecretKeyringFromEnv(): EmailSecretKeyring | null {
  const rawKeys = process.env.EMAIL_SECRET_KEYS;
  const rawCurrent = process.env.EMAIL_SECRET_KEY_CURRENT;
  if (
    (rawKeys === undefined || rawKeys.trim() === "") &&
    (rawCurrent === undefined || rawCurrent.trim() === "")
  ) {
    return null;
  }
  return parseEmailSecretKeyring(rawKeys ?? "", rawCurrent ?? "");
}
