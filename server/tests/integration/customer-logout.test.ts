import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import request from "supertest";
import type { Express } from "express";
import type { Agent } from "supertest";
import { prisma } from "../../src/lib/prisma";
import { generateToken, hashToken } from "../../src/lib/tokens";
import { env } from "../../src/config/env";
import { createTestApp, uniqueClientIp } from "../helpers/app";
import {
  trackCreatedUser,
  trackCreatedBusiness,
  cleanupTrackedRecords,
  disconnectPrisma,
} from "../helpers/db";

const ALLOWED_ORIGIN = "http://localhost:5173";
const DAY_MS = 24 * 60 * 60 * 1000;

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

function send(agent: Agent, method: "get" | "post" | "patch", path: string, body?: unknown) {
  let req = agent[method](path).set("X-Forwarded-For", uniqueClientIp());
  if (method !== "get") req = req.set("Origin", ALLOWED_ORIGIN);
  return body === undefined ? req : req.send(body as object);
}

function logout(ticketId: string, rawToken?: string, ip: string = uniqueClientIp()) {
  let req = request(app)
    .post(`/api/v1/portal/tickets/${ticketId}/logout`)
    .set("Origin", ALLOWED_ORIGIN)
    .set("X-Forwarded-For", ip);
  if (rawToken !== undefined) {
    req = req.set("Cookie", `${env.customerSessionCookieName}=${rawToken}`);
  }
  return req;
}

function customerGet(ticketId: string, rawToken: string) {
  return request(app)
    .get(`/api/v1/portal/tickets/${ticketId}/session`)
    .set("X-Forwarded-For", uniqueClientIp())
    .set("Cookie", `${env.customerSessionCookieName}=${rawToken}`);
}

function expectClearCookie(res: request.Response, ticketId: string): void {
  const raw = res.headers["set-cookie"];
  const cookies = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const cookie = cookies.find((value) => value.startsWith(`${env.customerSessionCookieName}=`));
  expect(cookie).toBeTruthy();
  const value = cookie as string;
  expect(value).toContain(`Path=/api/v1/portal/tickets/${ticketId}`);
  expect(value).toContain("HttpOnly");
  expect(value).toContain("SameSite=Lax");
  expect(value).toMatch(/Expires=Thu, 01 Jan 1970/);
}

async function registerOwner() {
  const agent = request.agent(app);
  const body = {
    businessName: `Logout ${suffix()}`,
    ownerName: "Logout Owner",
    email: `owner-${suffix()}@resolvex.test`,
    password: "password123",
  };
  const res = await send(agent, "post", "/api/v1/auth/register", body);
  if (res.status === 201) {
    trackCreatedUser(res.body.user.id);
    trackCreatedBusiness(res.body.business.id);
  }
  return { res, agent };
}

async function createCustomer(ownerAgent: Agent) {
  const res = await send(ownerAgent, "post", "/api/v1/customers", { name: `Customer ${suffix()}` });
  expect(res.status).toBe(201);
  return res.body.customer.customerId as string;
}

async function createTicket(agent: Agent, customerId: string) {
  const res = await send(agent, "post", "/api/v1/tickets", {
    customerId,
    subject: `Ticket ${suffix()}`,
    description: "Logout test",
  });
  expect(res.status).toBe(201);
  return res.body.ticket.ticketId as string;
}

async function createAccessToken(args: {
  businessId: string;
  ticketId: string;
  customerId: string;
  status?: "ACTIVE" | "REVOKED" | "EXPIRED";
  expiresAt?: Date;
}) {
  // Staff ticket creation auto-issues a STAFF_CREATE link; remove it so the
  // fixture token is the ticket's only (and, when ACTIVE, sole) link.
  await prisma.customerAccessToken.deleteMany({ where: { ticketId: args.ticketId } });
  return prisma.customerAccessToken.create({
    data: {
      businessId: args.businessId,
      ticketId: args.ticketId,
      customerId: args.customerId,
      tokenHash: hashToken(generateToken()),
      status: args.status ?? "ACTIVE",
      expiresAt: args.expiresAt ?? new Date(Date.now() + 30 * DAY_MS),
      source: "STAFF_ISSUED",
    },
  });
}

async function createSession(args: {
  businessId: string;
  ticketId: string;
  customerId: string;
  accessTokenId: string;
  expiresAt?: Date;
  revokedAt?: Date | null;
}) {
  const rawToken = generateToken();
  await prisma.customerSession.create({
    data: {
      businessId: args.businessId,
      ticketId: args.ticketId,
      customerId: args.customerId,
      accessTokenId: args.accessTokenId,
      tokenHash: hashToken(rawToken),
      expiresAt: args.expiresAt ?? new Date(Date.now() + 7 * DAY_MS),
      revokedAt: args.revokedAt ?? null,
    },
  });
  return rawToken;
}

async function sessionByToken(rawToken: string) {
  return prisma.customerSession.findUniqueOrThrow({
    where: { tokenHash: hashToken(rawToken) },
  });
}

describe("customer logout", () => {
  it("revokes only the presented session, clears the ticket cookie, and rejects replay", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    const customerId = await createCustomer(owner.agent);
    const ticketId = await createTicket(owner.agent, customerId);
    const link = await createAccessToken({ businessId, ticketId, customerId });
    const tokenA = await createSession({ businessId, ticketId, customerId, accessTokenId: link.id });
    const tokenB = await createSession({ businessId, ticketId, customerId, accessTokenId: link.id });

    expect((await customerGet(ticketId, tokenA)).status).toBe(200);

    const res = await logout(ticketId, tokenA);
    expect(res.status).toBe(204);
    expectClearCookie(res, ticketId);

    expect((await sessionByToken(tokenA)).revokedAt).not.toBeNull();
    expect((await customerGet(ticketId, tokenA)).status).toBe(401);

    expect((await sessionByToken(tokenB)).revokedAt).toBeNull();
    expect((await customerGet(ticketId, tokenB)).status).toBe(200);
  });

  it("keeps other-ticket sessions active and does not revoke a session from another ticket", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    const customerId = await createCustomer(owner.agent);
    const ticketA = await createTicket(owner.agent, customerId);
    const ticketB = await createTicket(owner.agent, customerId);
    const linkA = await createAccessToken({ businessId, ticketId: ticketA, customerId });
    const linkB = await createAccessToken({ businessId, ticketId: ticketB, customerId });
    const tokenA = await createSession({ businessId, ticketId: ticketA, customerId, accessTokenId: linkA.id });
    const tokenB = await createSession({ businessId, ticketId: ticketB, customerId, accessTokenId: linkB.id });

    const mismatch = await logout(ticketA, tokenB);
    expect(mismatch.status).toBe(204);
    expectClearCookie(mismatch, ticketA);
    expect((await sessionByToken(tokenB)).revokedAt).toBeNull();
    expect((await customerGet(ticketB, tokenB)).status).toBe(200);

    const ok = await logout(ticketA, tokenA);
    expect(ok.status).toBe(204);
    expect((await sessionByToken(tokenA)).revokedAt).not.toBeNull();
    expect((await sessionByToken(tokenB)).revokedAt).toBeNull();
    expect((await customerGet(ticketB, tokenB)).status).toBe(200);
  });

  it("clears the cookie and returns 204 for missing, invalid, and repeated logouts", async () => {
    const owner = await registerOwner();
    const customerId = await createCustomer(owner.agent);
    const ticketId = await createTicket(owner.agent, customerId);

    const noCookie = await logout(ticketId);
    expect(noCookie.status).toBe(204);
    expectClearCookie(noCookie, ticketId);

    const invalid = await logout(ticketId, "not-a-valid-session-token");
    expect(invalid.status).toBe(204);
    expectClearCookie(invalid, ticketId);

    const repeated = await logout(ticketId);
    expect(repeated.status).toBe(204);
    expectClearCookie(repeated, ticketId);
  });

  it("revokes an expired session record and leaves an already-revoked session unchanged", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    const customerId = await createCustomer(owner.agent);
    const ticketId = await createTicket(owner.agent, customerId);
    const link = await createAccessToken({ businessId, ticketId, customerId });

    const expiredToken = await createSession({
      businessId,
      ticketId,
      customerId,
      accessTokenId: link.id,
      expiresAt: new Date(Date.now() - DAY_MS),
    });
    const alreadyRevokedAt = new Date(Date.now() - 2 * DAY_MS);
    const revokedToken = await createSession({
      businessId,
      ticketId,
      customerId,
      accessTokenId: link.id,
      revokedAt: alreadyRevokedAt,
    });

    const expiredRes = await logout(ticketId, expiredToken);
    expect(expiredRes.status).toBe(204);
    expect((await sessionByToken(expiredToken)).revokedAt).not.toBeNull();

    const revokedRes = await logout(ticketId, revokedToken);
    expect(revokedRes.status).toBe(204);
    expect((await sessionByToken(revokedToken)).revokedAt?.getTime()).toBe(
      alreadyRevokedAt.getTime()
    );
  });

  it.each([
    { name: "revoked", status: "REVOKED" as const, expiresAt: new Date(Date.now() + 30 * DAY_MS) },
    { name: "expired", status: "ACTIVE" as const, expiresAt: new Date(Date.now() - DAY_MS) },
  ])("still logs out when the parent access link is $name", async ({ status, expiresAt }) => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    const customerId = await createCustomer(owner.agent);
    const ticketId = await createTicket(owner.agent, customerId);
    const link = await createAccessToken({ businessId, ticketId, customerId, status, expiresAt });
    const token = await createSession({ businessId, ticketId, customerId, accessTokenId: link.id });

    const res = await logout(ticketId, token);
    expect(res.status).toBe(204);
    expectClearCookie(res, ticketId);
    expect((await sessionByToken(token)).revokedAt).not.toBeNull();
  });

  it("enforces the dedicated logout rate limit", async () => {
    const ip = uniqueClientIp();
    const ticketId = "rate-limit-ticket";
    for (let i = 0; i < 30; i += 1) {
      const res = await logout(ticketId, undefined, ip);
      expect(res.status).toBe(204);
    }
    const limited = await logout(ticketId, undefined, ip);
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe("RATE_LIMITED");
  });

  it("rejects cross-origin logout requests", async () => {
    const owner = await registerOwner();
    const customerId = await createCustomer(owner.agent);
    const ticketId = await createTicket(owner.agent, customerId);

    const res = await request(app)
      .post(`/api/v1/portal/tickets/${ticketId}/logout`)
      .set("Origin", "http://evil.example")
      .set("X-Forwarded-For", uniqueClientIp())
      .set("Cookie", `${env.customerSessionCookieName}=${generateToken()}`);

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("ORIGIN_REJECTED");
  });
});
