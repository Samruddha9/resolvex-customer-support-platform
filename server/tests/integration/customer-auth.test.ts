import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import request from "supertest";
import type { Express } from "express";
import type { Agent } from "supertest";
import { prisma } from "../../src/lib/prisma";
import { generateToken, hashToken } from "../../src/lib/tokens";
import { env } from "../../src/config/env";
import { revokeCustomerSessionByTokenHash } from "../../src/modules/customer-auth/customer-auth.service";
import { createTestApp, uniqueClientIp } from "../helpers/app";
import {
  trackCreatedUser,
  trackCreatedBusiness,
  cleanupTrackedRecords,
  disconnectPrisma,
} from "../helpers/db";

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

function send(agent: Agent, method: "get" | "post" | "patch", path: string, body?: unknown) {
  let req = agent[method](path).set("X-Forwarded-For", uniqueClientIp());
  if (method !== "get") req = req.set("Origin", ALLOWED_ORIGIN);
  return body === undefined ? req : req.send(body as object);
}

function sessionPath(ticketId: string): string {
  return `/api/v1/portal/tickets/${ticketId}/session`;
}

function customerGet(ticketId: string, rawToken?: string) {
  let req = request(app)
    .get(sessionPath(ticketId))
    .set("X-Forwarded-For", uniqueClientIp());
  if (rawToken !== undefined) {
    req = req.set("Cookie", `${env.customerSessionCookieName}=${rawToken}`);
  }
  return req;
}

async function registerOwner(overrides: Record<string, unknown> = {}) {
  const agent = request.agent(app);
  const body = {
    businessName: `Portal ${suffix()}`,
    ownerName: "Portal Owner",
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
  const res = await send(ownerAgent, "post", "/api/v1/customers", { name });
  expect(res.status).toBe(201);
  return res.body.customer.customerId as string;
}

async function createTicket(agent: Agent, customerId: string) {
  const res = await send(agent, "post", "/api/v1/tickets", {
    customerId,
    subject: `Ticket ${suffix()}`,
    description: "Customer session test",
  });
  expect(res.status).toBe(201);
  return res.body.ticket.ticketId as string;
}

async function createAccessToken(
  businessId: string,
  ticketId: string,
  customerId: string,
  opts: {
    status?: "ACTIVE" | "REVOKED" | "EXPIRED";
    expiresAt?: Date;
    revokedAt?: Date | null;
  } = {}
) {
  // Staff ticket creation auto-issues a STAFF_CREATE link; remove it so the
  // fixture token is the ticket's only (and, when ACTIVE, sole) link.
  await prisma.customerAccessToken.deleteMany({ where: { ticketId } });
  return prisma.customerAccessToken.create({
    data: {
      businessId,
      ticketId,
      customerId,
      tokenHash: hashToken(`access-${suffix()}`),
      status: opts.status ?? "ACTIVE",
      expiresAt: opts.expiresAt ?? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      revokedAt: opts.revokedAt ?? null,
      source: "STAFF_ISSUED",
    },
  });
}

async function createCustomerSession(args: {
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
      expiresAt: args.expiresAt ?? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      revokedAt: args.revokedAt ?? null,
    },
  });
  return rawToken;
}

describe("customer session authentication", () => {
  it("allows a valid session with a valid ACTIVE unexpired parent", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    const customerId = await createCustomer(owner.agent);
    const ticketId = await createTicket(owner.agent, customerId);
    const link = await createAccessToken(businessId, ticketId, customerId);
    const rawToken = await createCustomerSession({
      businessId,
      ticketId,
      customerId,
      accessTokenId: link.id,
    });

    const res = await customerGet(ticketId, rawToken);
    expect(res.status).toBe(200);
    expect(res.body.session).toEqual({
      customerSessionId: expect.any(String),
      ticketId,
      customerId,
      expiresAt: expect.any(String),
    });
    const bodyJson = JSON.stringify(res.body);
    expect(bodyJson).not.toContain(rawToken);
    expect(bodyJson).not.toContain(hashToken(rawToken));
    expect(bodyJson).not.toContain(link.tokenHash);
  });

  it("rejects expired and revoked customer sessions", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    const customerId = await createCustomer(owner.agent);
    const ticketId = await createTicket(owner.agent, customerId);
    const link = await createAccessToken(businessId, ticketId, customerId);

    const expiredToken = await createCustomerSession({
      businessId,
      ticketId,
      customerId,
      accessTokenId: link.id,
      expiresAt: new Date(Date.now() - 1000),
    });
    const expired = await customerGet(ticketId, expiredToken);
    expect(expired.status).toBe(401);
    expect(expired.body.error.code).toBe("CUSTOMER_SESSION_INVALID");

    const revokedToken = await createCustomerSession({
      businessId,
      ticketId,
      customerId,
      accessTokenId: link.id,
      revokedAt: new Date(),
    });
    const revoked = await customerGet(ticketId, revokedToken);
    expect(revoked.status).toBe(401);
    expect(revoked.body.error.code).toBe("CUSTOMER_SESSION_INVALID");
  });

  it("rejects revoked and expired parent access tokens even when session fields look valid", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    const customerId = await createCustomer(owner.agent);
    const ticketId = await createTicket(owner.agent, customerId);

    const revokedLink = await createAccessToken(businessId, ticketId, customerId, {
      status: "REVOKED",
      revokedAt: new Date(),
    });
    const revokedParentToken = await createCustomerSession({
      businessId,
      ticketId,
      customerId,
      accessTokenId: revokedLink.id,
    });
    const revokedParent = await customerGet(ticketId, revokedParentToken);
    expect(revokedParent.status).toBe(401);
    expect(revokedParent.body.error.code).toBe("CUSTOMER_SESSION_INVALID");

    const expiredLink = await createAccessToken(businessId, ticketId, customerId, {
      expiresAt: new Date(Date.now() - 1000),
    });
    const expiredParentToken = await createCustomerSession({
      businessId,
      ticketId,
      customerId,
      accessTokenId: expiredLink.id,
    });
    const expiredParent = await customerGet(ticketId, expiredParentToken);
    expect(expiredParent.status).toBe(401);
    expect(expiredParent.body.error.code).toBe("CUSTOMER_SESSION_INVALID");
  });

  it("revalidates the parent token on every request", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    const customerId = await createCustomer(owner.agent);
    const ticketId = await createTicket(owner.agent, customerId);
    const link = await createAccessToken(businessId, ticketId, customerId);
    const rawToken = await createCustomerSession({
      businessId,
      ticketId,
      customerId,
      accessTokenId: link.id,
    });

    const first = await customerGet(ticketId, rawToken);
    expect(first.status).toBe(200);

    await prisma.customerAccessToken.update({
      where: { id: link.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const second = await customerGet(ticketId, rawToken);
    expect(second.status).toBe(401);
    expect(second.body.error.code).toBe("CUSTOMER_SESSION_INVALID");
  });

  it("rejects the old session after staff revoke and reissue", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    const customerId = await createCustomer(owner.agent);
    const ticketId = await createTicket(owner.agent, customerId);
    // Clear the auto-issued STAFF_CREATE link so manual issue returns 201.
    await prisma.customerAccessToken.deleteMany({ where: { ticketId } });

    const issue = await send(owner.agent, "post", `/api/v1/tickets/${ticketId}/access-links`);
    expect(issue.status).toBe(201);
    const firstLinkId = issue.body.accessLink.accessLinkId as string;
    const oldToken = await createCustomerSession({
      businessId,
      ticketId,
      customerId,
      accessTokenId: firstLinkId,
    });

    const revoke = await send(
      owner.agent,
      "post",
      `/api/v1/tickets/${ticketId}/access-links/${firstLinkId}/revoke`
    );
    expect(revoke.status).toBe(200);
    const afterRevoke = await customerGet(ticketId, oldToken);
    expect(afterRevoke.status).toBe(401);

    const issueTwo = await send(owner.agent, "post", `/api/v1/tickets/${ticketId}/access-links`);
    expect(issueTwo.status).toBe(201);
    const secondLinkId = issueTwo.body.accessLink.accessLinkId as string;
    const reissueToken = await createCustomerSession({
      businessId,
      ticketId,
      customerId,
      accessTokenId: secondLinkId,
    });
    const reissue = await send(owner.agent, "post", `/api/v1/tickets/${ticketId}/access-links/reissue`);
    expect(reissue.status).toBe(200);
    const thirdLinkId = reissue.body.accessLink.accessLinkId as string;
    const thirdToken = await createCustomerSession({
      businessId,
      ticketId,
      customerId,
      accessTokenId: thirdLinkId,
    });

    const oldAfterReissue = await customerGet(ticketId, reissueToken);
    expect(oldAfterReissue.status).toBe(401);
    const current = await customerGet(ticketId, thirdToken);
    expect(current.status).toBe(200);
  });

  it("enforces ticket scope and cross-tenant isolation", async () => {
    const ownerA = await registerOwner();
    const businessA = ownerA.res.body.business.id;
    const customerA = await createCustomer(ownerA.agent);
    const ticketA = await createTicket(ownerA.agent, customerA);
    const ticketA2 = await createTicket(ownerA.agent, customerA);
    const linkA = await createAccessToken(businessA, ticketA, customerA);
    const tokenA = await createCustomerSession({
      businessId: businessA,
      ticketId: ticketA,
      customerId: customerA,
      accessTokenId: linkA.id,
    });

    const wrongTicket = await customerGet(ticketA2, tokenA);
    expect(wrongTicket.status).toBe(404);
    expect(wrongTicket.body.error.code).toBe("TICKET_NOT_FOUND");

    const ownerB = await registerOwner();
    const customerB = await createCustomer(ownerB.agent);
    const ticketB = await createTicket(ownerB.agent, customerB);
    const crossTenant = await customerGet(ticketB, tokenA);
    expect(crossTenant.status).toBe(404);
    expect(crossTenant.body.error.code).toBe("TICKET_NOT_FOUND");
  });

  it("rejects missing, malformed, and unknown customer session cookies", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    const customerId = await createCustomer(owner.agent);
    const ticketId = await createTicket(owner.agent, customerId);
    const link = await createAccessToken(businessId, ticketId, customerId);
    const rawToken = await createCustomerSession({
      businessId,
      ticketId,
      customerId,
      accessTokenId: link.id,
    });

    const missing = await customerGet(ticketId);
    expect(missing.status).toBe(401);
    expect(missing.body.error.code).toBe("CUSTOMER_UNAUTHENTICATED");

    const malformed = await customerGet(ticketId, "not-a-valid-session-token");
    expect(malformed.status).toBe(401);
    expect(malformed.body.error.code).toBe("CUSTOMER_SESSION_INVALID");

    const valid = await customerGet(ticketId, rawToken);
    expect(valid.status).toBe(200);
  });

  it("keeps existing access for archived customers and isolates independent ticket sessions", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    const customerId = await createCustomer(owner.agent);
    const ticketA = await createTicket(owner.agent, customerId);
    const ticketB = await createTicket(owner.agent, customerId);
    const linkA = await createAccessToken(businessId, ticketA, customerId);
    const linkB = await createAccessToken(businessId, ticketB, customerId);
    const tokenA = await createCustomerSession({
      businessId,
      ticketId: ticketA,
      customerId,
      accessTokenId: linkA.id,
    });
    const tokenB = await createCustomerSession({
      businessId,
      ticketId: ticketB,
      customerId,
      accessTokenId: linkB.id,
    });

    const archive = await send(owner.agent, "post", `/api/v1/customers/${customerId}/archive`);
    expect(archive.status).toBe(200);

    const aOnA = await customerGet(ticketA, tokenA);
    expect(aOnA.status).toBe(200);
    const aOnB = await customerGet(ticketB, tokenA);
    expect(aOnB.status).toBe(404);
    const bOnB = await customerGet(ticketB, tokenB);
    expect(bOnB.status).toBe(200);
    const bOnA = await customerGet(ticketA, tokenB);
    expect(bOnA.status).toBe(404);
  });

  it("revokes only the presented customer session via the session service primitive", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    const customerId = await createCustomer(owner.agent);
    const ticketA = await createTicket(owner.agent, customerId);
    const ticketB = await createTicket(owner.agent, customerId);
    const linkA = await createAccessToken(businessId, ticketA, customerId);
    const linkB = await createAccessToken(businessId, ticketB, customerId);
    const tokenA = await createCustomerSession({
      businessId,
      ticketId: ticketA,
      customerId,
      accessTokenId: linkA.id,
    });
    const tokenB = await createCustomerSession({
      businessId,
      ticketId: ticketB,
      customerId,
      accessTokenId: linkB.id,
    });

    await revokeCustomerSessionByTokenHash(hashToken(tokenA));

    const afterLogoutA = await customerGet(ticketA, tokenA);
    expect(afterLogoutA.status).toBe(401);
    const stillValidB = await customerGet(ticketB, tokenB);
    expect(stillValidB.status).toBe(200);
  });
});
