import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import request from "supertest";
import type { Express } from "express";
import type { Agent } from "supertest";
import { prisma } from "../../src/lib/prisma";
import { hashToken } from "../../src/lib/tokens";
import { hashPassword } from "../../src/lib/passwords";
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

function post(agent: Agent, path: string, body: unknown, ip: string) {
  return agent
    .post(path)
    .set("X-Forwarded-For", ip)
    .set("Origin", ALLOWED_ORIGIN)
    .send(body as object);
}

function getSessionCookie(res: request.Response): string | undefined {
  const cookies = res.headers["set-cookie"];
  if (!cookies) return undefined;
  const list = Array.isArray(cookies) ? cookies : [cookies];
  const found = list.find((c) => c.startsWith(`${COOKIE_NAME}=`));
  if (!found) return undefined;
  return found.split(";")[0].split("=").slice(1).join("=");
}

async function registerUser(overrides: Record<string, unknown> = {}) {
  const ip = uniqueClientIp();
  const agent = request.agent(app);
  const body = registerBody(overrides);
  const res = await post(agent, "/api/v1/auth/register", body, ip);
  return { res, agent, body, ip };
}

describe("POST /auth/register", () => {
  it("creates business, user, OWNER membership and session; returns 201 + cookie", async () => {
    const { res, body } = await registerUser({ businessName: "Acme Test Co" });

    expect(res.status).toBe(201);
    expect(res.body.user.email).toBe(body.email.toLowerCase());
    expect(res.body.business.name).toBe("Acme Test Co");
    expect(res.body.business.slug).toBe("acme-test-co");
    expect(res.body.membership.role).toBe("OWNER");
    expect(res.body.user.passwordHash).toBeUndefined();

    trackCreatedUser(res.body.user.id);
    trackCreatedBusiness(res.body.business.id);

    // Cookie flags: HttpOnly, SameSite=Lax, Path=/, no Secure in test env.
    const setCookie = res.headers["set-cookie"] as unknown as string[];
    const sessionCookie = setCookie.find((c) => c.startsWith(`${COOKIE_NAME}=`));
    expect(sessionCookie).toBeDefined();
    expect(sessionCookie).toContain("HttpOnly");
    expect(sessionCookie).toContain("SameSite=Lax");
    expect(sessionCookie).toContain("Path=/");
    expect(sessionCookie).not.toContain("Secure");

    // DB state: OWNER membership, session stores only SHA-256 hash.
    const membership = await prisma.membership.findFirst({
      where: { userId: res.body.user.id },
    });
    expect(membership?.role).toBe("OWNER");
    expect(membership?.status).toBe("ACTIVE");

    const rawToken = getSessionCookie(res)!;
    const session = await prisma.session.findFirst({ where: { userId: res.body.user.id } });
    expect(session).not.toBeNull();
    expect(session!.tokenHash).toBe(hashToken(rawToken));
    expect(session!.tokenHash).not.toBe(rawToken);
    expect(session!.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it("auto-logs-in: GET /me with the new cookie returns 200", async () => {
    const { res, agent } = await registerUser();
    trackCreatedUser(res.body.user.id);
    trackCreatedBusiness(res.body.business.id);

    const me = await agent.get("/api/v1/auth/me");
    expect(me.status).toBe(200);
    expect(me.body.user.id).toBe(res.body.user.id);
    expect(me.body.business.id).toBe(res.body.business.id);
    expect(me.body.membership.role).toBe("OWNER");
  });

  it("rejects duplicate email with 409 EMAIL_TAKEN", async () => {
    const email = `dup-${suffix()}@resolvex.test`;
    const first = await registerUser({ email });
    trackCreatedUser(first.res.body.user.id);
    trackCreatedBusiness(first.res.body.business.id);
    expect(first.res.status).toBe(201);

    const second = await registerUser({ email });
    expect(second.res.status).toBe(409);
    expect(second.res.body.error.code).toBe("EMAIL_TAKEN");
  });

  it("rejects missing required fields with 400 VALIDATION_ERROR", async () => {
    const ip = uniqueClientIp();
    const res = await post(request.agent(app), "/api/v1/auth/register", {
      businessName: "No Fields Inc",
    }, ip);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("rejects invalid email and weak passwords", async () => {
    const ip = uniqueClientIp();
    const agent = request.agent(app);

    const badEmail = await post(agent, "/api/v1/auth/register", registerBody({ email: "not-an-email" }), uniqueClientIp());
    expect(badEmail.status).toBe(400);

    const shortPw = await post(agent, "/api/v1/auth/register", registerBody({ password: "short" }), uniqueClientIp());
    expect(shortPw.status).toBe(400);

    const blankPw = await post(agent, "/api/v1/auth/register", registerBody({ password: "        " }), uniqueClientIp());
    expect(blankPw.status).toBe(400);
    void ip;
  });

  it("generates collision-suffixed slugs for duplicate business names", async () => {
    const name = `Collision ${suffix()}`;
    const first = await registerUser({ businessName: name });
    trackCreatedUser(first.res.body.user.id);
    trackCreatedBusiness(first.res.body.business.id);
    expect(first.res.body.business.slug).toBe(name.toLowerCase().replace(/ /g, "-"));

    const second = await registerUser({ businessName: name });
    trackCreatedUser(second.res.body.user.id);
    trackCreatedBusiness(second.res.body.business.id);
    expect(second.res.status).toBe(201);
    expect(second.res.body.business.slug).toBe(
      `${name.toLowerCase().replace(/ /g, "-")}-2`
    );
  });
});

describe("POST /auth/login", () => {
  it("logs in with valid credentials and sets a session cookie", async () => {
    const { res: reg, body } = await registerUser();
    trackCreatedUser(reg.body.user.id);
    trackCreatedBusiness(reg.body.business.id);

    const ip = uniqueClientIp();
    const agent = request.agent(app);
    const res = await post(agent, "/api/v1/auth/login", {
      email: body.email,
      password: "password123",
    }, ip);

    expect(res.status).toBe(200);
    expect(res.body.user.id).toBe(reg.body.user.id);
    expect(res.body.business.id).toBe(reg.body.business.id);
    expect(getSessionCookie(res)).toBeDefined();
  });

  it("accepts mixed-case email (normalized to lowercase)", async () => {
    const { res: reg, body } = await registerUser();
    trackCreatedUser(reg.body.user.id);
    trackCreatedBusiness(reg.body.business.id);

    const res = await post(request.agent(app), "/api/v1/auth/login", {
      email: body.email.toUpperCase(),
      password: "password123",
    }, uniqueClientIp());
    expect(res.status).toBe(200);
  });

  it("returns identical 401 for wrong password and unknown email", async () => {
    const { res: reg, body } = await registerUser();
    trackCreatedUser(reg.body.user.id);
    trackCreatedBusiness(reg.body.business.id);

    const wrongPw = await post(request.agent(app), "/api/v1/auth/login", {
      email: body.email,
      password: "wrong-password",
    }, uniqueClientIp());
    const unknown = await post(request.agent(app), "/api/v1/auth/login", {
      email: `ghost-${suffix()}@resolvex.test`,
      password: "password123",
    }, uniqueClientIp());

    for (const res of [wrongPw, unknown]) {
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe("INVALID_CREDENTIALS");
      expect(res.body.error.message).toBe("Invalid email or password.");
    }
  });

  it("rejects deactivated users with 403 ACCOUNT_DEACTIVATED", async () => {
    const { res: reg, body } = await registerUser();
    trackCreatedUser(reg.body.user.id);
    trackCreatedBusiness(reg.body.business.id);
    await prisma.user.update({
      where: { id: reg.body.user.id },
      data: { status: "DEACTIVATED" },
    });

    const res = await post(request.agent(app), "/api/v1/auth/login", {
      email: body.email,
      password: "password123",
    }, uniqueClientIp());
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("ACCOUNT_DEACTIVATED");
  });

  it("rejects users with no active membership (403 NO_MEMBERSHIP)", async () => {
    const email = `nomem-${suffix()}@resolvex.test`;
    const passwordHash = await hashPassword("password123");
    const user = await prisma.user.create({
      data: { email, name: "No Membership", passwordHash },
    });
    trackCreatedUser(user.id);

    const res = await post(request.agent(app), "/api/v1/auth/login", {
      email,
      password: "password123",
    }, uniqueClientIp());
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("NO_MEMBERSHIP");
  });
});

describe("GET /auth/me", () => {
  it("returns user, business and membership for a valid session", async () => {
    const { res: reg, agent } = await registerUser();
    trackCreatedUser(reg.body.user.id);
    trackCreatedBusiness(reg.body.business.id);

    const me = await agent.get("/api/v1/auth/me");
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(reg.body.user.email);
    expect(me.body.business.slug).toBe(reg.body.business.slug);
    expect(me.body.membership.role).toBe("OWNER");
    expect(me.body.user.passwordHash).toBeUndefined();
  });

  it("returns 401 UNAUTHENTICATED without a cookie", async () => {
    const res = await request(app).get("/api/v1/auth/me");
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHENTICATED");
  });

  it("returns 401 SESSION_INVALID for a garbage cookie", async () => {
    const res = await request(app)
      .get("/api/v1/auth/me")
      .set("Cookie", `${COOKIE_NAME}=garbage-token-value`);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("SESSION_INVALID");
  });

  it("returns 401 for an expired session", async () => {
    const { res: reg, agent } = await registerUser();
    trackCreatedUser(reg.body.user.id);
    trackCreatedBusiness(reg.body.business.id);
    await prisma.session.updateMany({
      where: { userId: reg.body.user.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const me = await agent.get("/api/v1/auth/me");
    expect(me.status).toBe(401);
    expect(me.body.error.code).toBe("SESSION_INVALID");
  });

  it("returns 401 after logout revokes the session", async () => {
    const { res: reg, agent, ip } = await registerUser();
    trackCreatedUser(reg.body.user.id);
    trackCreatedBusiness(reg.body.business.id);

    await agent.post("/api/v1/auth/logout").set("X-Forwarded-For", ip);
    const me = await agent.get("/api/v1/auth/me");
    expect(me.status).toBe(401);
  });

  it("returns 401 when the session user is deactivated", async () => {
    const { res: reg, agent } = await registerUser();
    trackCreatedUser(reg.body.user.id);
    trackCreatedBusiness(reg.body.business.id);
    await prisma.user.update({
      where: { id: reg.body.user.id },
      data: { status: "DEACTIVATED" },
    });

    const me = await agent.get("/api/v1/auth/me");
    expect(me.status).toBe(401);
  });
});

describe("POST /auth/logout", () => {
  it("revokes the session, clears the cookie and blocks /me", async () => {
    const { res: reg, agent, ip } = await registerUser();
    trackCreatedUser(reg.body.user.id);
    trackCreatedBusiness(reg.body.business.id);

    const res = await agent.post("/api/v1/auth/logout").set("X-Forwarded-For", ip);
    expect(res.status).toBe(204);

    // Cookie cleared in response.
    const setCookie = res.headers["set-cookie"] as unknown as string[];
    const cleared = setCookie.find((c) => c.startsWith(`${COOKIE_NAME}=`));
    expect(cleared).toBeDefined();
    expect(cleared).toMatch(/Expires=Thu, 01 Jan 1970|Max-Age=0/i);

    // Session revoked in DB.
    const session = await prisma.session.findFirst({ where: { userId: reg.body.user.id } });
    expect(session!.revokedAt).not.toBeNull();

    // Subsequent /me fails.
    const me = await agent.get("/api/v1/auth/me");
    expect(me.status).toBe(401);
  });

  it("is idempotent: logout without a cookie still returns 204", async () => {
    const res = await request(app).post("/api/v1/auth/logout");
    expect(res.status).toBe(204);
  });
});
