import { describe, it, expect } from "vitest";
import {
  createCustomerSchema,
  updateCustomerSchema,
  listCustomersQuerySchema,
  customerParamsSchema,
} from "../../src/modules/customers/customers.schemas";

describe("createCustomerSchema", () => {
  it("requires a non-empty name and accepts name-only customers", () => {
    const result = createCustomerSchema.safeParse({ name: "Sarah Johnson" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual({ name: "Sarah Johnson" });
    }
  });

  it("rejects missing or blank names", () => {
    expect(createCustomerSchema.safeParse({}).success).toBe(false);
    expect(createCustomerSchema.safeParse({ name: "   " }).success).toBe(false);
    expect(createCustomerSchema.safeParse({ name: "x".repeat(121) }).success).toBe(false);
  });

  it("trims name and validates optional fields", () => {
    const result = createCustomerSchema.safeParse({
      name: "  Jane Doe  ",
      email: "Jane@Example.com",
      phone: "+1 555",
      company: "Acme",
      notes: "internal note",
    });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.name).toBe("Jane Doe");
  });

  it("trims surrounding whitespace before email validation", () => {
    const result = createCustomerSchema.safeParse({ name: "A", email: "  jane@example.com  " });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.email).toBe("jane@example.com");
  });

  it("normalizes empty email strings to null", () => {
    const result = createCustomerSchema.safeParse({ name: "A", email: "   " });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.email).toBeNull();
  });

  it("rejects invalid email and over-length fields", () => {
    expect(createCustomerSchema.safeParse({ name: "A", email: "not-an-email" }).success).toBe(false);
    expect(createCustomerSchema.safeParse({ name: "A", email: "a@b.com", phone: "x".repeat(41) }).success).toBe(false);
    expect(createCustomerSchema.safeParse({ name: "A", company: "x".repeat(161) }).success).toBe(false);
    expect(createCustomerSchema.safeParse({ name: "A", notes: "x".repeat(2001) }).success).toBe(false);
  });

  it("allows explicit null to clear optional fields", () => {
    const result = createCustomerSchema.safeParse({ name: "A", email: null, phone: null });
    expect(result.success).toBe(true);
  });

  it("rejects unknown keys such as status", () => {
    expect(createCustomerSchema.safeParse({ name: "A", status: "ARCHIVED" }).success).toBe(false);
    expect(createCustomerSchema.safeParse({ name: "A", archivedAt: new Date().toISOString() }).success).toBe(false);
  });
});

describe("updateCustomerSchema", () => {
  it("allows an empty patch body", () => {
    expect(updateCustomerSchema.safeParse({}).success).toBe(true);
  });

  it("allows null for optional fields but not for name", () => {
    expect(updateCustomerSchema.safeParse({ email: null, notes: null }).success).toBe(true);
    expect(updateCustomerSchema.safeParse({ name: null }).success).toBe(false);
    expect(updateCustomerSchema.safeParse({ name: "" }).success).toBe(false);
  });

  it("rejects lifecycle fields", () => {
    expect(updateCustomerSchema.safeParse({ status: "ARCHIVED" }).success).toBe(false);
  });
});

describe("listCustomersQuerySchema", () => {
  it("applies defaults for page and pageSize", () => {
    const result = listCustomersQuerySchema.safeParse({});
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.page).toBe(1);
      expect(result.data.pageSize).toBe(20);
      expect(result.data.archived).toBeUndefined();
    }
  });

  it("coerces numeric strings and enforces pageSize maximum", () => {
    const ok = listCustomersQuerySchema.safeParse({ page: "2", pageSize: "50" });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data.page).toBe(2);
      expect(ok.data.pageSize).toBe(50);
    }
    expect(listCustomersQuerySchema.safeParse({ pageSize: "101" }).success).toBe(false);
    expect(listCustomersQuerySchema.safeParse({ page: "0" }).success).toBe(false);
    expect(listCustomersQuerySchema.safeParse({ page: "abc" }).success).toBe(false);
  });

  it("only accepts archived=true|false", () => {
    expect(listCustomersQuerySchema.safeParse({ archived: "true" }).success).toBe(true);
    expect(listCustomersQuerySchema.safeParse({ archived: "false" }).success).toBe(true);
    expect(listCustomersQuerySchema.safeParse({ archived: "yes" }).success).toBe(false);
    expect(listCustomersQuerySchema.safeParse({ archived: "1" }).success).toBe(false);
  });
});

describe("customerParamsSchema", () => {
  it("requires a non-empty customerId", () => {
    expect(customerParamsSchema.safeParse({ customerId: "abc" }).success).toBe(true);
    expect(customerParamsSchema.safeParse({ customerId: "" }).success).toBe(false);
  });
});
