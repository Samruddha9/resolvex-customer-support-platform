import type { TicketCategory, TicketStatus } from "./ticket";

/**
 * Public customer submission DTOs — Phase 6B backend contract.
 * Base: POST /api/v1/public/businesses/:businessSlug/tickets.
 * The 201 response is the only place the one-time access URL is disclosed;
 * the replayed 200 duplicate response intentionally carries no ticket or
 * access data.
 */

export interface PublicSubmissionInput {
  name: string;
  email: string;
  subject: string;
  description: string;
  /** Backend enum; omitted entirely when the customer picks no category. */
  category?: TicketCategory;
}

/** Customer-safe ticket DTO — never exposes ticketId or staff data. */
export interface PublicTicketDto {
  reference: string;
  subject: string;
  category: TicketCategory | null;
  status: TicketStatus;
  /** ISO 8601 timestamps (JSON-serialized Dates). */
  createdAt: string;
  updatedAt: string;
}

/** 201 response: new ticket plus the one-time access URL and its expiry. */
export interface PublicSubmissionCreated {
  ticket: PublicTicketDto;
  access: {
    url: string;
    expiresAt: string;
  };
}

/** 200 idempotent replay — the access URL was disclosed exactly once. */
export interface PublicSubmissionDuplicate {
  duplicate: true;
  message: string;
}

export type PublicSubmissionResponse =
  | PublicSubmissionCreated
  | PublicSubmissionDuplicate;
