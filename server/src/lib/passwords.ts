import argon2 from "argon2";
import { z } from "zod";

/**
 * Approved password policy (Business-Decisions, Phase 3 Decision 09):
 * 8-128 chars, no mandatory character classes, no empty/whitespace-only.
 */
export const passwordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .max(128, "Password must be at most 128 characters")
  .refine((p) => p.trim().length > 0, "Password is required");

export function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, { type: argon2.argon2id });
}

export function verifyPassword(hash: string, password: string): Promise<boolean> {
  return argon2.verify(hash, password);
}
