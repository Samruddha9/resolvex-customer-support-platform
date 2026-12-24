import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import request from "supertest";
import type { Express } from "express";
import { prisma } from "../../src/lib/prisma";
import { createTestApp, uniqueClientIp } from "../helpers/app";
import {
  trackCreatedUser,
  trackCreatedBusiness,
  cleanupTrackedRecords,
  disconnectPrisma,
} from "../helpers/db";

const ALLOWED_ORIGIN = "http://localhost:5173";
const EVIL_ORIGIN = "http://evil.example";
const LOGIN_PATH = "/api/v1/auth/login";
const RESET_PATH = "/api/v1/auth/reset-password";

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

function loginAttempt(ip: string, origin?: string) {
  let req = request(app)
    .post(LOGIN_PATH)
    .set("X-Forwarded-For", ip)
    .send({ email: `nobody-${suffix()}@resolvex.test`, password: "wrong-password" });
  if (origin) req = req.set("Origin", origin);
  return req;
}

function resetAttempt(ip: string) {
  return request(app)
    .post(RESET_PATH)
    .set("X-Forwarded-For", ip)
    .send({ token: "invalid-token", password: "newpassword123" });
}

describe("originCheck over HTTP", () => {
  it("allows safe GET requests past originCheck (still requires auth → 401)", async () => {
    const res = await request(app)
      .get("/api/v1/auth/me")
      .set("Origin", EVIL_ORIGIN);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHENTICATED");
  });

  it("rejects POST /login with a mismatched Origin (403 ORIGIN_REJECTED)", async () => {
    const res = await request(app)
      .post(LOGIN_PATH)
      .set("X-Forwarded-For", uniqueClientIp())
      .set("Origin", EVIL_ORIGIN)
      .send({ email: "a@b.co", password: "x" });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("ORIGIN_REJECTED");
  });

  it("passes POST /login with the configured Origin (401, not 403)", async () => {
    const res = await request(app)
      .post(LOGIN_PATH)
      .set("X-Forwarded-For", uniqueClientIp())
      .set("Origin", ALLOWED_ORIGIN)
      .send({ email: `nobody-${suffix()}@resolvex.test`, password: "wrong" });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("INVALID_CREDENTIALS");
  });

  it("allows POST /login without an Origin header (401)", async () => {
    const res = await request(app)
      .post(LOGIN_PATH)
      .set("X-Forwarded-For", uniqueClientIp())
      .send({ email: `nobody-${suffix()}@resolvex.test`, password: "wrong" });
    expect(res.status).toBe(401);
  });

  it("rejects PUT /me with a mismatched Origin (403)", async () => {
    const res = await request(app)
      .put("/api/v1/auth/me")
      .set("X-Forwarded-For", uniqueClientIp())
      .set("Origin", EVIL_ORIGIN)
      .send({});
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("ORIGIN_REJECTED");
  });
});

describe("rate limiting over HTTP", () => {
  it("authLimiter: 10 requests pass, the 11th returns 429 RATE_LIMITED", async () => {
    const ip = uniqueClientIp(); // one shared bucket for this test
    for (let i = 0; i < 10; i++) {
      const res = await loginAttempt(ip);
      expect(res.status).toBe(401);
    }
    const blocked = await loginAttempt(ip);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe("RATE_LIMITED");
  });

  it("resetLimiter: 5 requests pass, the 6th returns 429 RATE_LIMITED", async () => {
    const ip = uniqueClientIp();
    for (let i = 0; i < 5; i++) {
      const res = await resetAttempt(ip);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("RESET_TOKEN_INVALID");
    }
    const blocked = await resetAttempt(ip);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe("RATE_LIMITED");
  });

  it("rate limits are isolated per client IP", async () => {
    const exhaustedIp = uniqueClientIp();
    for (let i = 0; i < 11; i++) await loginAttempt(exhaustedIp);

    // A different IP still gets the normal endpoint response, not 429.
    const freshLogin = await loginAttempt(uniqueClientIp());
    expect(freshLogin.status).toBe(401);

    const exhaustedResetIp = uniqueClientIp();
    for (let i = 0; i < 6; i++) await resetAttempt(exhaustedResetIp);
    const freshReset = await resetAttempt(uniqueClientIp());
    expect(freshReset.status).toBe(400);
  });

  it("limited responses include standard rate-limit headers", async () => {
    const ip = uniqueClientIp();
    let last: request.Response | undefined;
    for (let i = 0; i < 11; i++) {
      last = await loginAttempt(ip);
    }
    expect(last!.status).toBe(429);
    const headerNames = Object.keys(last!.headers).filter((h) =>
      h.toLowerCase().startsWith("ratelimit")
    );
    expect(headerNames.length).toBeGreaterThan(0);
  });
});

describe("errors and CORS", () => {
  it("unknown route returns 404 NOT_FOUND envelope", async () => {
    const res = await request(app).get("/api/v1/definitely-not-a-route");
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });

  it("OPTIONS preflight returns CORS headers for the configured origin", async () => {
    const res = await request(app)
      .options(LOGIN_PATH)
      .set("Origin", ALLOWED_ORIGIN)
      .set("Access-Control-Request-Method", "POST");
    expect(res.status).toBeGreaterThanOrEqual(200);
    expect(res.status).toBeLessThan(300);
    expect(res.headers["access-control-allow-origin"]).toBe(ALLOWED_ORIGIN);
    expect(res.headers["access-control-allow-credentials"]).toBe("true");
  });

  it("authenticated responses include CORS origin and credentials headers", async () => {
    const agent = request.agent(app);
    const ip = uniqueClientIp();
    const body = {
      businessName: `E2E ${suffix()}`,
      ownerName: "CORS User",
      email: `cors-${suffix()}@resolvex.test`,
      password: "password123",
    };
    const reg = await agent
      .post("/api/v1/auth/register")
      .set("X-Forwarded-For", ip)
      .set("Origin", ALLOWED_ORIGIN)
      .send(body);
    expect(reg.status).toBe(201);
    trackCreatedUser(reg.body.user.id);
    trackCreatedBusiness(reg.body.business.id);

    const me = await agent.get("/api/v1/auth/me").set("Origin", ALLOWED_ORIGIN);
    expect(me.status).toBe(200);
    expect(me.headers["access-control-allow-origin"]).toBe(ALLOWED_ORIGIN);
    expect(me.headers["access-control-allow-credentials"]).toBe("true");

    // Sanity: prisma client is connected to the guarded test DB.
    const user = await prisma.user.findUnique({ where: { id: reg.body.user.id } });
    expect(user).not.toBeNull();
  });
});
