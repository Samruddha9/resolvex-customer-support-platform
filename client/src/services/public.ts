import { apiFetch } from "./api";
import type {
  PublicSubmissionInput,
  PublicSubmissionResponse,
  VerifyEmailResponse,
} from "../types/public";

/**
 * Public customer submission API (Phase 6B/6E contract).
 * No session exists yet — the Idempotency-Key header makes retries safe:
 * the same key with the same payload replays as a 200 duplicate, and the
 * same key with a different payload is rejected with 409. Callers must
 * keep one key per distinct payload and reuse it across uncertain retries.
 */
export const publicService = {
  submitTicket(
    businessSlug: string,
    input: PublicSubmissionInput,
    idempotencyKey: string
  ): Promise<PublicSubmissionResponse> {
    return apiFetch<PublicSubmissionResponse>(
      `/public/businesses/${encodeURIComponent(businessSlug)}/tickets`,
      {
        body: input,
        headers: { "Idempotency-Key": idempotencyKey },
      }
    );
  },

  /**
   * Phase 7A S3c — consumes a customer email-verification token. The raw
   * token arrives via the emailed link's query param and is sent once;
   * it is never stored client-side.
   */
  verifyEmail(
    businessSlug: string,
    token: string
  ): Promise<VerifyEmailResponse> {
    return apiFetch<VerifyEmailResponse>(
      `/public/businesses/${encodeURIComponent(businessSlug)}/verify-email`,
      { body: { token } }
    );
  },
};
