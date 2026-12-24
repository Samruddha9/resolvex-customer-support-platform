import { AppError } from "../middleware/error-handler";

/** Convert a business name into a URL-safe slug base. */
export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
  return slug.length > 0 ? slug : "workspace";
}

/**
 * Returns a unique slug for a business name by probing `isTaken`.
 * Produces base, base-2, base-3, ... up to base-100.
 */
export async function uniqueWorkspaceSlug(
  name: string,
  isTaken: (slug: string) => Promise<boolean>
): Promise<string> {
  const base = slugify(name);
  if (!(await isTaken(base))) return base;
  for (let i = 2; i <= 100; i++) {
    const candidate = `${base}-${i}`;
    if (!(await isTaken(candidate))) return candidate;
  }
  throw new AppError(409, "SLUG_UNAVAILABLE", "Could not generate a unique workspace URL.");
}
