import { apiFetch } from "./api";
import type {
  MessageCreatedResponse,
  MessageListQuery,
  MessageListResponse,
} from "../types/message";
import type {
  CustomerTicketListQuery,
  TicketAssignmentInput,
  TicketCreateInput,
  TicketDetail,
  TicketListQuery,
  TicketListResponse,
  TicketMutationResponse,
  TicketNoteCreateInput,
  TicketNoteResponse,
  TicketPriorityUpdateInput,
  TicketStatusUpdateInput,
  TicketUpdateInput,
} from "../types/ticket";

/**
 * Ticket Management API service (Stage 5B backend contract).
 * Session cookie auth via credentials: "include" in apiFetch.
 * All endpoints are workspace-scoped server-side; `ticketId` path segments
 * are database IDs (cuid), never human-readable RX references.
 */

function appendQuery(path: string, params: URLSearchParams): string {
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

function listQueryParams(query: TicketListQuery | CustomerTicketListQuery): URLSearchParams {
  const params = new URLSearchParams();
  if (query.q) params.set("q", query.q);
  if (query.status) params.set("status", query.status);
  if (query.priority) params.set("priority", query.priority);
  if (query.category) params.set("category", query.category);
  if ("customerId" in query && query.customerId) {
    params.set("customerId", query.customerId);
  }
  if (query.assigneeId) params.set("assigneeId", query.assigneeId);
  if (query.from) params.set("from", query.from);
  if (query.to) params.set("to", query.to);
  if (query.sortBy) params.set("sortBy", query.sortBy);
  if (query.sortDir) params.set("sortDir", query.sortDir);
  if (query.page !== undefined) params.set("page", String(query.page));
  if (query.pageSize !== undefined) params.set("pageSize", String(query.pageSize));
  return params;
}

export const ticketsService = {
  listTickets(query: TicketListQuery = {}): Promise<TicketListResponse> {
    return apiFetch<TicketListResponse>(
      appendQuery("/tickets", listQueryParams(query))
    );
  },

  getTicket(ticketId: string): Promise<{ ticket: TicketDetail }> {
    return apiFetch<{ ticket: TicketDetail }>(
      `/tickets/${encodeURIComponent(ticketId)}`
    );
  },

  createTicket(input: TicketCreateInput): Promise<TicketMutationResponse> {
    return apiFetch<TicketMutationResponse>("/tickets", { body: input });
  },

  updateTicket(
    ticketId: string,
    input: TicketUpdateInput
  ): Promise<TicketMutationResponse> {
    return apiFetch<TicketMutationResponse>(
      `/tickets/${encodeURIComponent(ticketId)}`,
      { method: "PATCH", body: input }
    );
  },

  updateTicketStatus(
    ticketId: string,
    input: TicketStatusUpdateInput
  ): Promise<TicketMutationResponse> {
    return apiFetch<TicketMutationResponse>(
      `/tickets/${encodeURIComponent(ticketId)}/status`,
      { method: "POST", body: input }
    );
  },

  updateTicketPriority(
    ticketId: string,
    input: TicketPriorityUpdateInput
  ): Promise<TicketMutationResponse> {
    return apiFetch<TicketMutationResponse>(
      `/tickets/${encodeURIComponent(ticketId)}/priority`,
      { method: "POST", body: input }
    );
  },

  assignTicket(
    ticketId: string,
    input: TicketAssignmentInput
  ): Promise<TicketMutationResponse> {
    return apiFetch<TicketMutationResponse>(
      `/tickets/${encodeURIComponent(ticketId)}/assignment`,
      { method: "POST", body: input }
    );
  },

  addTicketNote(
    ticketId: string,
    input: TicketNoteCreateInput
  ): Promise<TicketNoteResponse> {
    return apiFetch<TicketNoteResponse>(
      `/tickets/${encodeURIComponent(ticketId)}/notes`,
      { method: "POST", body: input }
    );
  },

  /**
   * Staff conversation read (Phase 6C) — public Message records only,
   * oldest-first keyset pages. InternalNotes are a separate model and are
   * never returned here.
   */
  listTicketMessages(
    ticketId: string,
    query: MessageListQuery = {}
  ): Promise<MessageListResponse> {
    const params = new URLSearchParams();
    if (query.limit !== undefined) params.set("limit", String(query.limit));
    if (query.cursor) params.set("cursor", query.cursor);
    const qs = params.toString();
    return apiFetch<MessageListResponse>(
      `/tickets/${encodeURIComponent(ticketId)}/messages${qs ? `?${qs}` : ""}`
    );
  },

  /** Staff public reply (Phase 6C) — sender identity is session-derived. */
  createTicketMessage(
    ticketId: string,
    input: { body: string }
  ): Promise<MessageCreatedResponse> {
    return apiFetch<MessageCreatedResponse>(
      `/tickets/${encodeURIComponent(ticketId)}/messages`,
      { body: input }
    );
  },

  listCustomerTickets(
    customerId: string,
    query: CustomerTicketListQuery = {}
  ): Promise<TicketListResponse> {
    return apiFetch<TicketListResponse>(
      appendQuery(
        `/customers/${encodeURIComponent(customerId)}/tickets`,
        listQueryParams(query)
      )
    );
  },
};
