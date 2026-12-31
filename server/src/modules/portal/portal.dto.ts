import type { MessageSenderType } from "@prisma/client";
import { AppError } from "../../middleware/error-handler";
import type { PublicTicketDto } from "../public/public.dto";

export type { PublicTicketDto as PortalTicketDto };

/**
 * Customer-safe message DTO. Exposes only the message id, body, sender type
 * and timestamp — never customerId, userId, ticketId, sender names or emails.
 */
export interface PortalMessageDto {
  id: string;
  body: string;
  senderType: MessageSenderType;
  createdAt: Date;
}

export interface PortalMessageRecord {
  id: string;
  body: string;
  senderType: MessageSenderType;
  createdAt: Date;
}

export function toPortalMessageDto(message: PortalMessageRecord): PortalMessageDto {
  return {
    id: message.id,
    body: message.body,
    senderType: message.senderType,
    createdAt: message.createdAt,
  };
}

export interface MessageCursor {
  createdAt: Date;
  id: string;
}

/**
 * Opaque Base64URL cursor carrying the keyset position
 * `{ createdAt, id }`. Only hashes/positions are encoded — no internal
 * ticket or customer identifiers are included.
 */
export function encodeMessageCursor(message: {
  id: string;
  createdAt: Date;
}): string {
  return Buffer.from(
    JSON.stringify({ createdAt: message.createdAt.toISOString(), id: message.id }),
    "utf8"
  ).toString("base64url");
}

export function decodeMessageCursor(cursor: string): MessageCursor {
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

  return { createdAt: date, id };
}

function invalidCursor(): AppError {
  return new AppError(400, "VALIDATION_ERROR", "Invalid cursor.");
}
