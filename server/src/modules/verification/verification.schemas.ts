import { z } from "zod";

/**
 * Phase 7A S3c — customer email verification endpoint schemas (owner D2).
 * The raw token is a bearer credential: hashed before lookup, never
 * logged, never persisted in plaintext.
 */
export const verifyEmailSchema = z.object({
  token: z.string().trim().min(1).max(512),
});

export type VerifyEmailInput = z.infer<typeof verifyEmailSchema>;
