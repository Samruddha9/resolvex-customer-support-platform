import { z } from "zod";
import { AppError } from "../../middleware/error-handler";

const ticketCategorySchema = z.enum([
  "GENERAL",
  "TECHNICAL",
  "BILLING",
  "ACCOUNT",
  "OTHER",
]);

export const publicBusinessParamsSchema = z.object({
  businessSlug: z.string().min(1).max(200),
});

const normalizedEmail = z.preprocess(
  (value) => {
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    return trimmed === "" ? null : trimmed;
  },
  z.email("Enter a valid email address").max(254)
);

export const publicSubmissionSchema = z.strictObject({
  name: z.string().trim().min(1, "Name is required").max(120),
  email: normalizedEmail,
  subject: z.string().trim().min(1, "Subject is required").max(200),
  description: z.string().trim().min(1, "Description is required").max(10000),
  category: ticketCategorySchema.nullable().optional(),
});

export type PublicBusinessParams = z.infer<typeof publicBusinessParamsSchema>;
export type PublicSubmissionInput = z.infer<typeof publicSubmissionSchema>;

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

/**
 * Validates the Idempotency-Key header value. The key is case-sensitive and
 * is never normalized; surrounding or interior whitespace and any character
 * outside letters, numbers, hyphens and underscores is rejected rather than
 * silently trimmed. Only the SHA-256 hash is ever persisted.
 */
export function parseIdempotencyKey(value: unknown): string {
  if (typeof value !== "string" || !IDEMPOTENCY_KEY_PATTERN.test(value)) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      "Idempotency-Key header is required and must be 16-128 characters using only letters, numbers, hyphens and underscores."
    );
  }
  return value;
}
