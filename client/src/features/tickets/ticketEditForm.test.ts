import { describe, expect, it } from "vitest";
import type { TicketDetail } from "../../types/ticket";
import {
  ticketEditFormDirty,
  ticketEditFormToInput,
  ticketToEditForm,
  validateTicketEditForm,
  type TicketEditFormValues,
} from "./ticketEditForm";

const baseTicket: TicketDetail = {
  ticketId: "t1",
  reference: "RX-00001",
  subject: "Cannot log in",
  description: "Password reset loop.",
  category: "TECHNICAL",
  status: "OPEN",
  priority: "MEDIUM",
  customer: { customerId: "c1", name: "Sarah Johnson", email: "s@example.com" },
  assignee: null,
  creator: { userId: "u1", name: "Owner" },
  notes: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const baseForm: TicketEditFormValues = {
  subject: "Cannot log in",
  description: "Password reset loop.",
  category: "TECHNICAL",
};

describe("ticketToEditForm", () => {
  it("prefills from the ticket DTO", () => {
    expect(ticketToEditForm(baseTicket)).toEqual(baseForm);
  });

  it("maps a null category to the empty option", () => {
    expect(ticketToEditForm({ ...baseTicket, category: null }).category).toBe("");
  });
});

describe("validateTicketEditForm", () => {
  it("passes a valid form", () => {
    expect(validateTicketEditForm(baseForm)).toEqual({});
  });

  it("requires subject and description", () => {
    const errors = validateTicketEditForm({ subject: "  ", description: "", category: "" });
    expect(errors.subject).toBeTruthy();
    expect(errors.description).toBeTruthy();
  });

  it("enforces field limits", () => {
    const errors = validateTicketEditForm({
      subject: "x".repeat(201),
      description: "y".repeat(10001),
      category: "",
    });
    expect(errors.subject).toMatch(/200/);
    expect(errors.description).toMatch(/10000/);
  });
});

describe("ticketEditFormDirty", () => {
  it("is false for unchanged values", () => {
    expect(ticketEditFormDirty(baseForm, baseTicket)).toBe(false);
  });

  it("detects whitespace-only trims as unchanged", () => {
    expect(
      ticketEditFormDirty({ ...baseForm, subject: " Cannot log in " }, baseTicket)
    ).toBe(false);
  });

  it("detects subject, description and category changes", () => {
    expect(ticketEditFormDirty({ ...baseForm, subject: "New" }, baseTicket)).toBe(true);
    expect(ticketEditFormDirty({ ...baseForm, description: "New" }, baseTicket)).toBe(true);
    expect(ticketEditFormDirty({ ...baseForm, category: "" }, baseTicket)).toBe(true);
  });

  it("treats empty category and null ticket category as equal", () => {
    const nullCat = { ...baseTicket, category: null };
    expect(ticketEditFormDirty({ ...baseForm, category: "" }, nullCat)).toBe(false);
  });
});

describe("ticketEditFormToInput", () => {
  it("returns an empty payload for no changes", () => {
    expect(ticketEditFormToInput(baseForm, baseTicket)).toEqual({});
  });

  it("includes only changed fields", () => {
    const input = ticketEditFormToInput({ ...baseForm, subject: "New subject" }, baseTicket);
    expect(input).toEqual({ subject: "New subject" });
  });

  it("maps empty category to explicit null", () => {
    const input = ticketEditFormToInput({ ...baseForm, category: "" }, baseTicket);
    expect(input).toEqual({ category: null });
  });

  it("omits category when unchanged", () => {
    const nullCat = { ...baseTicket, category: null };
    const input = ticketEditFormToInput({ ...baseForm, category: "" }, nullCat);
    expect(input).toEqual({});
  });

  it("sends a category enum value when set", () => {
    const input = ticketEditFormToInput({ ...baseForm, category: "BILLING" }, baseTicket);
    expect(input).toEqual({ category: "BILLING" });
  });
});
