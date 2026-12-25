import { describe, it, expect } from "vitest";
import { parseBody } from "../../src/lib/validate";
import {
  registerSchema,
  loginSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
} from "../../src/modules/authentication/auth.schemas";
import {
  acceptInvitationSchema,
  createInvitationSchema,
  invitationParamsSchema,
  membershipParamsSchema,
} from "../../src/modules/team/team.schemas";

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

describe("team request schemas", () => {
  it("validates invitation creation payloads", () => {
    expect(parseBody(createInvitationSchema, { email: "agent@example.com" }).email).toBe("agent@example.com");
    expect(() => parseBody(createInvitationSchema, { email: "not-an-email" })).toThrow();
  });

  it("validates existing and signup acceptance payloads", () => {
    expect(
      parseBody(acceptInvitationSchema, {
        mode: "existing",
        token: "token",
        password: "password123",
      }).mode
    ).toBe("existing");

    const signup = parseBody(acceptInvitationSchema, {
      mode: "signup",
      token: "token",
      name: "New Agent",
      password: "password123",
    });
    expect(signup.mode).toBe("signup");

    expect(() =>
      parseBody(acceptInvitationSchema, {
        mode: "signup",
        token: "token",
        name: "New Agent",
        password: "short",
      })
    ).toThrow();
    expect(() =>
      parseBody(acceptInvitationSchema, { mode: "unknown", token: "t" })
    ).toThrow();
  });

  it("validates route params", () => {
    expect(parseBody(invitationParamsSchema, { invitationId: "inv_1" }).invitationId).toBe("inv_1");
    expect(parseBody(membershipParamsSchema, { membershipId: "mem_1" }).membershipId).toBe("mem_1");
    expect(() => parseBody(invitationParamsSchema, { invitationId: "" })).toThrow();
    expect(() => parseBody(membershipParamsSchema, { membershipId: "" })).toThrow();
  });
});
