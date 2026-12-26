import { describe, expect, it } from "vitest";
import {
  EMPTY_TICKET_FORM,
  TICKET_FIELD_LIMITS,
  ticketFormToInput,
  validateTicketForm,
  type TicketFormValues,
} from "./ticketForm";

const validForm: TicketFormValues = {
  customerId: "cust_1",
  customerName: "Ada Lovelace",
  customerEmail: "ada@example.com",
  subject: "Cannot log in",
  description: "Password reset loop",
  category: "TECHNICAL",
  assigneeId: "mem_1",
};

const emptyForm: TicketFormValues = { ...EMPTY_TICKET_FORM };

describe("validateTicketForm", () => {
  it("accepts a fully populated valid form", () => {
    expect(validateTicketForm(validForm)).toEqual({});
  });

  it("requires a customer selection", () => {
    const errors = validateTicketForm({ ...validForm, customerId: "" });
    expect(errors.customerId).toBeTruthy();
  });

  it("requires subject and description", () => {
    const errors = validateTicketForm({ ...emptyForm });
    expect(errors.customerId).toBeTruthy();
    expect(errors.subject).toBeTruthy();
    expect(errors.description).toBeTruthy();
  });

  it("rejects subject over 200 characters", () => {
    const errors = validateTicketForm({
      ...validForm,
      subject: "x".repeat(TICKET_FIELD_LIMITS.subject + 1),
    });
    expect(errors.subject).toBeTruthy();
  });

  it("rejects description over 10000 characters", () => {
    const errors = validateTicketForm({
      ...validForm,
      description: "x".repeat(TICKET_FIELD_LIMITS.description + 1),
    });
    expect(errors.description).toBeTruthy();
  });

  it("treats whitespace-only subject/description as missing", () => {
    const errors = validateTicketForm({ ...validForm, subject: "   ", description: "\n\t " });
    expect(errors.subject).toBeTruthy();
    expect(errors.description).toBeTruthy();
  });
});

describe("ticketFormToInput", () => {
  it("maps required fields and omits empty optionals", () => {
    const input = ticketFormToInput({
      ...validForm,
      category: "",
      assigneeId: "",
    });
    expect(input).toEqual({
      customerId: "cust_1",
      subject: "Cannot log in",
      description: "Password reset loop",
    });
    expect(input).not.toHaveProperty("category");
    expect(input).not.toHaveProperty("assigneeId");
    expect(input).not.toHaveProperty("priority");
    expect(input).not.toHaveProperty("status");
  });

  it("includes category and assigneeId when set", () => {
    const input = ticketFormToInput(validForm);
    expect(input.category).toBe("TECHNICAL");
    expect(input.assigneeId).toBe("mem_1");
  });

  it("trims subject and description", () => {
    const input = ticketFormToInput({
      ...validForm,
      subject: "  Padded subject  ",
      description: "  Padded description  ",
    });
    expect(input.subject).toBe("Padded subject");
    expect(input.description).toBe("Padded description");
  });

  it("never includes priority — backend defaults to MEDIUM", () => {
    const input = ticketFormToInput(validForm);
    expect("priority" in input).toBe(false);
  });
});
