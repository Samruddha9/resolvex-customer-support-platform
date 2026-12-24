import { describe, it, expect } from "vitest";
import { parseBody } from "../../src/lib/validate";
import {
  registerSchema,
  loginSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
} from "../../src/modules/authentication/auth.schemas";

const validRegister = {
  businessName: "Northstar Electronics",
  ownerName: "Priya Sharma",
  email: "priya@example.com",
  password: "password123",
};

describe("auth request schemas", () => {
  it("accepts a valid registration payload", () => {
    const parsed = parseBody(registerSchema, validRegister);
    expect(parsed.email).toBe("priya@example.com");
  });

  it("rejects invalid registration payloads", () => {
    expect(() => parseBody(registerSchema, { ...validRegister, email: "nope" }))
      .toThrowError(expect.objectContaining({ statusCode: 400, code: "VALIDATION_ERROR" }));
    expect(() => parseBody(registerSchema, { ...validRegister, password: "short" }))
      .toThrow();
    expect(() => parseBody(registerSchema, { ...validRegister, businessName: "" }))
      .toThrow();
  });

  it("validates login, forgot and reset payloads", () => {
    expect(parseBody(loginSchema, { email: "a@b.co", password: "x" }).email).toBe("a@b.co");
    expect(() => parseBody(loginSchema, { email: "bad", password: "x" })).toThrow();
    expect(parseBody(forgotPasswordSchema, { email: "a@b.co" }).email).toBe("a@b.co");
    expect(parseBody(resetPasswordSchema, { token: "t", password: "password123" }).token).toBe("t");
    expect(() => parseBody(resetPasswordSchema, { token: "t", password: "1234567" })).toThrow();
  });
});
