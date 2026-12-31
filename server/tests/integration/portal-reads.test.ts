import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import request from "supertest";
import type { Express } from "express";
import type { Agent } from "supertest";
import { prisma } from "../../src/lib/prisma";
import { env } from "../../src/config/env";
import { createTestApp, uniqueClientIp } from "../helpers/app";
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
const idemKey = () => `key-${suffix()}-${suffix()}-${suffix()}`;

function send(agent: Agent, method: "get" | "post" | "patch", path: string, body?: unknown) {
  let req = agent[method](path).set("X-Forwarded-For", uniqueClientIp());
  if (method !== "get") req = req.set("Origin", ALLOWED_ORIGIN);
  return body === undefined ? req : req.send(body as object);
}

async function registerOwner(overrides: Record<string, unknown> = {}) {
  const agent = request.agent(app);
  const body = {
    businessName: `Portal Reads ${suffix()}`,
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

function validPayload(overrides: Record<string, unknown> = {}) {
  return {
    name: "Portal Customer",
    email: `customer-${suffix()}@example.com`,
    subject: "Portal subject",
    description: "Portal description body",
    ...overrides,
  };
}

function rawTokenFromUrl(accessUrl: string): string {
  const token = new URL(accessUrl).searchParams.get("token");
  expect(token).toBeTruthy();
  return token as string;
}

function sessionCookieToken(res: request.Response): string {
  const raw = res.headers["set-cookie"];
  const cookies = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const cookie = cookies.find((value) =>
    value.startsWith(`${env.customerSessionCookieName}=`)
  );
  const match = cookie?.match(
    new RegExp(`${env.customerSessionCookieName}=([^;]+)`)
  );
  expect(match?.[1]).toBeTruthy();
  return match?.[1] as string;
}

interface PortalSession {
  ticketId: string;
  sessionToken: string;
  businessId: string;
  customerId: string;
  userId: string;
  agent: Agent;
}

/** Creates a business, submits a public ticket, exchanges the access URL for a session. */
async function createPortalSession(
  payloadOverrides: Record<string, unknown> = {}
): Promise<PortalSession> {
  const owner = await registerOwner();
  const businessId = owner.res.body.business.id as string;
  const slug = owner.res.body.business.slug as string;
  const userId = owner.res.body.user.id as string;

  const submit = await request(app)
    .post(`/api/v1/public/businesses/${slug}/tickets`)
    .set("Origin", ALLOWED_ORIGIN)
    .set("X-Forwarded-For", uniqueClientIp())
    .set("Idempotency-Key", idemKey())
    .send(validPayload(payloadOverrides));
  expect(submit.status).toBe(201);

  const accessToken = rawTokenFromUrl(submit.body.access.url as string);
  const exchange = await request(app)
    .post(EXCHANGE_PATH)
    .set("Origin", ALLOWED_ORIGIN)
    .set("X-Forwarded-For", uniqueClientIp())
    .send({ token: accessToken });
  expect(exchange.status).toBe(200);

  const ticketId = exchange.body.ticketId as string;
  const customer = await prisma.customer.findFirstOrThrow({
    where: { businessId },
  });

  return {
    ticketId,
    sessionToken: sessionCookieToken(exchange),
    businessId,
    customerId: customer.id,
    userId,
    agent: owner.agent,
  };
}

function portalGet(path: string, sessionToken?: string) {
  let req = request(app)
    .get(path)
    .set("X-Forwarded-For", uniqueClientIp());
  if (sessionToken !== undefined) {
    req = req.set("Cookie", `${env.customerSessionCookieName}=${sessionToken}`);
  }
  return req;
}

function ticketPath(ticketId: string): string {
  return `/api/v1/portal/tickets/${ticketId}`;
}

function messagesPath(ticketId: string, query = ""): string {
  return `/api/v1/portal/tickets/${ticketId}/messages${query}`;
}

async function addMessage(
  ticketId: string,
  data: {
    senderType: "CUSTOMER" | "STAFF";
    customerId?: string;
    userId?: string;
    body: string;
    createdAt?: Date;
  }
) {
  return prisma.message.create({
    data: {
      ticketId,
      senderType: data.senderType,
      customerId: data.customerId ?? null,
      userId: data.userId ?? null,
      body: data.body,
      ...(data.createdAt ? { createdAt: data.createdAt } : {}),
    },
  });
}

async function clearMessages(ticketId: string) {
  await prisma.message.deleteMany({ where: { ticketId } });
}

describe("portal ticket read", () => {
  it("requires a valid customer session", async () => {
    const session = await createPortalSession();

    const noCookie = await portalGet(ticketPath(session.ticketId));
    expect(noCookie.status).toBe(401);

    const badCookie = await portalGet(ticketPath(session.ticketId), "garbage-token");
    expect(badCookie.status).toBe(401);
  });

  it("returns exactly the six customer-safe ticket fields", async () => {
    const session = await createPortalSession({ category: "BILLING" });
    const res = await portalGet(ticketPath(session.ticketId), session.sessionToken);

    expect(res.status).toBe(200);
    const ticket = res.body.ticket;
    expect(Object.keys(ticket).sort()).toEqual(
      ["category", "createdAt", "reference", "status", "subject", "updatedAt"].sort()
    );
    expect(ticket.reference).toMatch(/^RX-\d+$/);
    expect(ticket.subject).toBe("Portal subject");
    expect(ticket.category).toBe("BILLING");
    expect(ticket.status).toBe("OPEN");
    expect(typeof ticket.createdAt).toBe("string");
    expect(typeof ticket.updatedAt).toBe("string");

    const json = JSON.stringify(res.body);
    for (const forbidden of [
      "ticketId",
      "businessId",
      "customerId",
      "priority",
      "assignee",
      "description",
      "internalNote",
    ]) {
      expect(json).not.toContain(forbidden);
    }
  });

  it("rejects cross-ticket and cross-customer access with 404", async () => {
    const a = await createPortalSession();
    const b = await createPortalSession();

    const otherTicket = await portalGet(ticketPath(b.ticketId), a.sessionToken);
    expect(otherTicket.status).toBe(404);

    const otherMessages = await portalGet(
      messagesPath(b.ticketId),
      a.sessionToken
    );
    expect(otherMessages.status).toBe(404);

    const own = await portalGet(ticketPath(a.ticketId), a.sessionToken);
    expect(own.status).toBe(200);
  });

  it("rejects revoked and expired sessions", async () => {
    const revoked = await createPortalSession();
    await prisma.customerSession.updateMany({
      where: { ticketId: revoked.ticketId },
      data: { revokedAt: new Date() },
    });
    const revokedRes = await portalGet(
      ticketPath(revoked.ticketId),
      revoked.sessionToken
    );
    expect(revokedRes.status).toBe(401);

    const expired = await createPortalSession();
    await prisma.customerSession.updateMany({
      where: { ticketId: expired.ticketId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const expiredRes = await portalGet(
      ticketPath(expired.ticketId),
      expired.sessionToken
    );
    expect(expiredRes.status).toBe(401);
  });

  it("rejects when the parent access token is revoked or expired", async () => {
    const revokedSession = await createPortalSession();
    await prisma.customerAccessToken.updateMany({
      where: { ticketId: revokedSession.ticketId },
      data: { status: "REVOKED", revokedAt: new Date() },
    });
    const revoked = await portalGet(
      ticketPath(revokedSession.ticketId),
      revokedSession.sessionToken
    );
    expect(revoked.status).toBe(401);

    const expiredSession = await createPortalSession();
    await prisma.customerAccessToken.updateMany({
      where: { ticketId: expiredSession.ticketId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const expired = await portalGet(
      ticketPath(expiredSession.ticketId),
      expiredSession.sessionToken
    );
    expect(expired.status).toBe(401);
  });

  it("preserves access for archived customers with valid sessions", async () => {
    const session = await createPortalSession();

    const archived = await send(
      session.agent,
      "post",
      `/api/v1/customers/${session.customerId}/archive`
    );
    expect(archived.status).toBe(200);

    const ticket = await portalGet(ticketPath(session.ticketId), session.sessionToken);
    expect(ticket.status).toBe(200);
    const messages = await portalGet(
      messagesPath(session.ticketId),
      session.sessionToken
    );
    expect(messages.status).toBe(200);
  });
});

describe("portal messages read", () => {
  it("returns customer-safe messages oldest-first and excludes internal notes", async () => {
    const session = await createPortalSession();
    await clearMessages(session.ticketId);

    const base = new Date("2026-01-01T00:00:00.000Z");
    const first = await addMessage(session.ticketId, {
      senderType: "CUSTOMER",
      customerId: session.customerId,
      body: "first customer message",
      createdAt: new Date(base.getTime()),
    });
    const second = await addMessage(session.ticketId, {
      senderType: "STAFF",
      userId: session.userId,
      body: "staff reply",
      createdAt: new Date(base.getTime() + 1000),
    });
    const third = await addMessage(session.ticketId, {
      senderType: "CUSTOMER",
      customerId: session.customerId,
      body: "second customer message",
      createdAt: new Date(base.getTime() + 2000),
    });

    // Internal notes live in a separate model and must never appear.
    await prisma.internalNote.create({
      data: {
        businessId: session.businessId,
        ticketId: session.ticketId,
        authorUserId: session.userId,
        body: "internal staff note",
      },
    });

    const res = await portalGet(
      messagesPath(session.ticketId),
      session.sessionToken
    );
    expect(res.status).toBe(200);
    expect(res.body.messages.map((m: { id: string }) => m.id)).toEqual([
      first.id,
      second.id,
      third.id,
    ]);

    for (const message of res.body.messages) {
      expect(Object.keys(message).sort()).toEqual(
        ["body", "createdAt", "id", "senderType"].sort()
      );
    }
    expect(res.body.messages.map((m: { senderType: string }) => m.senderType)).toEqual([
      "CUSTOMER",
      "STAFF",
      "CUSTOMER",
    ]);

    const json = JSON.stringify(res.body);
    for (const forbidden of [
      "customerId",
      "userId",
      "ticketId",
      "internal staff note",
      session.customerId,
      session.userId,
      session.ticketId,
    ]) {
      expect(json).not.toContain(forbidden);
    }

    expect(res.body.pagination).toEqual({ nextCursor: null, hasMore: false });
  });

  it("returns an empty page for a ticket with no messages", async () => {
    const session = await createPortalSession();
    await clearMessages(session.ticketId);

    const res = await portalGet(
      messagesPath(session.ticketId),
      session.sessionToken
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      messages: [],
      pagination: { nextCursor: null, hasMore: false },
    });
  });

  it("paginates with limit and cursor across all messages", async () => {
    const session = await createPortalSession();
    await clearMessages(session.ticketId);

    const base = new Date("2026-02-01T00:00:00.000Z").getTime();
    const created: { id: string }[] = [];
    for (let i = 0; i < 45; i += 1) {
      created.push(
        await addMessage(session.ticketId, {
          senderType: i % 2 === 0 ? "CUSTOMER" : "STAFF",
          customerId: i % 2 === 0 ? session.customerId : undefined,
          userId: i % 2 === 0 ? undefined : session.userId,
          body: `message ${i}`,
          createdAt: new Date(base + i * 1000),
        })
      );
    }

    // Default limit is 20.
    const page1 = await portalGet(
      messagesPath(session.ticketId),
      session.sessionToken
    );
    expect(page1.status).toBe(200);
    expect(page1.body.messages).toHaveLength(20);
    expect(page1.body.pagination.hasMore).toBe(true);
    expect(typeof page1.body.pagination.nextCursor).toBe("string");
    expect(page1.body.messages[0].id).toBe(created[0].id);
    expect(page1.body.messages[19].id).toBe(created[19].id);

    const page2 = await portalGet(
      messagesPath(
        session.ticketId,
        `?cursor=${encodeURIComponent(page1.body.pagination.nextCursor)}`
      ),
      session.sessionToken
    );
    expect(page2.status).toBe(200);
    expect(page2.body.messages).toHaveLength(20);
    expect(page2.body.messages[0].id).toBe(created[20].id);
    expect(page2.body.pagination.hasMore).toBe(true);

    const page3 = await portalGet(
      messagesPath(
        session.ticketId,
        `?cursor=${encodeURIComponent(page2.body.pagination.nextCursor)}`
      ),
      session.sessionToken
    );
    expect(page3.status).toBe(200);
    expect(page3.body.messages).toHaveLength(5);
    expect(page3.body.messages[4].id).toBe(created[44].id);
    expect(page3.body.pagination).toEqual({ nextCursor: null, hasMore: false });

    const allIds = [
      ...page1.body.messages,
      ...page2.body.messages,
      ...page3.body.messages,
    ].map((m: { id: string }) => m.id);
    expect(new Set(allIds).size).toBe(45);
    expect(allIds).toEqual(created.map((m) => m.id));
  });

  it("honors limit=1 and limit=50 boundaries", async () => {
    const session = await createPortalSession();
    await clearMessages(session.ticketId);
    for (let i = 0; i < 3; i += 1) {
      await addMessage(session.ticketId, {
        senderType: "CUSTOMER",
        customerId: session.customerId,
        body: `m${i}`,
        createdAt: new Date(Date.now() + i * 1000),
      });
    }

    const one = await portalGet(
      messagesPath(session.ticketId, "?limit=1"),
      session.sessionToken
    );
    expect(one.status).toBe(200);
    expect(one.body.messages).toHaveLength(1);
    expect(one.body.pagination.hasMore).toBe(true);

    const fifty = await portalGet(
      messagesPath(session.ticketId, "?limit=50"),
      session.sessionToken
    );
    expect(fifty.status).toBe(200);
    expect(fifty.body.messages).toHaveLength(3);
    expect(fifty.body.pagination.hasMore).toBe(false);
  });

  it("rejects invalid limit values and unknown query parameters", async () => {
    const session = await createPortalSession();

    for (const query of ["?limit=0", "?limit=51", "?limit=abc", "?limit=-1", "?limit=1.5"]) {
      const res = await portalGet(
        messagesPath(session.ticketId, query),
        session.sessionToken
      );
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_ERROR");
    }

    const unknown = await portalGet(
      messagesPath(session.ticketId, "?foo=bar"),
      session.sessionToken
    );
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("rejects malformed cursors with 400", async () => {
    const session = await createPortalSession();

    const malformed = [
      "not-a-cursor!!!",
      Buffer.from("not json").toString("base64url"),
      Buffer.from(JSON.stringify({ id: "x" })).toString("base64url"),
      Buffer.from(
        JSON.stringify({ createdAt: "bogus", id: "x" })
      ).toString("base64url"),
      Buffer.from(
        JSON.stringify({ createdAt: "2026-01-01T00:00:00.000Z", id: "" })
      ).toString("base64url"),
    ];

    for (const cursor of malformed) {
      const res = await portalGet(
        messagesPath(session.ticketId, `?cursor=${encodeURIComponent(cursor)}`),
        session.sessionToken
      );
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_ERROR");
    }
  });

  it("orders messages with identical createdAt by id ascending", async () => {
    const session = await createPortalSession();
    await clearMessages(session.ticketId);

    const sameInstant = new Date("2026-03-01T00:00:00.000Z");
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const message = await addMessage(session.ticketId, {
        senderType: "CUSTOMER",
        customerId: session.customerId,
        body: `tie ${i}`,
        createdAt: sameInstant,
      });
      ids.push(message.id);
    }
    const expectedOrder = [...ids].sort();

    const res = await portalGet(
      messagesPath(session.ticketId),
      session.sessionToken
    );
    expect(res.status).toBe(200);
    expect(res.body.messages.map((m: { id: string }) => m.id)).toEqual(expectedOrder);

    // Cursor pagination must not skip or duplicate rows within the tie.
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 5; page += 1) {
      const query = cursor ? `?limit=1&cursor=${encodeURIComponent(cursor)}` : "?limit=1";
      const pageRes = await portalGet(
        messagesPath(session.ticketId, query),
        session.sessionToken
      );
      expect(pageRes.status).toBe(200);
      seen.push(...pageRes.body.messages.map((m: { id: string }) => m.id));
      cursor = pageRes.body.pagination.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toEqual(expectedOrder);
  });
});
