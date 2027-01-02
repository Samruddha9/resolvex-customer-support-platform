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

/**
 * 201 response: new ticket plus delivery metadata. Phase 7A S3c (D-C2):
 * the usable access URL is never returned — `url` is always null and the
 * credential arrives exclusively by email (`delivery: "email"`).
 */
export interface PublicSubmissionCreated {
  ticket: PublicTicketDto;
  access: {
    url: string | null;
    expiresAt: string;
    delivery: "email";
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

/** POST .../verify-email — Phase 7A S3c outcomes. */
export interface VerifyEmailResponse {
  outcome: "VERIFIED" | "ALREADY_VERIFIED";
}
