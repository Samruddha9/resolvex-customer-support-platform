import type { TicketCategory, TicketStatus } from "@prisma/client";

/**
 * Customer-facing ticket DTO for public submission responses.
 * Exposes only the public reference and safe ticket fields — never
 * ticketId, businessId, customerId, priority, assignee, or staff data.
 */
export interface PublicTicketDto {
  reference: string;
  subject: string;
  category: TicketCategory | null;
  status: TicketStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface PublicTicketRecord {
  reference: string;
  subject: string;
  category: TicketCategory | null;
  status: TicketStatus;
  createdAt: Date;
  updatedAt: Date;
}

export function toPublicTicketDto(ticket: PublicTicketRecord): PublicTicketDto {
  return {
    reference: ticket.reference,
    subject: ticket.subject,
    category: ticket.category,
    status: ticket.status,
    createdAt: ticket.createdAt,
    updatedAt: ticket.updatedAt,
  };
}
