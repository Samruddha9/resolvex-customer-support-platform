import type { TicketCategory, TicketCreateInput } from "../../types/ticket";

/**
 * Create Ticket form helpers — pure validation and payload mapping.
 * Mirrors the customerForm.ts convention: no React, browser, service, or
 * network dependencies.
 *
 * The backend owns ticket status (OPEN), priority (MEDIUM) and reference
 * generation — none of those appear in the form or payload (Decision D1).
 */

export const TICKET_FIELD_LIMITS = { subject: 200, description: 10000 } as const;

export interface TicketFormValues {
  /** Selected customer's database ID — required. */
  customerId: string;
  /** Display-only fields for the selected-customer summary chip. */
  customerName: string;
  customerEmail: string;
  subject: string;
  description: string;
  /** "" means no category (omitted from the payload → backend null). */
  category: TicketCategory | "";
  /** Selected agent's membershipId; "" means unassigned (omitted → null). */
  assigneeId: string;
}

export const EMPTY_TICKET_FORM: TicketFormValues = {
  customerId: "",
  customerName: "",
  customerEmail: "",
  subject: "",
  description: "",
  category: "",
  assigneeId: "",
};

export type TicketFormField = "customerId" | "subject" | "description";
export type TicketFormErrors = Partial<Record<TicketFormField, string>>;

export function validateTicketForm(form: TicketFormValues): TicketFormErrors {
  const errors: TicketFormErrors = {};

  if (!form.customerId) errors.customerId = "Select a customer.";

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

/**
 * Maps validated form values to the POST /tickets payload.
 * Empty category and unassigned assignee are omitted entirely — the backend
 * treats them as null. Priority and status are never sent.
 */
export function ticketFormToInput(form: TicketFormValues): TicketCreateInput {
  const input: TicketCreateInput = {
    customerId: form.customerId,
    subject: form.subject.trim(),
    description: form.description.trim(),
  };
  if (form.category) input.category = form.category;
  if (form.assigneeId) input.assigneeId = form.assigneeId;
  return input;
}
