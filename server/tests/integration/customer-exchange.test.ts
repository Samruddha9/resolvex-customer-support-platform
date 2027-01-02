import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import request from "supertest";
import type { Express } from "express";
import type { Agent } from "supertest";
import { prisma } from "../../src/lib/prisma";
import { generateToken, hashToken } from "../../src/lib/tokens";
import { env } from "../../src/config/env";
import { createTestApp, uniqueClientIp } from "../helpers/app";
import { markCustomerVerified } from "../helpers/verified-portal";
import {
  trackCreatedUser,
  trackCreatedBusiness,
  cleanupTrackedRecords,
  disconnectPrisma,
} from "../helpers/db";

const ALLOWED_ORIGIN = "http://localhost:5173";
const EXCHANGE_PATH = "/api/v1/portal/session/exchange";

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

function exchange(token: unknown, ip: string = uniqueClientIp()) {
  return request(app)
    .post(EXCHANGE_PATH)
    .set("Origin", ALLOWED_ORIGIN)
    .set("X-Forwarded-For", ip)
    .send(token === undefined ? {} : { token });
}

function sessionPath(ticketId: string): string {
  return `/api/v1/portal/tickets/${ticketId}/session`;
}

function customerGet(ticketId: string, rawToken: string) {
  return request(app)
    .get(sessionPath(ticketId))
    .set("X-Forwarded-For", uniqueClientIp())
    .set("Cookie", `${env.customerSessionCookieName}=${rawToken}`);
}

function sessionCookieToken(res: request.Response): string {
  const raw = res.headers["set-cookie"];
  const cookies = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const cookie = cookies.find((value) => value.startsWith(`${env.customerSessionCookieName}=`));
  const match = cookie?.match(new RegExp(`${env.customerSessionCookieName}=([^;]+)`));
  expect(match?.[1]).toBeTruthy();
  return match?.[1] as string;
}

async function registerOwner(overrides: Record<string, unknown> = {}) {
  const agent = request.agent(app);
  const body = {
    businessName: `Exchange ${suffix()}`,
    ownerName: "Exchange Owner",
    email: `owner-${suffix()}@resolvex.test`,
    password: "password123",
    ...overrides,
  };
  const res = await send(agent, "post", "/api/v1/auth/register", body);
  if (res.status === 201) {
    trackCreatedUser(res.body.user.id);
    trackCreatedBusiness(res.body.business.id);
  }
  return { res, agent, body };
}

async function createCustomer(ownerAgent: Agent, name = `Customer ${suffix()}`) {
  // Phase 7A S3c / D-B1: exchange requires a verified email — fixtures
  // create customers with an email and mark the verified state directly.
  const res = await send(ownerAgent, "post", "/api/v1/customers", {
    name,
    email: `cust-${suffix()}@example.com`,
  });
  expect(res.status).toBe(201);
  const customerId = res.body.customer.customerId as string;
  await markCustomerVerified(customerId);
  return customerId;
}

async function createTicket(agent: Agent, customerId: string) {
  const res = await send(agent, "post", "/api/v1/tickets", {
    customerId,
    subject: `Ticket ${suffix()}`,
    description: "Exchange test",
  });
  expect(res.status).toBe(201);
  return res.body.ticket.ticketId as string;
}

async function issueAccessLink(ownerAgent: Agent, ticketId: string) {
  // Staff ticket creation auto-issues a STAFF_CREATE link; remove it so the
  // manual issue endpoint is exercised on a linkless ticket.
  await prisma.customerAccessToken.deleteMany({ where: { ticketId } });
  const res = await send(ownerAgent, "post", `/api/v1/tickets/${ticketId}/access-links`);
  expect(res.status).toBe(201);
  const rawToken = new URL(res.body.accessUrl as string).searchParams.get("token");
  expect(rawToken).toBeTruthy();
  return {
    linkId: res.body.accessLink.accessLinkId as string,
    rawToken: rawToken as string,
  };
}

async function createInconsistentAccessToken(args: {
  businessId: string;
  ticketId: string;
  customerId: string;
}) {
  // Remove the auto-issued STAFF_CREATE link so the fixture ACTIVE token
  // does not violate the one-active-link-per-ticket constraint.
  await prisma.customerAccessToken.deleteMany({ where: { ticketId: args.ticketId } });
  const rawToken = generateToken();
  const link = await prisma.customerAccessToken.create({
    data: {
      businessId: args.businessId,
      ticketId: args.ticketId,
      customerId: args.customerId,
      tokenHash: hashToken(rawToken),
      status: "ACTIVE",
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      source: "STAFF_ISSUED",
    },
  });
  return { link, rawToken };
}

async function createCustomerSession(args: {
  businessId: string;
  ticketId: string;
  customerId: string;
  accessTokenId: string;
}) {
  const rawToken = generateToken();
  await prisma.customerSession.create({
    data: {
      businessId: args.businessId,
      ticketId: args.ticketId,
      customerId: args.customerId,
      accessTokenId: args.accessTokenId,
      tokenHash: hashToken(rawToken),
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    },
  });
  return rawToken;
}

describe("customer access-link exchange", () => {
  it("exchanges a valid link for a seven-day session cookie and safe response", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    const customerId = await createCustomer(owner.agent);
    const ticketId = await createTicket(owner.agent, customerId);
    const { linkId, rawToken: rawAccessToken } = await issueAccessLink(owner.agent, ticketId);
    const before = await prisma.customerAccessToken.findUniqueOrThrow({ where: { id: linkId } });

    const res = await exchange(rawAccessToken);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ticketId,
      sessionExpiresAt: expect.any(String),
    });

    const sessionToken = sessionCookieToken(res);
    const setCookie = String(res.headers["set-cookie"]);
    expect(setCookie).toContain(`${env.customerSessionCookieName}=`);
    expect(setCookie).toContain(`Path=/api/v1/portal/tickets/${ticketId}`);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");

    const bodyJson = JSON.stringify(res.body);
    expect(bodyJson).not.toContain(rawAccessToken);
    expect(bodyJson).not.toContain(sessionToken);
    expect(bodyJson).not.toContain(hashToken(rawAccessToken));
    expect(bodyJson).not.toContain(hashToken(sessionToken));

    const session = await prisma.customerSession.findFirstOrThrow({
      where: { accessTokenId: linkId },
    });
    expect(session.tokenHash).toBe(hashToken(sessionToken));
    expect(session.revokedAt).toBeNull();
    const ttlMs = session.expiresAt.getTime() - Date.now();
    expect(ttlMs).toBeGreaterThan(6.9 * 24 * 60 * 60 * 1000);
    expect(ttlMs).toBeLessThanOrEqual(7 * 24 * 60 * 60 * 1000);

    const after = await prisma.customerAccessToken.findUniqueOrThrow({ where: { id: linkId } });
    expect(after.useCount).toBe(before.useCount + 1);
    expect(after.lastUsedAt).not.toBeNull();
    expect(after.expiresAt.getTime()).toBe(before.expiresAt.getTime());

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { businessId, action: "CUSTOMER_SESSION_CREATED", targetId: session.id },
    });
    expect(audit.actorCustomerId).toBe(customerId);
    const auditJson = JSON.stringify(audit.metadata);
    expect(auditJson).not.toContain(rawAccessToken);
    expect(auditJson).not.toContain(sessionToken);
    expect(auditJson).not.toContain(hashToken(rawAccessToken));
    expect(auditJson).not.toContain(hashToken(sessionToken));

    const portal = await customerGet(ticketId, sessionToken);
    expect(portal.status).toBe(200);
    expect(portal.body.session.ticketId).toBe(ticketId);
  });

  it("rejects malformed bodies and unknown links with the approved errors", async () => {
    const malformed = await exchange(undefined);
    expect(malformed.status).toBe(400);
    expect(malformed.body.error.code).toBe("VALIDATION_ERROR");

    const wrongType = await exchange(123);
    expect(wrongType.status).toBe(400);
    expect(wrongType.body.error.code).toBe("VALIDATION_ERROR");

    const unknown = await exchange(generateToken());
    expect(unknown.status).toBe(401);
    expect(unknown.body.error.code).toBe("CUSTOMER_ACCESS_LINK_INVALID");
  });

  it("rejects expired, revoked, and inconsistent links with the same generic response", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    const customerId = await createCustomer(owner.agent);
    const otherCustomerId = await createCustomer(owner.agent);
    const ticketId = await createTicket(owner.agent, customerId);

    const expired = await issueAccessLink(owner.agent, ticketId);
    await prisma.customerAccessToken.update({
      where: { id: expired.linkId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const expiredRes = await exchange(expired.rawToken);
    expect(expiredRes.status).toBe(401);
    expect(expiredRes.body.error.code).toBe("CUSTOMER_ACCESS_LINK_INVALID");

    const revokedTicketId = await createTicket(owner.agent, customerId);
    const revoked = await issueAccessLink(owner.agent, revokedTicketId);
    await prisma.customerAccessToken.update({
      where: { id: revoked.linkId },
      data: { status: "REVOKED", revokedAt: new Date() },
    });
    const revokedRes = await exchange(revoked.rawToken);
    expect(revokedRes.status).toBe(401);
    expect(revokedRes.body.error.code).toBe("CUSTOMER_ACCESS_LINK_INVALID");

    const inconsistent = await createInconsistentAccessToken({
      businessId,
      ticketId: revokedTicketId,
      customerId: otherCustomerId,
    });
    const inconsistentRes = await exchange(inconsistent.rawToken);
    expect(inconsistentRes.status).toBe(401);
    expect(inconsistentRes.body.error.code).toBe("CUSTOMER_ACCESS_LINK_INVALID");
  });

  it("creates independent sessions, tracks usage, and honors staff revoke/reissue", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    const customerId = await createCustomer(owner.agent);
    const ticketId = await createTicket(owner.agent, customerId);
    const { linkId, rawToken } = await issueAccessLink(owner.agent, ticketId);

    const [first, second] = await Promise.all([exchange(rawToken), exchange(rawToken)]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const tokenA = sessionCookieToken(first);
    const tokenB = sessionCookieToken(second);
    expect(tokenA).not.toBe(tokenB);

    const sessions = await prisma.customerSession.findMany({
      where: { accessTokenId: linkId },
      orderBy: { createdAt: "asc" },
    });
    expect(sessions).toHaveLength(2);
    expect(sessions.every((s) => s.revokedAt === null)).toBe(true);

    const linkAfter = await prisma.customerAccessToken.findUniqueOrThrow({ where: { id: linkId } });
    expect(linkAfter.useCount).toBe(2);
    expect(linkAfter.lastUsedAt).not.toBeNull();

    expect((await customerGet(ticketId, tokenA)).status).toBe(200);
    expect((await customerGet(ticketId, tokenB)).status).toBe(200);

    const revoke = await send(
      owner.agent,
      "post",
      `/api/v1/tickets/${ticketId}/access-links/${linkId}/revoke`
    );
    expect(revoke.status).toBe(200);
    expect((await customerGet(ticketId, tokenA)).status).toBe(401);
    expect((await customerGet(ticketId, tokenB)).status).toBe(401);

    const issueTwo = await issueAccessLink(owner.agent, ticketId);
    const third = await exchange(issueTwo.rawToken);
    expect(third.status).toBe(200);
    const tokenC = sessionCookieToken(third);
    const reissue = await send(owner.agent, "post", `/api/v1/tickets/${ticketId}/access-links/reissue`);
    expect(reissue.status).toBe(200);
    expect((await customerGet(ticketId, tokenC)).status).toBe(401);

    const failed = await exchange(generateToken());
    expect(failed.status).toBe(401);
    const linkFinal = await prisma.customerAccessToken.findUniqueOrThrow({ where: { id: issueTwo.linkId } });
    expect(linkFinal.useCount).toBe(1);
  });

  it("allows archived customers to exchange valid existing links", async () => {
    const owner = await registerOwner();
    const customerId = await createCustomer(owner.agent);
    const ticketId = await createTicket(owner.agent, customerId);
    const { rawToken } = await issueAccessLink(owner.agent, ticketId);

    const archive = await send(owner.agent, "post", `/api/v1/customers/${customerId}/archive`);
    expect(archive.status).toBe(200);

    const res = await exchange(rawToken);
    expect(res.status).toBe(200);
    expect(res.body.ticketId).toBe(ticketId);
  });

  it("rejects sessions whose parent access token belongs to a different ticket", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    const customerId = await createCustomer(owner.agent);
    const ticketA = await createTicket(owner.agent, customerId);
    const ticketB = await createTicket(owner.agent, customerId);
    const linkB = await issueAccessLink(owner.agent, ticketB);
    const rawSessionToken = await createCustomerSession({
      businessId,
      ticketId: ticketA,
      customerId,
      accessTokenId: linkB.linkId,
    });

    const res = await customerGet(ticketA, rawSessionToken);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("CUSTOMER_SESSION_INVALID");
  });

  it("rate limits exchange requests per IP", async () => {
    const ip = uniqueClientIp();
    for (let i = 0; i < 10; i += 1) {
      const res = await exchange(generateToken(), ip);
      expect(res.status).toBe(401);
    }
    const limited = await exchange(generateToken(), ip);
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe("RATE_LIMITED");
  });
});
