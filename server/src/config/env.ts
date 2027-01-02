/**
 * Positive-integer env parse — fail fast at startup on malformed,
 * non-finite, zero or otherwise invalid values (never silently disable).
 */
function positiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  if (!/^[0-9]+$/.test(raw.trim())) {
    throw new Error(`[env] ${name} must be a positive integer, got ${JSON.stringify(raw)}`);
  }
  const v = Number(raw.trim());
  if (!Number.isSafeInteger(v) || v <= 0) {
    throw new Error(`[env] ${name} must be a positive integer, got ${JSON.stringify(raw)}`);
  }
  return v;
}

const nodeEnv = process.env.NODE_ENV ?? "development";

export const env = {
  nodeEnv,
  isProduction: nodeEnv === "production",
  isTest: nodeEnv === "test",
  port: Number(process.env.PORT ?? 4000),
  databaseUrl: process.env.DATABASE_URL ?? "",
  clientUrl: process.env.CLIENT_URL ?? "http://localhost:5173",
  sessionCookieName: process.env.SESSION_COOKIE_NAME ?? "resolvex_session",
  customerSessionCookieName:
    process.env.CUSTOMER_SESSION_COOKIE_NAME ?? "resolvex_customer_session",
  sessionTtlDays: Number(process.env.SESSION_TTL_DAYS ?? 7),
  resetTokenTtlMin: Number(process.env.RESET_TOKEN_TTL_MIN ?? 30),
  customerAccessTokenTtlDays: Number(process.env.CUSTOMER_ACCESS_TOKEN_TTL_DAYS ?? 30),
  customerSessionTtlDays: Number(process.env.CUSTOMER_SESSION_TTL_DAYS ?? 7),
  // Phase 7A S3c — customer email verification token TTL (owner D2: 24h).
  customerEmailVerificationTtlHours: positiveIntEnv(
    "CUSTOMER_EMAIL_VERIFICATION_TTL_HOURS",
    24
  ),
  // --- Stage 6D.3 storage config surface (contract §19) ---
  // Provider enablement is NOT implied by these values — §14 conformance
  // evidence + separate owner authorization + owner-decided defaults gate it.
  storageProvider: process.env.STORAGE_PROVIDER ?? "local",
  // NO decided default (owner gate) — empty means "not configured".
  storageLocalRoot: process.env.STORAGE_LOCAL_ROOT ?? "",
  // §13.1 scheduling/observation interval — NOT an operation-lifetime bound.
  storageOpObservationIntervalMs: Number(
    process.env.STORAGE_OP_OBSERVATION_INTERVAL_MS ?? 120_000
  ),
  // §13.5 bounded scheduling/detection parameter (Option B semantics) —
  // window expiry is NEVER operation-termination evidence.
  storageReconcileWindowMs: Number(process.env.STORAGE_RECONCILE_WINDOW_MS ?? 900_000),
  storageTombstoneSchemaVersion: Number(process.env.STORAGE_TOMBSTONE_SCHEMA_VERSION ?? 1),
  // --- Stage 6D.4 upload pipeline config surface ---
  // OI-1 (owner decision 2026-12-30): global default attachment quota.
  // NO fallback here — a missing/malformed value must fail closed (503)
  // at resolution time, never silently default.
  attachmentQuotaDefaultBytes: process.env.ATTACHMENT_QUOTA_DEFAULT_BYTES,
  // S5/S10 expiry sweep cadence (contract §9 proposal — 60 s default).
  // OBS-5: malformed/non-finite/zero values fail fast at startup.
  uploadExpirySweepIntervalMs: positiveIntEnv("UPLOAD_EXPIRY_SWEEP_INTERVAL_MS", 60_000),
  // Stage 6D.5 §8.3 cleanup driver cadence (contract default 60 s).
  cleanupSweepIntervalMs: positiveIntEnv("CLEANUP_SWEEP_INTERVAL_MS", 60_000),
  // --- Stage 6D.5-C scanner client config surface (contract v0.2 §10.1) ---
  // Values are validated fail-closed by integrations/scanner/runtime.ts —
  // presence here does NOT imply enablement.
  clamavEnabled: process.env.CLAMAV_ENABLED ?? "",
  clamavHost: process.env.CLAMAV_HOST ?? "",
  clamavPort: process.env.CLAMAV_PORT ?? "",
  clamavTlsCaFile: process.env.CLAMAV_TLS_CA_FILE ?? "",
  clamavTlsCertFile: process.env.CLAMAV_TLS_CERT_FILE ?? "",
  clamavTlsKeyFile: process.env.CLAMAV_TLS_KEY_FILE ?? "",
  clamavTlsServerName: process.env.CLAMAV_TLS_SERVER_NAME ?? "",
  clamavScannerId: process.env.CLAMAV_SCANNER_ID ?? "",
  clamavScanTimeoutMs: positiveIntEnv("CLAMAV_SCAN_TIMEOUT_MS", 120_000),
  clamavConnectTimeoutMs: positiveIntEnv("CLAMAV_CONNECT_TIMEOUT_MS", 5_000),
  clamavHealthUrl: process.env.CLAMAV_HEALTH_URL ?? "",
  clamavHealthToken: process.env.CLAMAV_HEALTH_TOKEN ?? "",
  clamavSignatureMetaFile: process.env.CLAMAV_SIGNATURE_META_FILE ?? "",
  // --- Stage 6D.5-D scan worker config surface (contract v0.2 §12) ---
  // The five-minute scan lease is a fixed Stage A SQL constant — there is
  // deliberately NO SCAN_LEASE_MS. All values validated positive-integer.
  scanPollIntervalMs: positiveIntEnv("SCAN_POLL_INTERVAL_MS", 5_000),
  scanClaimBatch: positiveIntEnv("SCAN_CLAIM_BATCH", 5),
  scanMaxConcurrent: positiveIntEnv("SCAN_MAX_CONCURRENT", 2),
  scanHeartbeatMs: positiveIntEnv("SCAN_HEARTBEAT_MS", 60_000),
  workerHeartbeatMs: positiveIntEnv("WORKER_HEARTBEAT_MS", 15_000),
  // API-side stale-heartbeat threshold (Stage E consumer); declared here so
  // the shared env surface documents the full §12 table.
  workerStaleMs: positiveIntEnv("WORKER_STALE_MS", 60_000),
  scanDrainTimeoutMs: positiveIntEnv("SCAN_DRAIN_TIMEOUT_MS", 130_000),
  // --- Phase 7A S2c outbox worker config surface ---
  // Dedicated outbox worker (worker:outbox). Heartbeat cadence reuses
  // WORKER_HEARTBEAT_MS; the claim lease is the fixed
  // OUTBOX_DEFAULT_LEASE_MS protocol constant — no lease env var.
  // OUTBOX_WORKER_ID optionally pins a stable worker identity across
  // restarts (empty ⇒ outbox-{hostname}-{pid}); all values validated.
  outboxWorkerId: process.env.OUTBOX_WORKER_ID ?? "",
  outboxPollIntervalMs: positiveIntEnv("OUTBOX_POLL_INTERVAL_MS", 1_000),
  outboxClaimBatch: positiveIntEnv("OUTBOX_CLAIM_BATCH", 20),
  outboxMaxConcurrent: positiveIntEnv("OUTBOX_MAX_CONCURRENT", 4),
  outboxDrainTimeoutMs: positiveIntEnv("OUTBOX_DRAIN_TIMEOUT_MS", 30_000),
  // --- Phase 7A S2d notification retention sweeper ---
  // 90-day Notification purge cadence (API in-process, advisory-locked).
  notificationRetentionSweepIntervalMs: positiveIntEnv(
    "NOTIFICATION_RETENTION_SWEEP_INTERVAL_MS",
    300_000
  ),
  // --- Phase 7A S3f email retention sweeper ---
  // 90-day EmailDelivery/EmailWebhookEvent/EmailDeliveryAttempt purge
  // cadence (API in-process, advisory-locked key 6_421_008).
  emailRetentionSweepIntervalMs: positiveIntEnv(
    "EMAIL_RETENTION_SWEEP_INTERVAL_MS",
    300_000
  ),
  // --- Phase 7A S3a email provider config surface ---
  // Values are validated fail-closed by integrations/email/runtime.ts —
  // presence here does NOT imply enablement. EMAIL_PROVIDER: "resend" |
  // "fake" (fake prohibited in production) | unset (disabled, non-prod only).
  emailProvider: process.env.EMAIL_PROVIDER ?? "",
  resendApiKey: process.env.RESEND_API_KEY ?? "",
  emailFrom: process.env.EMAIL_FROM ?? "",
  emailSendTimeoutMs: positiveIntEnv("EMAIL_SEND_TIMEOUT_MS", 10_000),
  emailSecretKeys: process.env.EMAIL_SECRET_KEYS ?? "",
  emailSecretKeyCurrent: process.env.EMAIL_SECRET_KEY_CURRENT ?? "",
  // --- Phase 7A S3b email delivery worker + recipient hash ---
  // Dedicated versioned HMAC keyring for EmailSuppression.emailHash
  // (owner D1) — SEPARATE from EMAIL_SECRET_KEYS (AES-GCM keyring).
  emailHashKeys: process.env.EMAIL_HASH_KEYS ?? "",
  emailHashKeyCurrent: process.env.EMAIL_HASH_KEY_CURRENT ?? "",
  // worker:email loop config (mirrors outbox worker conventions).
  emailWorkerId: process.env.EMAIL_WORKER_ID ?? "",
  emailPollIntervalMs: positiveIntEnv("EMAIL_POLL_INTERVAL_MS", 1_000),
  emailClaimBatch: positiveIntEnv("EMAIL_CLAIM_BATCH", 20),
  emailMaxConcurrent: positiveIntEnv("EMAIL_MAX_CONCURRENT", 4),
  emailDrainTimeoutMs: positiveIntEnv("EMAIL_DRAIN_TIMEOUT_MS", 30_000),
  // --- Phase 7A S3e webhook ingestion + claimed webhook worker ---
  // RESEND_WEBHOOK_SECRET (whsec_…) is resolved live per request by
  // lib/svix-signature.ts — unset ⇒ endpoint fails closed with 503.
  // worker:webhooks loop config (mirrors email worker conventions).
  webhookWorkerId: process.env.WEBHOOK_WORKER_ID ?? "",
  webhookPollIntervalMs: positiveIntEnv("WEBHOOK_POLL_INTERVAL_MS", 1_000),
  webhookClaimBatch: positiveIntEnv("WEBHOOK_CLAIM_BATCH", 20),
  webhookMaxConcurrent: positiveIntEnv("WEBHOOK_MAX_CONCURRENT", 4),
  webhookDrainTimeoutMs: positiveIntEnv("WEBHOOK_DRAIN_TIMEOUT_MS", 30_000),
} as const;

export const sessionTtlMs = env.sessionTtlDays * 24 * 60 * 60 * 1000;
export const resetTokenTtlMs = env.resetTokenTtlMin * 60 * 1000;
export const customerAccessTokenTtlMs =
  env.customerAccessTokenTtlDays * 24 * 60 * 60 * 1000;
export const customerSessionTtlMs =
  env.customerSessionTtlDays * 24 * 60 * 60 * 1000;
export const customerEmailVerificationTtlMs =
  env.customerEmailVerificationTtlHours * 60 * 60 * 1000;
