/**
 * Returns `candidate` only when it is a safe internal app path.
 * Rejects absolute URLs, protocol-relative URLs ("//host"), backslash
 * tricks, and anything not starting with a single "/".
 */
export function safeRedirectPath(
  candidate: string | null | undefined,
  fallback = "/dashboard"
): string {
  if (
    typeof candidate === "string" &&
    candidate.startsWith("/") &&
    !candidate.startsWith("//") &&
    !candidate.includes("\\") &&
    !candidate.includes("://")
  ) {
    return candidate;
  }
  return fallback;
}
