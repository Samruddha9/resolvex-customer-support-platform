import { apiFetch } from "./api";
import type {
  MessageCreatedResponse,
  MessageListQuery,
  MessageListResponse,
  PortalSessionExchangeResponse,
  PortalTicketResponse,
} from "../types/message";

/**
 * Customer portal API service (Phase 6A/6B/6C backend contract).
 * Session cookie auth via credentials: "include" in apiFetch — the cookie
 * is scoped to a single ticket by the backend. A session is established by
 * exchanging a one-time access-link token (POST /portal/session/exchange);
 * the raw token never appears in portal API calls after exchange.
 */

function appendQuery(path: string, params: URLSearchParams): string {
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

function messagesQueryParams(query: MessageListQuery = {}): URLSearchParams {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  if (query.cursor) params.set("cursor", query.cursor);
  return params;
}

export const portalService = {
  /** Exchanges an access-link token for a ticket-scoped customer session. */
  exchangeSession(token: string): Promise<PortalSessionExchangeResponse> {
    return apiFetch<PortalSessionExchangeResponse>("/portal/session/exchange", {
      body: { token },
    });
  },

  /** Customer-safe ticket summary for the session's own ticket. */
  getTicket(ticketId: string): Promise<PortalTicketResponse> {
    return apiFetch<PortalTicketResponse>(
      `/portal/tickets/${encodeURIComponent(ticketId)}`
    );
  },

  /** Oldest-first page of public messages for the session's own ticket. */
  listMessages(
    ticketId: string,
    query: MessageListQuery = {}
  ): Promise<MessageListResponse> {
    return apiFetch<MessageListResponse>(
      appendQuery(
        `/portal/tickets/${encodeURIComponent(ticketId)}/messages`,
        messagesQueryParams(query)
      )
    );
  },

  /** Creates a CUSTOMER reply; returns the confirmed four-field message. */
  createMessage(
    ticketId: string,
    input: { body: string }
  ): Promise<MessageCreatedResponse> {
    return apiFetch<MessageCreatedResponse>(
      `/portal/tickets/${encodeURIComponent(ticketId)}/messages`,
      { body: input }
    );
  },

  /** Tolerant logout — revokes the session server-side and clears the cookie. */
  logout(ticketId: string): Promise<void> {
    return apiFetch<void>(
      `/portal/tickets/${encodeURIComponent(ticketId)}/logout`,
      { method: "POST" }
    );
  },
};
