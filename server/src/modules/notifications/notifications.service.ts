import { Prisma } from "@prisma/client";
import type { NotificationType } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { AppError } from "../../middleware/error-handler";
import {
  decodeNotificationCursor,
  encodeNotificationCursor,
  toNotificationDto,
  type NotificationDto,
} from "./notifications.dto";
import type { ListNotificationsQuery } from "./notifications.schemas";

export interface NotificationListResult {
  notifications: NotificationDto[];
  pagination: { nextCursor: string | null; hasMore: boolean };
}

/**
 * TIMESTAMP RULE (S2d): Notification.createdAt/readAt are TIMESTAMP(3)
 * WITHOUT time zone written by DB now() in the session TimeZone. Raw
 * SQL comparisons therefore use the cursor's wall-clock `stamp` cast to
 * ::timestamp — never a Prisma Date param, which would reintroduce a
 * session-TZ shift and let rows newer than the cursor leak into later
 * pages. Values coming back from $queryRaw may be Date or wall-string;
 * coerceTs normalizes both to the same wall-as-UTC Date convention the
 * rest of the API already emits.
 */
function coerceTs(v: unknown): Date | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v;
  return new Date(String(v).replace(" ", "T") + "Z");
}

interface RawNotificationRow {
  id: string;
  type: string;
  ticketId: string;
  readAt: unknown;
  createdAt: unknown;
}

function notFound(): AppError {
  return new AppError(404, "NOT_FOUND", "Notification not found.");
}

/**
 * Newest-first keyset page of the caller's notifications, scoped to
 * businessId + userId. Cursor is (createdAt DESC, id DESC) compared in
 * the raw timestamp domain; rows inserted after a page was fetched are
 * newer than the cursor and can never duplicate or skip returned rows.
 */
export async function listNotifications(
  businessId: string,
  userId: string,
  query: ListNotificationsQuery
): Promise<NotificationListResult> {
  const cursor = query.cursor ? decodeNotificationCursor(query.cursor) : null;
  const mode =
    query.unread === "true" ? "unread" : query.unread === "false" ? "read" : "all";
  const stamp = cursor?.stamp ?? null;

  const rows = await prisma.$queryRaw<RawNotificationRow[]>(Prisma.sql`
    SELECT "id", "type", "ticketId", "readAt", "createdAt"
    FROM "Notification"
    WHERE "businessId" = ${businessId}
      AND "userId" = ${userId}
      AND (
        ${mode}::text = 'all'
        OR (${mode}::text = 'unread' AND "readAt" IS NULL)
        OR (${mode}::text = 'read' AND "readAt" IS NOT NULL)
      )
      AND (
        ${stamp}::timestamp IS NULL
        OR "createdAt" < ${stamp}::timestamp
        OR ("createdAt" = ${stamp}::timestamp AND "id" < ${cursor?.id ?? ""})
      )
    ORDER BY "createdAt" DESC, "id" DESC
    LIMIT ${query.limit + 1}`);

  const hasMore = rows.length > query.limit;
  const page = rows.slice(0, query.limit);

  const notifications = page.map((r) =>
    toNotificationDto({
      id: r.id,
      type: r.type as NotificationType,
      ticketId: r.ticketId,
      readAt: coerceTs(r.readAt),
      createdAt: coerceTs(r.createdAt) as Date,
    })
  );
  const last = page[page.length - 1];

  return {
    notifications,
    pagination: {
      nextCursor:
        hasMore && last
          ? encodeNotificationCursor({
              id: last.id,
              createdAt: coerceTs(last.createdAt) as Date,
            })
          : null,
      hasMore,
    },
  };
}

export async function countUnreadNotifications(
  businessId: string,
  userId: string
): Promise<{ unreadCount: number }> {
  const count = await prisma.notification.count({
    where: { businessId, userId, readAt: null },
  });
  return { unreadCount: count };
}

/**
 * Idempotent mark-read. COALESCE preserves the original readAt on repeat
 * calls; the scoped WHERE makes cross-business/cross-user ids invisible
 * (404). readAt uses SQL now() normalized to UTC wall digits —
 * `(now() AT TIME ZONE 'UTC')` — matching the domain Prisma writes
 * createdAt in, so both timestamps serialize chronologically. Never a
 * JS Date.
 */
export async function markNotificationRead(
  businessId: string,
  userId: string,
  notificationId: string
): Promise<NotificationDto> {
  const row = await prisma.$queryRaw<
    Array<{
      id: string;
      type: NotificationDto["type"];
      ticketId: string;
      readAt: unknown;
      createdAt: unknown;
    }>
  >(Prisma.sql`
    UPDATE "Notification"
    SET "readAt" = COALESCE("readAt", (now() AT TIME ZONE 'UTC'))
    WHERE "id" = ${notificationId}
      AND "businessId" = ${businessId}
      AND "userId" = ${userId}
    RETURNING "id", "type", "ticketId", "readAt", "createdAt"`);

  const updated = row[0];
  if (!updated) throw notFound();
  return toNotificationDto({
    id: updated.id,
    type: updated.type,
    ticketId: updated.ticketId,
    readAt: coerceTs(updated.readAt),
    createdAt: coerceTs(updated.createdAt) as Date,
  });
}

/**
 * Mark-all-read: ONE atomic UPDATE over currently-unread rows for this
 * business+user. readAt = SQL now() normalized to UTC wall digits
 * (`(now() AT TIME ZONE 'UTC')`), same domain as createdAt; the
 * statement snapshot means rows committed after it began remain unread.
 * Returns the affected count.
 */
export async function markAllNotificationsRead(
  businessId: string,
  userId: string
): Promise<{ updated: number }> {
  const updated = await prisma.$executeRaw(Prisma.sql`
    UPDATE "Notification"
    SET "readAt" = (now() AT TIME ZONE 'UTC')
    WHERE "businessId" = ${businessId}
      AND "userId" = ${userId}
      AND "readAt" IS NULL`);
  return { updated };
}
