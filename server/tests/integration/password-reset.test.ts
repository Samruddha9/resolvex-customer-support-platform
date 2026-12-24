import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import request from "supertest";
import type { Express } from "express";
import type { Agent } from "supertest";
import { prisma } from "../../src/lib/prisma";
import { hashToken } from "../../src/lib/tokens";
import { createTestApp, uniqueClientIp } from "../helpers/app";
import {
  trackCreatedUser,
  trackCreatedBusiness,
  cleanupTrackedRecords,
  disconnectPrisma,
} from "../helpers/db";

const COOKIE_NAME = "resolvex_session";
const ALLOWED_ORIGIN = "http://localhost:5173";

let app: Express;

beforeAll(() => {
  app = createTestApp();
});

afterEach(async () => {
  await cleanupTrackedRecords();
});

afterAll(async () => {
  await disconnectPrisma();
});

const suffix = () => Math.random().toString(36).slice(2, 10);

function registerBody(overrides: Record<string, unknown> = {}) {
  return {
    businessName: `E2E ${suffix()}`,
    ownerName: "Test Owner",
    email: `user-${suffix()}@resolvex.test`,
    password: "password123",
    ...overrides,
  };
}

function post(agent: Agent, path: string, body: unknown) {
  return agent
    .post(path)
    .set("X-Forwarded-For", uniqueClientIp())
    .set("Origin", ALLOWED_ORIGIN)
    .send(body as object);
}

/** Registers a user via the API and tracks created records for cleanup. */
async function registerUser(overrides: Record<string, unknown> = {}) {
  const agent = request.agent(app);
  const body = registerBody(overrides);
  const res = await post(agent, "/api/v1/auth/register", body);
  if (res.status === 201) {
    trackCreatedUser(res.body.user.id);
    trackCreatedBusiness(res.body.business.id);
  }
  return { res, agent, body };
}

/** Requests a password reset and returns { response, rawToken } (dev/test only). */
async function requestReset(email: string) {
  const res = await post(request.agent(app), "/api/v1/auth/forgot-password", { email });
  const resetUrl = res.body.resetUrl as string | undefined;
  const rawToken = resetUrl ? new URL(resetUrl).searchParams.get("token") : null;
  return { res, rawToken };
}

describe("POST /auth/forgot-password", () => {
  it("returns 200 with a development reset URL for a known email", async () => {
    const { body } = await registerUser();
    const { res, rawToken } = await requestReset(body.email);

    expect(res.status).toBe(200);
    expect(res.body.message).toBe("If the email exists, a reset link has been created.");
    expect(res.body.resetUrl).toContain("/reset-password?token=");
    expect(rawToken).toBeTruthy();
  });

  it("returns identical 200/message for an unknown email with no reset URL", async () => {
    const known = await registerUser();
    const knownRes = await requestReset(known.body.email);

    const unknownEmail = `ghost-${suffix()}@resolvex.test`;
    const { res: unknownRes, rawToken } = await requestReset(unknownEmail);

    expect(unknownRes.status).toBe(200);
    expect(unknownRes.body.message).toBe(knownRes.res.body.message);
    expect(unknownRes.body.resetUrl).toBeUndefined();
    expect(rawToken).toBeNull();

    // No token rows created for the unknown email.
    const stray = await prisma.passwordResetToken.count();
    expect(stray).toBe(1); // only the known user's token exists
  });

  it("stores only the SHA-256 hash with ~30 minute expiry", async () => {
    const { body } = await registerUser();
    const user = await prisma.user.findUniqueOrThrow({ where: { email: body.email } });
    const { rawToken } = await requestReset(body.email);

    const record = await prisma.passwordResetToken.findFirstOrThrow({
      where: { userId: user.id },
    });
    expect(record.tokenHash).toBe(hashToken(rawToken!));
    expect(record.tokenHash).not.toBe(rawToken);
    expect(record.usedAt).toBeNull();

    const ttlMs = record.expiresAt.getTime() - Date.now();
    expect(ttlMs).toBeGreaterThan(29 * 60 * 1000);
    expect(ttlMs).toBeLessThanOrEqual(31 * 60 * 1000);
  });

  it("invalidates previous unused tokens when a new reset is requested", async () => {
    const { body } = await registerUser();
    const user = await prisma.user.findUniqueOrThrow({ where: { email: body.email } });

    const first = await requestReset(body.email);
    const second = await requestReset(body.email);

    const tokens = await prisma.passwordResetToken.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "asc" },
    });
    expect(tokens).toHaveLength(2);
    expect(tokens[0].usedAt).not.toBeNull(); // first invalidated
    expect(tokens[1].usedAt).toBeNull(); // second still valid

    // HTTP proof: resetting with the FIRST token must fail.
    const res = await post(request.agent(app), "/api/v1/auth/reset-password", {
      token: first.rawToken,
      password: "anotherpassword1",
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("RESET_TOKEN_INVALID");
    void second;
  });

  it("rejects an invalid email format with 400 VALIDATION_ERROR", async () => {
    const res = await post(request.agent(app), "/api/v1/auth/forgot-password", {
      email: "not-an-email",
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("silently succeeds for a deactivated user without creating a token", async () => {
    const { res: reg, body } = await registerUser();
    await prisma.user.update({
      where: { id: reg.body.user.id },
      data: { status: "DEACTIVATED" },
    });

    const { res, rawToken } = await requestReset(body.email);
    expect(res.status).toBe(200);
    expect(res.body.message).toBe("If the email exists, a reset link has been created.");
    expect(res.body.resetUrl).toBeUndefined();
    expect(rawToken).toBeNull();

    const count = await prisma.passwordResetToken.count({
      where: { userId: reg.body.user.id },
    });
    expect(count).toBe(0);
  });

  it("rejects a missing email with 400", async () => {
    const res = await post(request.agent(app), "/api/v1/auth/forgot-password", {});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
  });
});

describe("POST /auth/reset-password", () => {
  it("resets the password successfully (204)", async () => {
    const { body } = await registerUser();
    const { rawToken } = await requestReset(body.email);

    const res = await post(request.agent(app), "/api/v1/auth/reset-password", {
      token: rawToken,
      password: "newpassword123",
    });
    expect(res.status).toBe(204);
  });

  it("new password logs in; old password is rejected", async () => {
    const { body } = await registerUser();
    const { rawToken } = await requestReset(body.email);
    await post(request.agent(app), "/api/v1/auth/reset-password", {
      token: rawToken,
      password: "newpassword123",
    });

    const newLogin = await post(request.agent(app), "/api/v1/auth/login", {
      email: body.email,
      password: "newpassword123",
    });
    expect(newLogin.status).toBe(200);

    const oldLogin = await post(request.agent(app), "/api/v1/auth/login", {
      email: body.email,
      password: "password123",
    });
    expect(oldLogin.status).toBe(401);
    expect(oldLogin.body.error.code).toBe("INVALID_CREDENTIALS");
  });

  it("stores the new password as an Argon2id hash, never plaintext", async () => {
    const { body } = await registerUser();
    const userBefore = await prisma.user.findUniqueOrThrow({ where: { email: body.email } });
    const { rawToken } = await requestReset(body.email);

    await post(request.agent(app), "/api/v1/auth/reset-password", {
      token: rawToken,
      password: "newpassword123",
    });

    const userAfter = await prisma.user.findUniqueOrThrow({ where: { id: userBefore.id } });
    expect(userAfter.passwordHash).toMatch(/^\$argon2id\$/);
    expect(userAfter.passwordHash).not.toBe("newpassword123");
    expect(userAfter.passwordHash).not.toBe(userBefore.passwordHash);
  });

  it("rejects an unknown token with 400 RESET_TOKEN_INVALID", async () => {
    const res = await post(request.agent(app), "/api/v1/auth/reset-password", {
      token: "definitely-not-a-real-token",
      password: "newpassword123",
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("RESET_TOKEN_INVALID");
  });

  it("rejects an expired token", async () => {
    const { body } = await registerUser();
    const user = await prisma.user.findUniqueOrThrow({ where: { email: body.email } });
    const { rawToken } = await requestReset(body.email);

    await prisma.passwordResetToken.updateMany({
      where: { userId: user.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const res = await post(request.agent(app), "/api/v1/auth/reset-password", {
      token: rawToken,
      password: "newpassword123",
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("RESET_TOKEN_INVALID");
  });

  it("rejects reuse of a consumed token", async () => {
    const { body } = await registerUser();
    const { rawToken } = await requestReset(body.email);

    const first = await post(request.agent(app), "/api/v1/auth/reset-password", {
      token: rawToken,
      password: "newpassword123",
    });
    expect(first.status).toBe(204);

    const second = await post(request.agent(app), "/api/v1/auth/reset-password", {
      token: rawToken,
      password: "anotherpassword1",
    });
    expect(second.status).toBe(400);
    expect(second.body.error.code).toBe("RESET_TOKEN_INVALID");
  });

  it("rejects an invalid new password with 400", async () => {
    const { body } = await registerUser();
    const { rawToken } = await requestReset(body.email);

    const res = await post(request.agent(app), "/api/v1/auth/reset-password", {
      token: rawToken,
      password: "short",
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("revokes all existing sessions; old-cookie /me returns 401", async () => {
    const { res: reg, agent, body } = await registerUser();
    const userId = reg.body.user.id;

    // Confirm the pre-reset session works.
    const meBefore = await agent.get("/api/v1/auth/me");
    expect(meBefore.status).toBe(200);

    const { rawToken } = await requestReset(body.email);
    const reset = await post(request.agent(app), "/api/v1/auth/reset-password", {
      token: rawToken,
      password: "newpassword123",
    });
    expect(reset.status).toBe(204);

    // DB: every session for the user is revoked.
    const sessions = await prisma.session.findMany({ where: { userId } });
    expect(sessions.length).toBeGreaterThan(0);
    expect(sessions.every((s) => s.revokedAt !== null)).toBe(true);

    // HTTP: the old session cookie no longer authenticates.
    const meAfter = await agent.get("/api/v1/auth/me");
    expect(meAfter.status).toBe(401);
  });
});
