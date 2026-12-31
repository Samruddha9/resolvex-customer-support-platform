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
const FAIL_FN = "resolvex_inject_failure";

let app: Express;

beforeAll(async () => {
  app = createTestApp();
  await prisma.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION ${FAIL_FN}() RETURNS trigger AS $$
    BEGIN RAISE EXCEPTION 'injected fault for rollback test'; END;
    $$ LANGUAGE plpgsql
  `);
});

afterEach(async () => {
  await cleanupTrackedRecords();
});

afterAll(async () => {
  await prisma
    .$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${FAIL_FN}()`)
    .catch(() => undefined);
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
    businessName: `Portal Replies ${suffix()}`,
    ownerName: "Reply Owner",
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
    name: "Reply Customer",
    email: `customer-${suffix()}@example.com`,
    subject: "Reply subject",
    description: "Reply description body",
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
  agent: Agent;
}

async function createPortalSession(
  payloadOverrides: Record<string, unknown> = {}
): Promise<PortalSession> {
  const owner = await registerOwner();
  const businessId = owner.res.body.business.id as string;
  const slug = owner.res.body.business.slug as string;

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
  const customer = await prisma.customer.findFirstOrThrow({ where: { businessId } });

  return {
    ticketId,
    sessionToken: sessionCookieToken(exchange),
    businessId,
    customerId: customer.id,
    agent: owner.agent,
  };
}

function messagesPath(ticketId: string): string {
  return `/api/v1/portal/tickets/${ticketId}/messages`;
}

function reply(ticketId: string, sessionToken: string | undefined, body: unknown, ip?: string) {
  let req = request(app)
    .post(messagesPath(ticketId))
    .set("Origin", ALLOWED_ORIGIN)
    .set("X-Forwarded-For", ip ?? uniqueClientIp());
  if (sessionToken !== undefined) {
    req = req.set("Cookie", `${env.customerSessionCookieName}=${sessionToken}`);
  }
  return req.send(body === undefined ? {} : (body as object));
}

async function installTrigger(name: string, sql: string): Promise<void> {
  await prisma.$executeRawUnsafe(sql);
}

async function dropTrigger(name: string, table: string): Promise<void> {
  await prisma
    .$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${name} ON "${table}"`)
    .catch(() => undefined);
}

describe("customer ticket replies", () => {
  it("creates a CUSTOMER message atomically with audit and updatedAt bump", async () => {
    const session = await createPortalSession();
    const before = await prisma.ticket.findUniqueOrThrow({
      where: { id: session.ticketId },
    });
    // Ensure a measurable gap so the updatedAt bump is observable.
    await new Promise((resolve) => setTimeout(resolve, 5));

    const res = await reply(session.ticketId, session.sessionToken, {
      body: "  This is my reply  ",
    });
    expect(res.status).toBe(201);

    const dto = res.body.message;
    expect(Object.keys(dto).sort()).toEqual(
      ["body", "createdAt", "id", "senderType"].sort()
    );
    expect(dto.senderType).toBe("CUSTOMER");
    expect(dto.body).toBe("This is my reply");

    const json = JSON.stringify(res.body);
    for (const forbidden of [
      "customerId",
      "userId",
      "ticketId",
      "businessId",
      session.customerId,
      session.ticketId,
      session.businessId,
    ]) {
      expect(json).not.toContain(forbidden);
    }

    const message = await prisma.message.findUniqueOrThrow({
      where: { id: dto.id },
    });
    expect(message.senderType).toBe("CUSTOMER");
    expect(message.customerId).toBe(session.customerId);
    expect(message.userId).toBeNull();
    expect(message.ticketId).toBe(session.ticketId);
    expect(message.body).toBe("This is my reply");

    const after = await prisma.ticket.findUniqueOrThrow({
      where: { id: session.ticketId },
    });
    expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
    expect(after.status).toBe(before.status);
    expect(after.priority).toBe(before.priority);
    expect(after.subject).toBe(before.subject);
    expect(after.description).toBe(before.description);
    expect(after.assigneeId).toBe(before.assigneeId);

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { targetId: session.ticketId, action: "MESSAGE_CREATED" },
    });
    expect(audit.actorCustomerId).toBe(session.customerId);
    expect(audit.actorUserId).toBeNull();
    expect(audit.targetType).toBe("TICKET");
    expect(audit.metadata).toEqual({
      messageId: message.id,
      senderType: "CUSTOMER",
    });
    expect(JSON.stringify(audit.metadata)).not.toContain("This is my reply");

    // Reply is visible through the existing messages read endpoint.
    const list = await request(app)
      .get(messagesPath(session.ticketId))
      .set("X-Forwarded-For", uniqueClientIp())
      .set("Cookie", `${env.customerSessionCookieName}=${session.sessionToken}`);
    expect(list.status).toBe(200);
    expect(list.body.messages.map((m: { id: string }) => m.id)).toContain(dto.id);
  });

  it("creates one message per POST with no idempotency", async () => {
    const session = await createPortalSession();
    const body = { body: "duplicate submission attempt" };

    const first = await reply(session.ticketId, session.sessionToken, body);
    const second = await reply(session.ticketId, session.sessionToken, body);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(first.body.message.id).not.toBe(second.body.message.id);
    expect(
      await prisma.message.count({ where: { ticketId: session.ticketId } })
    ).toBe(3); // initial submission message + 2 replies
  });

  it("validates the reply body strictly", async () => {
    const session = await createPortalSession();

    const cases: Array<[unknown, number]> = [
      [{}, 400],
      [{ body: "" }, 400],
      [{ body: "   \n\t " }, 400],
      [{ body: "x".repeat(10001) }, 400],
      [{ body: "hi", senderType: "STAFF" }, 400],
      [{ body: "hi", customerId: "x" }, 400],
      [{ body: "hi", userId: "x" }, 400],
      [{ body: "hi", ticketId: "x" }, 400],
      [{ body: "hi", extra: 1 }, 400],
    ];
    for (const [payload, expected] of cases) {
      const res = await reply(session.ticketId, session.sessionToken, payload);
      expect(res.status).toBe(expected);
      expect(res.body.error.code).toBe("VALIDATION_ERROR");
    }
    expect(
      await prisma.message.count({
        where: { ticketId: session.ticketId, body: { not: "Reply description body" } },
      })
    ).toBe(0);
  });

  it("requires authentication and rejects invalid sessions", async () => {
    const session = await createPortalSession();

    const noCookie = await reply(session.ticketId, undefined, { body: "hi" });
    expect(noCookie.status).toBe(401);

    const badCookie = await reply(session.ticketId, "garbage", { body: "hi" });
    expect(badCookie.status).toBe(401);

    await prisma.customerSession.updateMany({
      where: { ticketId: session.ticketId },
      data: { revokedAt: new Date() },
    });
    const revoked = await reply(session.ticketId, session.sessionToken, { body: "hi" });
    expect(revoked.status).toBe(401);
  });

  it("rejects when the parent access token is revoked or expired", async () => {
    const revokedSession = await createPortalSession();
    await prisma.customerAccessToken.updateMany({
      where: { ticketId: revokedSession.ticketId },
      data: { status: "REVOKED", revokedAt: new Date() },
    });
    const revoked = await reply(
      revokedSession.ticketId,
      revokedSession.sessionToken,
      { body: "hi" }
    );
    expect(revoked.status).toBe(401);

    const expiredSession = await createPortalSession();
    await prisma.customerAccessToken.updateMany({
      where: { ticketId: expiredSession.ticketId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const expired = await reply(
      expiredSession.ticketId,
      expiredSession.sessionToken,
      { body: "hi" }
    );
    expect(expired.status).toBe(401);
  });

  it("returns 404 for another customer's ticket", async () => {
    const a = await createPortalSession();
    const b = await createPortalSession();
    const res = await reply(b.ticketId, a.sessionToken, { body: "hi" });
    expect(res.status).toBe(404);
    expect(res.body.error.message).toBe("Ticket not found.");
    expect(
      await prisma.message.count({ where: { ticketId: b.ticketId, body: "hi" } })
    ).toBe(0);
  });

  it("allows archived customers with valid sessions to reply", async () => {
    const session = await createPortalSession();
    const archived = await send(
      session.agent,
      "post",
      `/api/v1/customers/${session.customerId}/archive`
    );
    expect(archived.status).toBe(200);

    const res = await reply(session.ticketId, session.sessionToken, {
      body: "archived customer reply",
    });
    expect(res.status).toBe(201);
    expect(res.body.message.senderType).toBe("CUSTOMER");
  });

  it("allows replies on RESOLVED tickets without changing status", async () => {
    const session = await createPortalSession();
    await prisma.ticket.update({
      where: { id: session.ticketId },
      data: { status: "RESOLVED", priority: "HIGH" },
    });

    const res = await reply(session.ticketId, session.sessionToken, {
      body: "reply on resolved ticket",
    });
    expect(res.status).toBe(201);

    const ticket = await prisma.ticket.findUniqueOrThrow({
      where: { id: session.ticketId },
    });
    expect(ticket.status).toBe("RESOLVED");
    expect(ticket.priority).toBe("HIGH");
  });

  it("does not create or modify InternalNote records", async () => {
    const session = await createPortalSession();
    const notesBefore = await prisma.internalNote.count({
      where: { ticketId: session.ticketId },
    });

    const res = await reply(session.ticketId, session.sessionToken, {
      body: "public reply only",
    });
    expect(res.status).toBe(201);

    expect(
      await prisma.internalNote.count({ where: { ticketId: session.ticketId } })
    ).toBe(notesBefore);
    const messages = await prisma.message.findMany({
      where: { ticketId: session.ticketId },
      select: { senderType: true },
    });
    expect(messages.every((m) => m.senderType !== null)).toBe(true);
    expect(messages.some((m) => m.senderType === "STAFF")).toBe(false);
  });

  it("rate limits customer replies to 10 per 15 minutes per IP", async () => {
    const session = await createPortalSession();
    const ip = uniqueClientIp();

    for (let i = 0; i < 10; i += 1) {
      const res = await reply(
        session.ticketId,
        session.sessionToken,
        { body: `reply ${i}` },
        ip
      );
      expect(res.status).toBe(201);
    }
    const limited = await reply(
      session.ticketId,
      session.sessionToken,
      { body: "one too many" },
      ip
    );
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe("RATE_LIMITED");
  });

  it("rolls back the whole transaction when audit creation fails", async () => {
    const session = await createPortalSession();
    const trigger = "p6c_fail_audit";
    const before = await prisma.ticket.findUniqueOrThrow({
      where: { id: session.ticketId },
    });

    await installTrigger(
      trigger,
      `CREATE TRIGGER ${trigger} BEFORE INSERT ON "AuditLog"
       FOR EACH ROW WHEN (NEW.action = 'MESSAGE_CREATED')
       EXECUTE FUNCTION ${FAIL_FN}()`
    );
    try {
      const res = await reply(session.ticketId, session.sessionToken, {
        body: "audit will fail",
      });
      expect(res.status).toBe(500);
    } finally {
      await dropTrigger(trigger, "AuditLog");
    }

    expect(
      await prisma.message.count({
        where: { ticketId: session.ticketId, body: "audit will fail" },
      })
    ).toBe(0);
    const after = await prisma.ticket.findUniqueOrThrow({
      where: { id: session.ticketId },
    });
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
    expect(
      await prisma.auditLog.count({
        where: { targetId: session.ticketId, action: "MESSAGE_CREATED" },
      })
    ).toBe(0);
  });

  it("rolls back the whole transaction when the ticket update fails", async () => {
    const session = await createPortalSession();
    const trigger = "p6c_fail_ticket";

    await installTrigger(
      trigger,
      `CREATE TRIGGER ${trigger} BEFORE UPDATE ON "Ticket"
       FOR EACH ROW WHEN (NEW.id = '${session.ticketId}')
       EXECUTE FUNCTION ${FAIL_FN}()`
    );
    try {
      const res = await reply(session.ticketId, session.sessionToken, {
        body: "ticket update will fail",
      });
      expect(res.status).toBe(500);
    } finally {
      await dropTrigger(trigger, "Ticket");
    }

    expect(
      await prisma.message.count({
        where: { ticketId: session.ticketId, body: "ticket update will fail" },
      })
    ).toBe(0);
    expect(
      await prisma.auditLog.count({
        where: { targetId: session.ticketId, action: "MESSAGE_CREATED" },
      })
    ).toBe(0);
    const ticket = await prisma.ticket.findUniqueOrThrow({
      where: { id: session.ticketId },
    });
    expect(ticket.status).toBe("OPEN");
    expect(ticket.priority).toBe("MEDIUM");
  });

  it("rolls back the whole transaction when message creation fails", async () => {
    const session = await createPortalSession();
    const trigger = "p6c_fail_msg";

    await installTrigger(
      trigger,
      `CREATE TRIGGER ${trigger} BEFORE INSERT ON "Message"
       FOR EACH ROW WHEN (NEW."ticketId" = '${session.ticketId}')
       EXECUTE FUNCTION ${FAIL_FN}()`
    );
    try {
      const res = await reply(session.ticketId, session.sessionToken, {
        body: "message create will fail",
      });
      expect(res.status).toBe(500);
    } finally {
      await dropTrigger(trigger, "Message");
    }

    expect(
      await prisma.message.count({
        where: { ticketId: session.ticketId, body: "message create will fail" },
      })
    ).toBe(0);
    expect(
      await prisma.auditLog.count({
        where: { targetId: session.ticketId, action: "MESSAGE_CREATED" },
      })
    ).toBe(0);
  });
});
