import type {
  TicketCategory,
  TicketDetail,
  TicketUpdateInput,
} from "../../types/ticket";
import { TICKET_FIELD_LIMITS } from "./ticketForm";

/**
 * Ticket Details edit-form helpers — pure validation, dirty-checking and
 * payload mapping for PATCH /tickets/:ticketId (subject/description/category
 * only). Mirrors the ticketForm.ts / customerForm.ts convention: no React,
 * browser, service, or network dependencies.
 */

export interface TicketEditFormValues {
  subject: string;
  description: string;
  /** "" means no category — maps to explicit null in the PATCH payload. */
  category: TicketCategory | "";
}

export function ticketToEditForm(ticket: TicketDetail): TicketEditFormValues {
  return {
    subject: ticket.subject,
    description: ticket.description,
    category: ticket.category ?? "",
  };
}

export type TicketEditField = "subject" | "description";
export type TicketEditErrors = Partial<Record<TicketEditField, string>>;

export function validateTicketEditForm(form: TicketEditFormValues): TicketEditErrors {
  const errors: TicketEditErrors = {};

  const subject = form.subject.trim();
  if (!subject) errors.subject = "Subject is required.";
  else if (subject.length > TICKET_FIELD_LIMITS.subject) {
    errors.subject = `Subject must be ${TICKET_FIELD_LIMITS.subject} characters or fewer.`;
  }

  const description = form.description.trim();
  if (!description) errors.description = "Description is required.";
  else if (description.length > TICKET_FIELD_LIMITS.description) {
    errors.description = `Description must be ${TICKET_FIELD_LIMITS.description} characters or fewer.`;
  }

  return errors;
}

/** True when any editable field differs from the confirmed ticket DTO. */
export function ticketEditFormDirty(
  form: TicketEditFormValues,
  ticket: TicketDetail
): boolean {
  return (
    form.subject.trim() !== ticket.subject.trim() ||
    form.description.trim() !== ticket.description.trim() ||
    (form.category || null) !== ticket.category
  );
}

/**
 * Maps validated form values to the PATCH payload, including only fields
 * that actually changed — the backend treats absent keys as untouched and
 * explicit null clears the category.
 */
export function ticketEditFormToInput(
  form: TicketEditFormValues,
  ticket: TicketDetail
): TicketUpdateInput {
  const input: TicketUpdateInput = {};
  const subject = form.subject.trim();
  const description = form.description.trim();

  if (subject !== ticket.subject.trim()) input.subject = subject;
  if (description !== ticket.description.trim()) input.description = description;
  const category = form.category || null;
  if (category !== ticket.category) input.category = category;

  return input;
}
