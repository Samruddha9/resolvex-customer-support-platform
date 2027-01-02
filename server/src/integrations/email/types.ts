/**
 * Phase 7A S3a — email provider boundary types (frozen contract §10, S3a).
 *
 * Pure type surface — no I/O, no Prisma, no env access. The provider
 * boundary receives fully-rendered content; delivery persistence, claims,
 * leases and retries are S3b scope and deliberately absent here.
 */

/**
 * Provider failure classes. Maps onto the EmailAttemptOutcome vocabulary
 * used by the S3b delivery protocol:
 *   RETRYABLE | PERMANENT | THROTTLED  → same-named attempt outcomes
 *   TIMEOUT                               → recorded as RETRYABLE at S3b
 *                                           (kept distinct for observability)
 */
export type EmailProviderErrorClass =
  | "RETRYABLE"
  | "PERMANENT"
  | "THROTTLED"
  | "TIMEOUT";

export interface SendEmailInput {
  /** Single recipient address (S3a scope; multi-recipient is S3b+). */
  to: string;
  /** Sender identity; falls back to the provider's configured EMAIL_FROM. */
  from?: string;
  subject: string;
  html?: string;
  text?: string;
  /** Additional RFC headers (e.g. List-Unsubscribe); never credentials. */
  headers?: Record<string, string>;
  /**
   * Provider-side dedup key. Resend honors the `Idempotency-Key` header
   * (≤256 chars, 24h window, identical payload required — verified
   * 2026-01 against resend.com/docs). S3b supplies EmailDelivery-derived
   * keys; absent ⇒ provider treats each call independently.
   */
  idempotencyKey?: string;
}

export type SendEmailResult =
  | { ok: true; providerMessageId: string | null }
  | {
      ok: false;
      errorClass: EmailProviderErrorClass;
      /** HTTP status when known. */
      statusCode?: number;
      /** Seconds from a provider Retry-After hint, when supplied. */
      retryAfterSeconds?: number;
      /**
       * Log-safe description — NEVER contains API keys, request bodies,
       * recipient payloads or plaintext secrets (contract §7 safe-error
       * convention, mirrors lastErrorSafe).
       */
      safeMessage: string;
    };

export interface EmailProvider {
  /** Provider identity recorded on EmailDelivery.provider-adjacent audit. */
  readonly name: string;
  send(input: SendEmailInput): Promise<SendEmailResult>;
}
