/**
 * Ticket Management DTOs — Stage 5B backend contract.
 * Base: /api/v1/tickets endpoints plus GET /api/v1/customers/:customerId/tickets.
 * Enum values are the backend's SCREAMING_SNAKE literals; UI display mappings
 * live in utils/ticketDisplay.ts.
 */

export type TicketStatus = "OPEN" | "IN_PROGRESS" | "WAITING" | "RESOLVED";
export type TicketPriority = "LOW" | "MEDIUM" | "HIGH" | "URGENT";
export type TicketCategory = "GENERAL" | "TECHNICAL" | "BILLING" | "ACCOUNT" | "OTHER";

/** Customer summary embedded in ticket list/detail responses. */
export interface TicketCustomerSummary {
  customerId: string;
  name: string;
  email: string | null;
}

/** Assignee summary — a workspace membership, nullable when unassigned. */
export interface TicketAssigneeSummary {
  membershipId: string;
  userId: string;
  name: string;
}

/** Creator / note-author summary — a user, nullable when deleted. */
export interface TicketPersonSummary {
  userId: string;
  name: string;
}

/** Ticket inbox row — GET /tickets items. No description or notes. */
export interface TicketListItem {
  ticketId: string;
  reference: string;
  subject: string;
  category: TicketCategory | null;
  status: TicketStatus;
  priority: TicketPriority;
  customer: TicketCustomerSummary;
  assignee: TicketAssigneeSummary | null;
  /** ISO 8601 timestamps (JSON-serialized Dates). */
  createdAt: string;
  updatedAt: string;
}

/** Append-only internal note embedded in ticket detail responses. */
export interface TicketInternalNote {
  noteId: string;
  body: string;
  author: TicketPersonSummary | null;
  createdAt: string;
}

/** Ticket detail — GET /tickets/:ticketId and mutation responses. */
export interface TicketDetail extends TicketListItem {
  description: string;
  creator: TicketPersonSummary | null;
  notes: TicketInternalNote[];
}

/** GET /tickets response envelope. */
export interface TicketListResponse {
  tickets: TicketListItem[];
  page: number;
  pageSize: number;
  total: number;
}

/** Single-ticket mutation response envelope ({ ticket }). */
export interface TicketMutationResponse {
  ticket: TicketDetail;
}

/** POST /tickets/:ticketId/notes response envelope ({ note }). */
export interface TicketNoteResponse {
  note: TicketInternalNote;
}

/** Sortable fields whitelisted by the backend inbox endpoint. */
export type TicketSortField = "createdAt" | "updatedAt" | "priority" | "reference";
export type TicketSortDirection = "asc" | "desc";

/**
 * Query params for GET /tickets.
 * `assigneeId` accepts a membership ID or the literal "unassigned".
 * `from`/`to` filter the ticket createdAt range (ISO 8601).
 */
export interface TicketListQuery {
  q?: string;
  status?: TicketStatus;
  priority?: TicketPriority;
  category?: TicketCategory;
  customerId?: string;
  assigneeId?: string;
  from?: string;
  to?: string;
  sortBy?: TicketSortField;
  sortDir?: TicketSortDirection;
  page?: number;
  pageSize?: number;
}

/** Query params for GET /customers/:customerId/tickets (no customerId override). */
export type CustomerTicketListQuery = Omit<TicketListQuery, "customerId">;

/** POST /tickets request body. */
export interface TicketCreateInput {
  customerId: string;
  subject: string;
  description: string;
  category?: TicketCategory | null;
  priority?: TicketPriority;
  assigneeId?: string | null;
}

/**
 * PATCH /tickets/:ticketId request body.
 * Only subject/description/category are editable; status, priority and
 * assignment use their dedicated endpoints. Explicit null clears category.
 */
export interface TicketUpdateInput {
  subject?: string;
  description?: string;
  category?: TicketCategory | null;
}

export interface TicketStatusUpdateInput {
  status: TicketStatus;
}

export interface TicketPriorityUpdateInput {
  priority: TicketPriority;
}

/** assigneeId is a membership ID; null unassigns the ticket. */
export interface TicketAssignmentInput {
  assigneeId: string | null;
}

export interface TicketNoteCreateInput {
  body: string;
}
