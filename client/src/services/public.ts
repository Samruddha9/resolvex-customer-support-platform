import { apiFetch } from "./api";
import type {
  PublicSubmissionInput,
  PublicSubmissionResponse,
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
};
