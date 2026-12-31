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

function sendIp(agent: Agent, method: "get" | "post" | "patch", path: string, ip: string, body?: unknown) {
  let req = agent[method](path).set("X-Forwarded-For", ip);
  if (method !== "get") req = req.set("Origin", ALLOWED_ORIGIN);
  return body === undefined ? req : req.send(body as object);
}

async function registerOwner(overrides: Record<string, unknown> = {}) {
  const agent = request.agent(app);
  const body = {
    businessName: `Access Links ${suffix()}`,
    ownerName: "Access Owner",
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

async function addAgent(ownerAgent: Agent, name = "Access Agent") {
  const email = `agent-${suffix()}@resolvex.test`;
  const invite = await send(ownerAgent, "post", "/api/v1/team/invitations", { email });
  expect(invite.status).toBe(201);
  const token = new URL(invite.body.invitationUrl as string).searchParams.get("token");
  expect(token).toBeTruthy();
  const agentSession = request.agent(app);
  const accepted = await send(agentSession, "post", "/api/v1/team/invitations/accept", {
    mode: "signup",
    token,
    name,
    password: "password123",
  });
  expect(accepted.status).toBe(200);
  trackCreatedUser(accepted.body.user.id);
  return agentSession;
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
    description: "Access link test",
  });
  expect(res.status).toBe(201);
  return res.body.ticket.ticketId as string;
}

/**
 * Staff ticket creation auto-issues a STAFF_CREATE access link (Phase 6
 * §8.7). Tests that exercise the manual issue path remove the
 * auto-issued fixture link first so issue semantics are unchanged.
 */
async function clearAccessLinks(ticketId: string) {
  await prisma.customerAccessToken.deleteMany({ where: { ticketId } });
}

function rawTokenFromUrl(accessUrl: string): string {
  const url = new URL(accessUrl);
  const token = url.searchParams.get("token");
  expect(token).toBeTruthy();
  return token as string;
}

async function createSession(accessTokenId: string, ticketId: string, customerId: string, businessId: string, n: number) {
  return prisma.customerSession.create({
    data: {
      businessId,
      ticketId,
      customerId,
      accessTokenId,
      tokenHash: hashToken(`session-${suffix()}-${n}`),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    },
  });
}

async function linkById(id: string) {
  return prisma.customerAccessToken.findUniqueOrThrow({ where: { id } });
}

async function auditForTicket(businessId: string, ticketId: string) {
  return prisma.auditLog.findMany({
    where: { businessId, targetId: ticketId },
    orderBy: { createdAt: "asc" },
  });
}

describe("staff access-link management", () => {
  it("owner and agent can issue, list, reissue and revoke with safe metadata", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    const agentSession = await addAgent(owner.agent);
    const customerId = await createCustomer(owner.agent);
    const ticketId = await createTicket(owner.agent, customerId);
    await clearAccessLinks(ticketId);

    const issue = await send(owner.agent, "post", `/api/v1/tickets/${ticketId}/access-links`);
    expect(issue.status).toBe(201);
    expect(issue.body.accessLink.accessLinkId).toBeTruthy();
    expect(issue.body.accessLink.status).toBe("ACTIVE");
    expect(issue.body.accessLink.source).toBe("STAFF_ISSUED");
    expect(issue.body.accessUrl).toContain("/support/access?token=");

    const rawToken = rawTokenFromUrl(issue.body.accessUrl as string);
    const stored = await linkById(issue.body.accessLink.accessLinkId as string);
    expect(stored.tokenHash).toBe(hashToken(rawToken));
    expect(stored.tokenHash).not.toBe(rawToken);

    const list = await send(agentSession, "get", `/api/v1/tickets/${ticketId}/access-links`);
    expect(list.status).toBe(200);
    expect(list.body.accessLinks).toHaveLength(1);
    const meta = list.body.accessLinks[0];
    expect(Object.keys(meta).sort()).toEqual(
      ["accessLinkId", "createdAt", "expiresAt", "lastUsedAt", "revokedAt", "source", "status", "useCount"].sort()
    );
    const listJson = JSON.stringify(list.body);
    expect(listJson).not.toContain(rawToken);
    expect(listJson).not.toContain(stored.tokenHash);
    expect(listJson).not.toContain(issue.body.accessUrl);

    const conflict = await send(agentSession, "post", `/api/v1/tickets/${ticketId}/access-links`);
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe("ACCESS_LINK_ACTIVE_EXISTS");

    const reissue = await send(agentSession, "post", `/api/v1/tickets/${ticketId}/access-links/reissue`);
    expect(reissue.status).toBe(200);
    expect(reissue.body.accessLink.accessLinkId).not.toBe(issue.body.accessLink.accessLinkId);
    expect(reissue.body.accessLink.source).toBe("STAFF_REISSUED");
    expect(reissue.body.accessUrl).toContain("/support/access?token=");
    const previous = await linkById(issue.body.accessLink.accessLinkId as string);
    expect(previous.status).toBe("REVOKED");
    expect(previous.revokedAt).not.toBeNull();

    const revoke = await send(agentSession, "post", `/api/v1/tickets/${ticketId}/access-links/${reissue.body.accessLink.accessLinkId}/revoke`);
    expect(revoke.status).toBe(200);
    expect(revoke.body.accessLink.status).toBe("REVOKED");
    const revoked = await linkById(reissue.body.accessLink.accessLinkId as string);
    expect(revoked.status).toBe("REVOKED");
    expect(revoked.revokedAt).not.toBeNull();

    const audit = await auditForTicket(businessId, ticketId);
    const actions = audit.map((row) => row.action);
    expect(actions).toContain("CUSTOMER_ACCESS_ISSUED");
    expect(actions).toContain("CUSTOMER_ACCESS_REISSUED");
    expect(actions).toContain("CUSTOMER_ACCESS_REVOKED");
    const auditJson = JSON.stringify(audit.map((row) => row.metadata));
    expect(auditJson).not.toContain(rawToken);
    expect(auditJson).not.toContain(stored.tokenHash);
    expect(auditJson).not.toContain(issue.body.accessUrl);
  });

  it("expires stale active links before issue and shows effective EXPIRED in list", async () => {
    const owner = await registerOwner();
    const customerId = await createCustomer(owner.agent);
    const ticketId = await createTicket(owner.agent, customerId);
    await clearAccessLinks(ticketId);

    const first = await send(owner.agent, "post", `/api/v1/tickets/${ticketId}/access-links`);
    expect(first.status).toBe(201);
    await prisma.customerAccessToken.update({
      where: { id: first.body.accessLink.accessLinkId as string },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const list = await send(owner.agent, "get", `/api/v1/tickets/${ticketId}/access-links`);
    expect(list.status).toBe(200);
    expect(list.body.accessLinks[0].status).toBe("EXPIRED");

    const second = await send(owner.agent, "post", `/api/v1/tickets/${ticketId}/access-links`);
    expect(second.status).toBe(201);
    const oldLink = await linkById(first.body.accessLink.accessLinkId as string);
    expect(oldLink.status).toBe("EXPIRED");
    const newLink = await linkById(second.body.accessLink.accessLinkId as string);
    expect(newLink.status).toBe("ACTIVE");
  });

  it("reissue revokes the previous link and all of its sessions only", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    const customerId = await createCustomer(owner.agent);
    const ticketId = await createTicket(owner.agent, customerId);
    await clearAccessLinks(ticketId);
    const otherCustomerId = await createCustomer(owner.agent);
    const otherTicketId = await createTicket(owner.agent, otherCustomerId);
    await clearAccessLinks(otherTicketId);

    const first = await send(owner.agent, "post", `/api/v1/tickets/${ticketId}/access-links`);
    const firstLinkId = first.body.accessLink.accessLinkId as string;
    await createSession(firstLinkId, ticketId, customerId, businessId, 1);
    await createSession(firstLinkId, ticketId, customerId, businessId, 2);

    const other = await send(owner.agent, "post", `/api/v1/tickets/${otherTicketId}/access-links`);
    const otherLinkId = other.body.accessLink.accessLinkId as string;
    await createSession(otherLinkId, otherTicketId, otherCustomerId, businessId, 3);

    const reissue = await send(owner.agent, "post", `/api/v1/tickets/${ticketId}/access-links/reissue`);
    expect(reissue.status).toBe(200);
    const secondLinkId = reissue.body.accessLink.accessLinkId as string;
    await createSession(secondLinkId, ticketId, customerId, businessId, 4);

    const oldSessions = await prisma.customerSession.findMany({ where: { accessTokenId: firstLinkId } });
    expect(oldSessions).toHaveLength(2);
    expect(oldSessions.every((s) => s.revokedAt !== null)).toBe(true);

    const revoke = await send(owner.agent, "post", `/api/v1/tickets/${ticketId}/access-links/${secondLinkId}/revoke`);
    expect(revoke.status).toBe(200);

    const secondSessions = await prisma.customerSession.findMany({ where: { accessTokenId: secondLinkId } });
    expect(secondSessions).toHaveLength(1);
    expect(secondSessions[0].revokedAt).not.toBeNull();

    const otherSessions = await prisma.customerSession.findMany({ where: { accessTokenId: otherLinkId } });
    expect(otherSessions).toHaveLength(1);
    expect(otherSessions[0].revokedAt).toBeNull();

    const otherLink = await linkById(otherLinkId);
    expect(otherLink.status).toBe("ACTIVE");
  });

  it("enforces tenant isolation for tickets and links across businesses", async () => {
    const ownerA = await registerOwner();
    const ownerB = await registerOwner();
    const customerA = await createCustomer(ownerA.agent);
    const ticketA = await createTicket(ownerA.agent, customerA);
    await clearAccessLinks(ticketA);
    const issue = await send(ownerA.agent, "post", `/api/v1/tickets/${ticketA}/access-links`);
    const linkId = issue.body.accessLink.accessLinkId as string;

    const list = await send(ownerB.agent, "get", `/api/v1/tickets/${ticketA}/access-links`);
    expect(list.status).toBe(404);
    expect(list.body.error.code).toBe("TICKET_NOT_FOUND");

    const issueCross = await send(ownerB.agent, "post", `/api/v1/tickets/${ticketA}/access-links`);
    expect(issueCross.status).toBe(404);

    const reissueCross = await send(ownerB.agent, "post", `/api/v1/tickets/${ticketA}/access-links/reissue`);
    expect(reissueCross.status).toBe(404);

    const revokeCross = await send(ownerB.agent, "post", `/api/v1/tickets/${ticketA}/access-links/${linkId}/revoke`);
    expect(revokeCross.status).toBe(404);
    expect(revokeCross.body.error.code).toBe("TICKET_NOT_FOUND");
  });

  it("does not block staff access-link management for archived customers", async () => {
    const owner = await registerOwner();
    const agentSession = await addAgent(owner.agent);
    const customerId = await createCustomer(owner.agent);
    const ticketId = await createTicket(owner.agent, customerId);
    await clearAccessLinks(ticketId);
    const issue = await send(owner.agent, "post", `/api/v1/tickets/${ticketId}/access-links`);
    expect(issue.status).toBe(201);

    const archive = await send(owner.agent, "post", `/api/v1/customers/${customerId}/archive`);
    expect(archive.status).toBe(200);

    const list = await send(agentSession, "get", `/api/v1/tickets/${ticketId}/access-links`);
    expect(list.status).toBe(200);

    const reissue = await send(agentSession, "post", `/api/v1/tickets/${ticketId}/access-links/reissue`);
    expect(reissue.status).toBe(200);
    expect(reissue.body.accessLink.accessLinkId).not.toBe(issue.body.accessLink.accessLinkId);
  });

  it("rate limits staff access-link mutations per IP", async () => {
    const owner = await registerOwner();
    const customerId = await createCustomer(owner.agent);
    const ticketId = await createTicket(owner.agent, customerId);
    const ip = uniqueClientIp();
    const path = `/api/v1/tickets/${ticketId}/access-links`;

    for (let i = 0; i < 30; i += 1) {
      const res = await sendIp(owner.agent, "post", path, ip);
      expect([201, 409]).toContain(res.status);
    }
    const limited = await sendIp(owner.agent, "post", path, ip);
    expect(limited.status).toBe(429);
  });
});
