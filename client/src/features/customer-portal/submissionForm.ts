import type { TicketCategory } from "../../types/ticket";
import type { PublicSubmissionInput } from "../../types/public";

/**
 * Public ticket submission form helpers — pure validation and payload
 * mapping, mirroring the ticketForm.ts / customerForm.ts convention.
 * Limits match the backend publicSubmissionSchema exactly; the backend
 * remains the authority and re-validates every field.
 */

export const SUBMISSION_FIELD_LIMITS = {
  name: 120,
  email: 254,
  subject: 200,
  description: 10000,
} as const;

export interface SubmissionFormValues {
  name: string;
  email: string;
  subject: string;
  description: string;
  /** "" means no category (omitted from the payload → backend null). */
  category: TicketCategory | "";
}

export const EMPTY_SUBMISSION_FORM: SubmissionFormValues = {
  name: "",
  email: "",
  subject: "",
  description: "",
  category: "",
};

export type SubmissionFormField = "name" | "email" | "subject" | "description";
export type SubmissionFormErrors = Partial<
  Record<SubmissionFormField, string>
>;

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateSubmissionForm(
  form: SubmissionFormValues
): SubmissionFormErrors {
  const errors: SubmissionFormErrors = {};

  const name = form.name.trim();
  if (!name) errors.name = "Name is required.";
  else if (name.length > SUBMISSION_FIELD_LIMITS.name) {
    errors.name = `Name must be ${SUBMISSION_FIELD_LIMITS.name} characters or fewer.`;
  }

  const email = form.email.trim();
  if (!email) errors.email = "Email address is required.";
  else if (email.length > SUBMISSION_FIELD_LIMITS.email) {
    errors.email = `Email must be ${SUBMISSION_FIELD_LIMITS.email} characters or fewer.`;
  } else if (!emailPattern.test(email)) {
    errors.email = "Enter a valid email address.";
  }

  const subject = form.subject.trim();
  if (!subject) errors.subject = "Subject is required.";
  else if (subject.length > SUBMISSION_FIELD_LIMITS.subject) {
    errors.subject = `Subject must be ${SUBMISSION_FIELD_LIMITS.subject} characters or fewer.`;
  }

  const description = form.description.trim();
  if (!description) errors.description = "Description is required.";
  else if (description.length > SUBMISSION_FIELD_LIMITS.description) {
    errors.description = `Description must be ${SUBMISSION_FIELD_LIMITS.description} characters or fewer.`;
  }

  return errors;
}

/**
 * Maps validated form values to the POST body. Empty category is omitted —
 * the backend treats it as null. No other fields are ever sent.
 */
export function submissionFormToInput(
  form: SubmissionFormValues
): PublicSubmissionInput {
  const input: PublicSubmissionInput = {
    name: form.name.trim(),
    email: form.email.trim(),
    subject: form.subject.trim(),
    description: form.description.trim(),
  };
  if (form.category) input.category = form.category;
  return input;
}
