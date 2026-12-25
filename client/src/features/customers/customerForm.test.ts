import { describe, expect, it } from "vitest";
import {
  EMPTY_CUSTOMER_FORM,
  FIELD_LIMITS,
  customerFormToInput,
  validateCustomerForm,
  type CustomerFormValues,
} from "./customerForm";

const validForm: CustomerFormValues = {
  name: "Ada Lovelace",
  email: "ada@example.com",
  phone: "555-0100",
  company: "Analytical Engines",
  notes: "Prefers morning contact",
};

const emptyForm: CustomerFormValues = { ...EMPTY_CUSTOMER_FORM };

describe("validateCustomerForm", () => {
  it("accepts a fully populated valid form", () => {
    expect(validateCustomerForm(validForm)).toEqual({});
  });

  it("accepts a form with only the required name", () => {
    expect(validateCustomerForm({ ...emptyForm, name: "Grace Hopper" })).toEqual({});
  });

  it("requires a name", () => {
    expect(validateCustomerForm(emptyForm)).toEqual({ name: "Name is required." });
  });

  it("treats a whitespace-only name as missing", () => {
    expect(validateCustomerForm({ ...emptyForm, name: "   \t  " })).toEqual({ name: "Name is required." });
  });

  it("accepts a valid email address", () => {
    expect(validateCustomerForm({ ...emptyForm, name: "A", email: "user.name+tag@sub.example.co" })).toEqual({});
  });

  it("rejects an invalid email address", () => {
    expect(validateCustomerForm({ ...emptyForm, name: "A", email: "not-an-email" })).toEqual({
      email: "Enter a valid email address.",
    });
  });

  it("rejects an email without a domain dot", () => {
    expect(validateCustomerForm({ ...emptyForm, name: "A", email: "a@b" })).toEqual({
      email: "Enter a valid email address.",
    });
  });

  it("allows the email field to be omitted or empty", () => {
    expect(validateCustomerForm({ ...emptyForm, name: "A", email: "" })).toEqual({});
    expect(validateCustomerForm({ ...emptyForm, name: "A", email: "   " })).toEqual({});
  });

  it("accepts a name at the maximum length and rejects one over it", () => {
    const atLimit = "n".repeat(FIELD_LIMITS.name);
    const overLimit = "n".repeat(FIELD_LIMITS.name + 1);
    expect(validateCustomerForm({ ...emptyForm, name: atLimit })).toEqual({});
    expect(validateCustomerForm({ ...emptyForm, name: overLimit })).toEqual({
      name: `Name must be ${FIELD_LIMITS.name} characters or fewer.`,
    });
  });

  it("rejects an over-limit email before checking its format", () => {
    const overLimit = `${"a".repeat(FIELD_LIMITS.email)}@x.co`;
    expect(overLimit.length).toBeGreaterThan(FIELD_LIMITS.email);
    expect(validateCustomerForm({ ...emptyForm, name: "A", email: overLimit })).toEqual({
      email: `Email must be ${FIELD_LIMITS.email} characters or fewer.`,
    });
  });

  it("enforces phone, company, and notes length limits", () => {
    const over = {
      ...emptyForm,
      name: "A",
      phone: "p".repeat(FIELD_LIMITS.phone + 1),
      company: "c".repeat(FIELD_LIMITS.company + 1),
      notes: "n".repeat(FIELD_LIMITS.notes + 1),
    };
    const errors = validateCustomerForm(over);
    expect(errors.phone).toBe(`Phone must be ${FIELD_LIMITS.phone} characters or fewer.`);
    expect(errors.company).toBe(`Company must be ${FIELD_LIMITS.company} characters or fewer.`);
    expect(errors.notes).toBe(`Notes must be ${FIELD_LIMITS.notes} characters or fewer.`);
    expect(errors.name).toBeUndefined();
    expect(errors.email).toBeUndefined();
  });

  it("accepts optional fields at their maximum length", () => {
    const atLimit: CustomerFormValues = {
      ...emptyForm,
      name: "A",
      email: `${"a".repeat(FIELD_LIMITS.email - "@example.co".length)}@example.co`,
      phone: "p".repeat(FIELD_LIMITS.phone),
      company: "c".repeat(FIELD_LIMITS.company),
      notes: "n".repeat(FIELD_LIMITS.notes),
    };
    expect(atLimit.email.length).toBe(FIELD_LIMITS.email);
    expect(validateCustomerForm(atLimit)).toEqual({});
  });

  it("reports multiple simultaneous errors keyed by field", () => {
    const errors = validateCustomerForm({
      ...emptyForm,
      name: "",
      email: "bad",
      phone: "p".repeat(FIELD_LIMITS.phone + 1),
    });
    expect(errors).toEqual({
      name: "Name is required.",
      email: "Enter a valid email address.",
      phone: `Phone must be ${FIELD_LIMITS.phone} characters or fewer.`,
    });
    expect(Object.keys(errors).sort()).toEqual(["email", "name", "phone"]);
  });
});

describe("customerFormToInput", () => {
  it("trims all fields and preserves populated values", () => {
    expect(customerFormToInput({
      name: "  Ada Lovelace  ",
      email: "  ada@example.com ",
      phone: " 555-0100 ",
      company: " Analytical Engines ",
      notes: " Prefers mornings ",
    })).toEqual({
      name: "Ada Lovelace",
      email: "ada@example.com",
      phone: "555-0100",
      company: "Analytical Engines",
      notes: "Prefers mornings",
    });
  });

  it("converts blank optional fields to null", () => {
    expect(customerFormToInput({
      ...emptyForm,
      name: "  Solo  ",
      email: "   ",
      phone: "",
      company: "   ",
      notes: "",
    })).toEqual({
      name: "Solo",
      email: null,
      phone: null,
      company: null,
      notes: null,
    });
  });

  it("maps every form field to the API payload shape", () => {
    const input = customerFormToInput(validForm);
    expect(Object.keys(input).sort()).toEqual(["company", "email", "name", "notes", "phone"]);
  });
});
