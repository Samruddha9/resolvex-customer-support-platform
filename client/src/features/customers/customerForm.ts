import type { CustomerCreateInput } from "../../types/customer";

/**
 * Customer form helpers — pure validation and payload mapping shared by the
 * Create and Edit customer flows in CustomerManagementScreen.
 * No React, browser, service, or network dependencies.
 */

export const FIELD_LIMITS = { name: 120, email: 254, phone: 40, company: 160, notes: 2000 } as const;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const EMPTY_CUSTOMER_FORM = { name: "", email: "", phone: "", company: "", notes: "" };

export type CustomerFormField = keyof typeof EMPTY_CUSTOMER_FORM;
export type CustomerFormErrors = Partial<Record<CustomerFormField, string>>;
export type CustomerFormValues = typeof EMPTY_CUSTOMER_FORM;

export function validateCustomerForm(form: CustomerFormValues): CustomerFormErrors {
  const errors: CustomerFormErrors = {};
  const name = form.name.trim();
  if (!name) errors.name = "Name is required.";
  else if (name.length > FIELD_LIMITS.name) errors.name = `Name must be ${FIELD_LIMITS.name} characters or fewer.`;

  const email = form.email.trim();
  if (email) {
    if (email.length > FIELD_LIMITS.email) errors.email = `Email must be ${FIELD_LIMITS.email} characters or fewer.`;
    else if (!EMAIL_PATTERN.test(email)) errors.email = "Enter a valid email address.";
  }

  if (form.phone.trim().length > FIELD_LIMITS.phone) errors.phone = `Phone must be ${FIELD_LIMITS.phone} characters or fewer.`;
  if (form.company.trim().length > FIELD_LIMITS.company) errors.company = `Company must be ${FIELD_LIMITS.company} characters or fewer.`;
  if (form.notes.trim().length > FIELD_LIMITS.notes) errors.notes = `Notes must be ${FIELD_LIMITS.notes} characters or fewer.`;

  return errors;
}

/** Trims every field; blank optional fields become null for the API payload. */
export function customerFormToInput(form: CustomerFormValues): CustomerCreateInput {
  return {
    name: form.name.trim(),
    email: form.email.trim() || null,
    phone: form.phone.trim() || null,
    company: form.company.trim() || null,
    notes: form.notes.trim() || null,
  };
}
