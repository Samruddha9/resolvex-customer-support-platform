import { describe, it, expect } from "vitest";
import { isCustomerSessionUsable } from "../../src/modules/customer-auth/customer-auth.service";
import { customerSessionCookiePath } from "../../src/lib/customer-session-cookie";

const now = new Date("2026-01-10T00:00:00.000Z");
const future = new Date("2026-01-11T00:00:00.000Z");
const past = new Date("2026-01-09T00:00:00.000Z");

const validSession = { expiresAt: future, revokedAt: null };
const validToken = { status: "ACTIVE" as const, expiresAt: future };

describe("isCustomerSessionUsable", () => {
  it("accepts a valid unexpired session with an ACTIVE unexpired parent", () => {
    expect(isCustomerSessionUsable(validSession, validToken, now)).toBe(true);
  });

  it("rejects missing session or missing parent token", () => {
    expect(isCustomerSessionUsable(null, validToken, now)).toBe(false);
    expect(isCustomerSessionUsable(validSession, null, now)).toBe(false);
  });

  it("rejects expired or revoked sessions", () => {
    expect(isCustomerSessionUsable({ ...validSession, expiresAt: past }, validToken, now)).toBe(false);
    expect(isCustomerSessionUsable({ ...validSession, revokedAt: past }, validToken, now)).toBe(false);
  });

  it("rejects revoked, expired, or non-ACTIVE parent tokens", () => {
    expect(isCustomerSessionUsable(validSession, { ...validToken, status: "REVOKED" }, now)).toBe(false);
    expect(isCustomerSessionUsable(validSession, { ...validToken, status: "EXPIRED" }, now)).toBe(false);
    expect(isCustomerSessionUsable(validSession, { ...validToken, expiresAt: past }, now)).toBe(false);
  });
});

describe("customerSessionCookiePath", () => {
  it("scopes the cookie to the ticket portal path", () => {
    expect(customerSessionCookiePath("ticket_123")).toBe("/api/v1/portal/tickets/ticket_123");
    expect(customerSessionCookiePath("a/b")).toBe("/api/v1/portal/tickets/a%2Fb");
  });
});
