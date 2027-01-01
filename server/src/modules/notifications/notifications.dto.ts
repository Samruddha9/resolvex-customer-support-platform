import type { NotificationType } from "@prisma/client";
import { AppError } from "../../middleware/error-handler";

/**
 * Staff notification DTO — the ONLY shape exposed by the read APIs.
 * No actor IDs, message bodies, ticket subjects or other PII.
 */
export interface NotificationDto {
  id: string;
  type: NotificationType;
  ticketId: string;
  readAt: Date | null;
  createdAt: Date;
}

export interface NotificationRecord {
  id: string;
  type: NotificationType;
  ticketId: string;
  readAt: Date | null;
  createdAt: Date;
}

export function toNotificationDto(n: NotificationRecord): NotificationDto {
  return {
    id: n.id,
    type: n.type,
    ticketId: n.ticketId,
    readAt: n.readAt,
    createdAt: n.createdAt,
  };
}

export interface NotificationCursor {
  createdAt: Date;
  id: string;
  /**
   * Session-timezone wall-clock stamp ('YYYY-MM-DD HH:MM:SS.sss') derived
   * from the cursor's createdAt digits. Notification.createdAt is
   * TIMESTAMP(3) WITHOUT time zone written by DB now() in the session
   * TimeZone; Prisma surfaces it as a Date whose ISO digits ARE the
   * stored wall value. Passing those digits back as ::timestamp gives an
   * exact wall-domain comparison — routing the Date through Prisma
   * params would reintroduce a session-TZ shift and let fresh rows leak
   * into later pages.
   */
  stamp: string;
}

/**
 * Opaque Base64URL cursor carrying the keyset position
 * `{ createdAt, id }` for newest-first (DESC) pagination. Same encoding
 * contract as the portal message cursor; malformed input is a 400.
 */
export function encodeNotificationCursor(n: {
  id: string;
  createdAt: Date;
}): string {
  return Buffer.from(
    JSON.stringify({ createdAt: n.createdAt.toISOString(), id: n.id }),
    "utf8"
  ).toString("base64url");
}

export function decodeNotificationCursor(cursor: string): NotificationCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw invalidCursor();
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw invalidCursor();
  }

  const { createdAt, id } = parsed as Record<string, unknown>;
  const date = typeof createdAt === "string" ? new Date(createdAt) : null;
  if (
    date === null ||
    Number.isNaN(date.getTime()) ||
    typeof id !== "string" ||
    id.length === 0
  ) {
    throw invalidCursor();
  }

  const stamp = date.toISOString().slice(0, 23).replace("T", " ");
  return { createdAt: date, id, stamp };
}

function invalidCursor(): AppError {
  return new AppError(400, "VALIDATION_ERROR", "Invalid cursor.");
}
