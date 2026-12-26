import { describe, it, expect } from "vitest";
import {
  createTicketSchema,
  createTicketNoteSchema,
  listTicketsQuerySchema,
  listCustomerTicketsQuerySchema,
  ticketAssignmentSchema,
  updateTicketSchema,
} from "../../src/modules/tickets/tickets.schemas";

const validCreate = {
  customerId: "cust_1",
  subject: "Login issue",
  description: "Cannot log in",
};

describe("createTicketSchema", () => {
  it("accepts a minimal valid payload and applies defaults elsewhere", () => {
    const parsed = createTicketSchema.parse(validCreate);
    expect(parsed.subject).toBe("Login issue");
    expect(parsed.category).toBeUndefined();
    expect(parsed.priority).toBeUndefined();
    expect(parsed.assigneeId).toBeUndefined();
  });

  it("trims subject and description", () => {
    const parsed = createTicketSchema.parse({
      ...validCreate,
      subject: "  Padded  ",
      description: "  Body  ",
    });
    expect(parsed.subject).toBe("Padded");
    expect(parsed.description).toBe("Body");
  });

  it("rejects empty subject and description", () => {
    expect(() =>
      createTicketSchema.parse({ ...validCreate, subject: "   " })
    ).toThrow();
    expect(() =>
      createTicketSchema.parse({ ...validCreate, description: "" })
    ).toThrow();
  });

  it("rejects missing customerId and unknown keys", () => {
    expect(() =>
      createTicketSchema.parse({ subject: "x", description: "y" })
    ).toThrow();
    expect(() =>
      createTicketSchema.parse({ ...validCreate, businessId: "evil" })
    ).toThrow();
    expect(() =>
      createTicketSchema.parse({ ...validCreate, status: "RESOLVED" })
    ).toThrow();
  });

  it("accepts optional enum fields and nullable category/assignee", () => {
    const parsed = createTicketSchema.parse({
      ...validCreate,
      category: "BILLING",
      priority: "URGENT",
      assigneeId: "mem_1",
    });
    expect(parsed.category).toBe("BILLING");
    expect(parsed.priority).toBe("URGENT");

    const cleared = createTicketSchema.parse({
      ...validCreate,
      category: null,
      assigneeId: null,
    });
    expect(cleared.category).toBeNull();
    expect(cleared.assigneeId).toBeNull();
  });

  it("rejects invalid enum values", () => {
    expect(() =>
      createTicketSchema.parse({ ...validCreate, priority: "CRITICAL" })
    ).toThrow();
    expect(() =>
      createTicketSchema.parse({ ...validCreate, category: "NOPE" })
    ).toThrow();
  });
});

describe("updateTicketSchema", () => {
  it("allows partial edits and category clearing", () => {
    expect(updateTicketSchema.parse({ subject: "New" }).subject).toBe("New");
    expect(updateTicketSchema.parse({ category: null }).category).toBeNull();
    expect(updateTicketSchema.parse({})).toEqual({});
  });

  it("rejects status, priority and assignment fields", () => {
    expect(() => updateTicketSchema.parse({ status: "OPEN" })).toThrow();
    expect(() => updateTicketSchema.parse({ priority: "HIGH" })).toThrow();
    expect(() => updateTicketSchema.parse({ assigneeId: "x" })).toThrow();
  });
});

describe("listTicketsQuerySchema", () => {
  it("applies pagination defaults and coerces strings", () => {
    const parsed = listTicketsQuerySchema.parse({});
    expect(parsed.page).toBe(1);
    expect(parsed.pageSize).toBe(20);
    expect(parsed.sortBy).toBe("updatedAt");
    expect(parsed.sortDir).toBe("desc");

    const paged = listTicketsQuerySchema.parse({ page: "3", pageSize: "50" });
    expect(paged.page).toBe(3);
    expect(paged.pageSize).toBe(50);
  });

  it("rejects pageSize over 100 and invalid sort fields", () => {
    expect(() => listTicketsQuerySchema.parse({ pageSize: "101" })).toThrow();
    expect(() => listTicketsQuerySchema.parse({ sortBy: "passwordHash" })).toThrow();
    expect(() => listTicketsQuerySchema.parse({ status: "DONE" })).toThrow();
  });

  it("accepts filters including unassigned sentinel and date range", () => {
    const parsed = listTicketsQuerySchema.parse({
      q: "rx-",
      status: "OPEN",
      priority: "HIGH",
      category: "TECHNICAL",
      customerId: "cust_1",
      assigneeId: "unassigned",
      from: "2026-01-01",
      to: "2026-12-31",
      sortBy: "createdAt",
      sortDir: "asc",
    });
    expect(parsed.assigneeId).toBe("unassigned");
    expect(parsed.from).toBeInstanceOf(Date);
    expect(parsed.sortBy).toBe("createdAt");
  });
});

describe("listCustomerTicketsQuerySchema", () => {
  it("does not accept a customerId override", () => {
    expect(() =>
      listCustomerTicketsQuerySchema.parse({ customerId: "other" })
    ).toThrow();
    expect(listCustomerTicketsQuerySchema.parse({ status: "OPEN" }).status).toBe(
      "OPEN"
    );
  });
});

describe("ticketAssignmentSchema and createTicketNoteSchema", () => {
  it("requires assigneeId key but allows null for unassign", () => {
    expect(ticketAssignmentSchema.parse({ assigneeId: null }).assigneeId).toBeNull();
    expect(ticketAssignmentSchema.parse({ assigneeId: "mem_1" }).assigneeId).toBe(
      "mem_1"
    );
    expect(() => ticketAssignmentSchema.parse({})).toThrow();
  });

  it("requires a non-empty note body", () => {
    expect(createTicketNoteSchema.parse({ body: " hi " }).body).toBe("hi");
    expect(() => createTicketNoteSchema.parse({ body: "  " })).toThrow();
    expect(() => createTicketNoteSchema.parse({ body: "x", extra: 1 })).toThrow();
  });
});
