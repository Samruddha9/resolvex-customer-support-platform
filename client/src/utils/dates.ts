/**
 * Small ISO-8601 date formatting helpers for API timestamps.
 * No dependencies — uses Intl.DateTimeFormat. Invalid or missing values
 * render as an em dash rather than throwing or showing "Invalid Date".
 */

const EMPTY = "—";

function toValidDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** "Dec 20, 2026, 8:14 AM" — date and time. */
export function formatDateTime(value: string | null | undefined): string {
  const date = toValidDate(value);
  if (!date) return EMPTY;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

/** "Dec 20, 2026" — date only. */
export function formatDate(value: string | null | undefined): string {
  const date = toValidDate(value);
  if (!date) return EMPTY;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}
