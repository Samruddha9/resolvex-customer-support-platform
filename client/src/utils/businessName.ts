/**
 * Derives a human-readable business display name from its URL slug.
 * Used by the public portal screens until a public business-profile
 * endpoint exists — there is currently no API that returns business
 * branding, so the slug is the only tenant identifier available.
 */
export function businessDisplayName(slug: string): string {
  const words = slug
    .trim()
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1));
  return words.length > 0 ? words.join(" ") : "Support";
}
