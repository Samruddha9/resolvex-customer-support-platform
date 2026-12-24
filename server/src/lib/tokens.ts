import { randomBytes, createHash } from "crypto";

/** Generates a cryptographically secure opaque token (256 bits, URL-safe). */
export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

/** SHA-256 hex digest — only hashes are ever persisted. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
