import type { TicketCategory, TicketStatus } from "./ticket";

/**
 * Public conversation message DTO — shared by the customer portal and
 * staff ticket endpoints (Phase 6C).
 * Base: GET/POST /api/v1/portal/tickets/:ticketId/messages and
 * GET/POST /api/v1/tickets/:ticketId/messages.
 * Exposes only id, body, senderType and createdAt — never sender IDs,
 * emails, names, or ticket/business identifiers.
 */

export type MessageSenderType = "CUSTOMER" | "STAFF";

export interface ConversationMessage {
  id: string;
  body: string;
  senderType: MessageSenderType;
  /** ISO 8601 timestamp (JSON-serialized Date). */
  createdAt: string;
}

export interface MessagePagination {
  nextCursor: string | null;
  hasMore: boolean;
}

/** GET messages response envelope. */
export interface MessageListResponse {
  messages: ConversationMessage[];
  pagination: MessagePagination;
}

/** POST message response envelope ({ message }). */
export interface MessageCreatedResponse {
  message: ConversationMessage;
}

export interface MessageListQuery {
  /** 1–50, default 20. */
  limit?: number;
  /** Opaque cursor from a previous page's pagination.nextCursor. */
  cursor?: string;
}

/** Customer-safe ticket DTO — GET /api/v1/portal/tickets/:ticketId. */
export interface PortalTicket {
  reference: string;
  subject: string;
  category: TicketCategory | null;
  status: TicketStatus;
  createdAt: string;
  updatedAt: string;
}

export interface PortalTicketResponse {
  ticket: PortalTicket;
}

/** POST /api/v1/portal/session/exchange response. */
export interface PortalSessionExchangeResponse {
  ticketId: string;
  sessionExpiresAt: string;
}
