import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import request from "supertest";
import type { Express } from "express";
import type { Agent } from "supertest";
import { prisma } from "../../src/lib/prisma";
import { hashPassword } from "../../src/lib/passwords";
import { createTestApp, uniqueClientIp } from "../helpers/app";
import {
  trackCreatedUser,
  trackCreatedBusiness,
  cleanupTrackedRecords,
  disconnectPrisma,
} from "../helpers/db";

const ALLOWED_ORIGIN = "http://localhost:5173";
const FAIL_FN = "resolvex_inject_failure_staff";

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

function send(agent: Agent, method: "get" | "post" | "patch", path: string, body?: unknown) {
  let req = agent[method](path).set("X-Forwarded-For", uniqueClientIp());
  if (method !== "get") req = req.set("Origin", ALLOWED_ORIGIN);
  return body === undefined ? req : req.send(body as object);
}

interface StaffWorkspace {
  agent: Agent;
  businessId: string;
  ownerUserId: string;
}

async function registerOwner(): Promise<StaffWorkspace> {
  const agent = request.agent(app);
  const res = await send(agent, "post", "/api/v1/auth/register", {
    businessName: `Ticket Msgs ${suffix()}`,
    ownerName: "Msg Owner",
    email: `owner-${suffix()}@resolvex.test`,
    password: "password123",
  });
  expect(res.status).toBe(201);
  trackCreatedUser(res.body.user.id);
  trackCreatedBusiness(res.body.business.id);
  return {
    agent,
    businessId: res.body.business.id as string,
    ownerUserId: res.body.user.id as string,
  };
}

/** Creates an AGENT member in the workspace and returns a logged-in agent. */
async function createAgent(workspace: StaffWorkspace): Promise<Agent> {
  const email = `agent-${suffix()}@resolvex.test`;
  const user = await prisma.user.create({
    data: {
      email,
      name: "Workspace Agent",
      passwordHash: await hashPassword("password123"),
      status: "ACTIVE",
    },
  });
  trackCreatedUser(user.id);
  await prisma.membership.create({
    data: {
      businessId: workspace.businessId,
      userId: user.id,
      role: "AGENT",
      status: "ACTIVE",
    },
  });

  const agent = request.agent(app);
  const login = await agent
    .post("/api/v1/auth/login")
    .set("Origin", ALLOWED_ORIGIN)
    .set("X-Forwarded-For", uniqueClientIp())
    .send({ email, password: "password123" });
  expect(login.status).toBe(200);
  return agent;
}

interface TestTicket {
  ticketId: string;
  customerId: string;
  reference: string;
}

async function createTicket(
  workspace: StaffWorkspace,
  overrides: Record<string, unknown> = {}
): Promise<TestTicket> {
  const customer = await prisma.customer.create({
    data: {
      businessId: workspace.businessId,
      name: `Customer ${suffix()}`,
      email: `cust-${suffix()}@example.com`,
    },
  });
  const reference = `RX-T${suffix()}${Math.floor(Math.random() * 1000)}`;
  const ticket = await prisma.ticket.create({
    data: {
      businessId: workspace.businessId,
      customerId: customer.id,
      reference,
      subject: "Message test ticket",
      description: "ticket description",
      status: "OPEN",
      priority: "MEDIUM",
      ...overrides,
    },
  });
  return { ticketId: ticket.id, customerId: customer.id, reference };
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

function messagesPath(ticketId: string, query = ""): string {
  return `/api/v1/tickets/${ticketId}/messages${query}`;
}

function staffGet(agent: Agent, path: string) {
  return agent.get(path).set("X-Forwarded-For", uniqueClientIp());
}

function staffPost(agent: Agent, path: string, body: unknown) {
  return send(agent, "post", path, body);
}

async function installTrigger(name: string, sql: string): Promise<void> {
  await prisma.$executeRawUnsafe(sql);
}

async function dropTrigger(name: string, table: string): Promise<void> {
  await prisma
    .$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${name} ON "${table}"`)
    .catch(() => undefined);
}

describe("staff conversation reads", () => {
  it("returns public messages oldest-first with the exact DTO and no InternalNotes", async () => {
    const ws = await registerOwner();
    const ticket = await createTicket(ws);
    const base = new Date("2026-04-01T00:00:00.000Z");

    const m1 = await addMessage(ticket.ticketId, {
      senderType: "CUSTOMER",
      customerId: ticket.customerId,
      body: "customer first",
      createdAt: new Date(base.getTime()),
    });
    const m2 = await addMessage(ticket.ticketId, {
      senderType: "STAFF",
      userId: ws.ownerUserId,
      body: "staff reply",
      createdAt: new Date(base.getTime() + 1000),
    });
    const m3 = await addMessage(ticket.ticketId, {
      senderType: "CUSTOMER",
      customerId: ticket.customerId,
      body: "customer second",
      createdAt: new Date(base.getTime() + 2000),
    });

    await prisma.internalNote.create({
      data: {
        businessId: ws.businessId,
        ticketId: ticket.ticketId,
        authorUserId: ws.ownerUserId,
        body: "private internal note",
      },
    });

    const res = await staffGet(ws.agent, messagesPath(ticket.ticketId));
    expect(res.status).toBe(200);
    expect(res.body.messages.map((m: { id: string }) => m.id)).toEqual([
      m1.id,
      m2.id,
      m3.id,
    ]);

    for (const message of res.body.messages) {
      expect(Object.keys(message).sort()).toEqual(
        ["body", "createdAt", "id", "senderType"].sort()
      );
    }
    expect(res.body.pagination).toEqual({ nextCursor: null, hasMore: false });

    const json = JSON.stringify(res.body);
    for (const forbidden of [
      "customerId",
      "userId",
      "ticketId",
      "businessId",
      "private internal note",
      ticket.customerId,
      ws.ownerUserId,
      ws.businessId,
    ]) {
      expect(json).not.toContain(forbidden);
    }
  });

  it("returns an empty page for a ticket with no messages", async () => {
    const ws = await registerOwner();
    const ticket = await createTicket(ws);
    const res = await staffGet(ws.agent, messagesPath(ticket.ticketId));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      messages: [],
      pagination: { nextCursor: null, hasMore: false },
    });
  });

  it("requires staff authentication", async () => {
    const ws = await registerOwner();
    const ticket = await createTicket(ws);
    const res = await request(app)
      .get(messagesPath(ticket.ticketId))
      .set("X-Forwarded-For", uniqueClientIp());
    expect(res.status).toBe(401);
  });

  it("returns 404 for a ticket in another business", async () => {
    const a = await registerOwner();
    const b = await registerOwner();
    const ticketB = await createTicket(b);

    const res = await staffGet(a.agent, messagesPath(ticketB.ticketId));
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("TICKET_NOT_FOUND");

    const post = await staffPost(a.agent, messagesPath(ticketB.ticketId), {
      body: "cross tenant",
    });
    expect(post.status).toBe(404);
  });

  it("rejects invalid limit, cursor, and unknown query params", async () => {
    const ws = await registerOwner();
    const ticket = await createTicket(ws);

    for (const query of ["?limit=0", "?limit=51", "?limit=abc", "?limit=1.5"]) {
      const res = await staffGet(ws.agent, messagesPath(ticket.ticketId, query));
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_ERROR");
    }

    const unknown = await staffGet(
      ws.agent,
      messagesPath(ticket.ticketId, "?foo=bar")
    );
    expect(unknown.status).toBe(400);

    const badCursor = await staffGet(
      ws.agent,
      messagesPath(
        ticket.ticketId,
        `?cursor=${encodeURIComponent("not-a-cursor!!!")}`
      )
    );
    expect(badCursor.status).toBe(400);
    expect(badCursor.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("honors limit boundaries", async () => {
    const ws = await registerOwner();
    const ticket = await createTicket(ws);
    const base = Date.now();
    for (let i = 0; i < 3; i += 1) {
      await addMessage(ticket.ticketId, {
        senderType: "CUSTOMER",
        customerId: ticket.customerId,
        body: `m${i}`,
        createdAt: new Date(base + i * 1000),
      });
    }

    const one = await staffGet(ws.agent, messagesPath(ticket.ticketId, "?limit=1"));
    expect(one.status).toBe(200);
    expect(one.body.messages).toHaveLength(1);
    expect(one.body.pagination.hasMore).toBe(true);

    const fifty = await staffGet(ws.agent, messagesPath(ticket.ticketId, "?limit=50"));
    expect(fifty.status).toBe(200);
    expect(fifty.body.messages).toHaveLength(3);
    expect(fifty.body.pagination.hasMore).toBe(false);
  });

  it("paginates with cursor across pages including equal timestamps", async () => {
    const ws = await registerOwner();
    const ticket = await createTicket(ws);

    const base = new Date("2026-05-01T00:00:00.000Z").getTime();
    const created: { id: string }[] = [];
    // 30 spaced messages + 3 sharing one timestamp to exercise the id tiebreak.
    for (let i = 0; i < 30; i += 1) {
      created.push(
        await addMessage(ticket.ticketId, {
          senderType: i % 2 === 0 ? "CUSTOMER" : "STAFF",
          customerId: i % 2 === 0 ? ticket.customerId : undefined,
          userId: i % 2 === 0 ? undefined : ws.ownerUserId,
          body: `msg ${i}`,
          createdAt: new Date(base + i * 1000),
        })
      );
    }
    const tieInstant = new Date(base + 30 * 1000);
    for (let i = 0; i < 3; i += 1) {
      created.push(
        await addMessage(ticket.ticketId, {
          senderType: "CUSTOMER",
          customerId: ticket.customerId,
          body: `tie ${i}`,
          createdAt: tieInstant,
        })
      );
    }
    // Expected order: 30 spaced messages by createdAt, then the 3 ties by id asc.
    const expectedIds = [
      ...created.slice(0, 30).map((m) => m.id),
      ...created.slice(30).map((m) => m.id).sort(),
    ];

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const query = cursor
        ? `?limit=10&cursor=${encodeURIComponent(cursor)}`
        : "?limit=10";
      const res = await staffGet(ws.agent, messagesPath(ticket.ticketId, query));
      expect(res.status).toBe(200);
      seen.push(...res.body.messages.map((m: { id: string }) => m.id));
      cursor = res.body.pagination.nextCursor;
      pages += 1;
      if (pages > 10) throw new Error("pagination did not terminate");
    } while (cursor);

    expect(seen).toEqual(expectedIds);
    expect(new Set(seen).size).toBe(33);
  });
});

describe("staff public replies", () => {
  it("OWNER can reply with correct sender identity, audit, and updatedAt bump", async () => {
    const ws = await registerOwner();
    const ticket = await createTicket(ws);
    const before = await prisma.ticket.findUniqueOrThrow({
      where: { id: ticket.ticketId },
    });
    await new Promise((resolve) => setTimeout(resolve, 5));

    const res = await staffPost(ws.agent, messagesPath(ticket.ticketId), {
      body: "  staff reply body  ",
    });
    expect(res.status).toBe(201);

    const dto = res.body.message;
    expect(Object.keys(dto).sort()).toEqual(
      ["body", "createdAt", "id", "senderType"].sort()
    );
    expect(dto.senderType).toBe("STAFF");
    expect(dto.body).toBe("staff reply body");

    const json = JSON.stringify(res.body);
    for (const forbidden of [
      "userId",
      "customerId",
      "ticketId",
      "businessId",
      ws.ownerUserId,
      ticket.customerId,
      ws.businessId,
    ]) {
      expect(json).not.toContain(forbidden);
    }

    const message = await prisma.message.findUniqueOrThrow({
      where: { id: dto.id },
    });
    expect(message.senderType).toBe("STAFF");
    expect(message.userId).toBe(ws.ownerUserId);
    expect(message.customerId).toBeNull();
    expect(message.ticketId).toBe(ticket.ticketId);

    const after = await prisma.ticket.findUniqueOrThrow({
      where: { id: ticket.ticketId },
    });
    expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
    expect(after.status).toBe(before.status);
    expect(after.priority).toBe(before.priority);
    expect(after.assigneeId).toBe(before.assigneeId);

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { targetId: ticket.ticketId, action: "MESSAGE_CREATED" },
    });
    expect(audit.actorUserId).toBe(ws.ownerUserId);
    expect(audit.actorCustomerId).toBeNull();
    expect(audit.targetType).toBe("TICKET");
    expect(audit.metadata).toEqual({
      messageId: message.id,
      senderType: "STAFF",
    });
  });

  it("AGENT can reply", async () => {
    const ws = await registerOwner();
    const agent = await createAgent(ws);
    const ticket = await createTicket(ws);

    const res = await staffPost(agent, messagesPath(ticket.ticketId), {
      body: "agent reply",
    });
    expect(res.status).toBe(201);
    expect(res.body.message.senderType).toBe("STAFF");

    const message = await prisma.message.findUniqueOrThrow({
      where: { id: res.body.message.id },
    });
    expect(message.userId).not.toBe(ws.ownerUserId);
    expect(message.userId).toBeTruthy();
  });

  it("validates the reply body strictly", async () => {
    const ws = await registerOwner();
    const ticket = await createTicket(ws);

    const cases: unknown[] = [
      {},
      { body: "" },
      { body: "   \n\t " },
      { body: "x".repeat(10001) },
      { body: "hi", senderType: "CUSTOMER" },
      { body: "hi", customerId: "x" },
      { body: "hi", userId: "x" },
      { body: "hi", ticketId: "x" },
      { body: "hi", extra: 1 },
    ];
    for (const payload of cases) {
      const res = await staffPost(ws.agent, messagesPath(ticket.ticketId), payload);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_ERROR");
    }
    expect(
      await prisma.message.count({
        where: { ticketId: ticket.ticketId, NOT: { body: "ticket description" } },
      })
    ).toBe(0);
  });

  it("requires authentication", async () => {
    const ws = await registerOwner();
    const ticket = await createTicket(ws);
    const res = await request(app)
      .post(messagesPath(ticket.ticketId))
      .set("Origin", ALLOWED_ORIGIN)
      .set("X-Forwarded-For", uniqueClientIp())
      .send({ body: "hi" });
    expect(res.status).toBe(401);
  });

  it("allows replies on RESOLVED tickets without changing status", async () => {
    const ws = await registerOwner();
    const ticket = await createTicket(ws, { status: "RESOLVED", priority: "URGENT" });

    const res = await staffPost(ws.agent, messagesPath(ticket.ticketId), {
      body: "reply on resolved",
    });
    expect(res.status).toBe(201);

    const updated = await prisma.ticket.findUniqueOrThrow({
      where: { id: ticket.ticketId },
    });
    expect(updated.status).toBe("RESOLVED");
    expect(updated.priority).toBe("URGENT");
  });

  it("creates one message per POST with no idempotency", async () => {
    const ws = await registerOwner();
    const ticket = await createTicket(ws);
    const body = { body: "same staff reply" };

    const first = await staffPost(ws.agent, messagesPath(ticket.ticketId), body);
    const second = await staffPost(ws.agent, messagesPath(ticket.ticketId), body);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(first.body.message.id).not.toBe(second.body.message.id);
  });

  it("does not create or modify InternalNote records", async () => {
    const ws = await registerOwner();
    const ticket = await createTicket(ws);
    const notesBefore = await prisma.internalNote.count({
      where: { ticketId: ticket.ticketId },
    });

    const res = await staffPost(ws.agent, messagesPath(ticket.ticketId), {
      body: "public staff reply",
    });
    expect(res.status).toBe(201);

    expect(
      await prisma.internalNote.count({ where: { ticketId: ticket.ticketId } })
    ).toBe(notesBefore);
  });

  it("rate limits staff replies via the shared ticket limiter", async () => {
    const ws = await registerOwner();
    const ticket = await createTicket(ws);
    const ip = uniqueClientIp();

    // ticketLimiter is 60/15min/IP, shared across staff ticket mutations.
    for (let i = 0; i < 60; i += 1) {
      const res = await ws.agent
        .post(messagesPath(ticket.ticketId))
        .set("Origin", ALLOWED_ORIGIN)
        .set("X-Forwarded-For", ip)
        .send({ body: `reply ${i}` });
      expect(res.status).toBe(201);
    }
    const limited = await ws.agent
      .post(messagesPath(ticket.ticketId))
      .set("Origin", ALLOWED_ORIGIN)
      .set("X-Forwarded-For", ip)
      .send({ body: "one too many" });
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe("RATE_LIMITED");
  });

  it("rolls back when audit creation fails", async () => {
    const ws = await registerOwner();
    const ticket = await createTicket(ws);
    const trigger = "p6c3_fail_audit";
    const before = await prisma.ticket.findUniqueOrThrow({
      where: { id: ticket.ticketId },
    });

    await installTrigger(
      trigger,
      `CREATE TRIGGER ${trigger} BEFORE INSERT ON "AuditLog"
       FOR EACH ROW WHEN (NEW.action = 'MESSAGE_CREATED')
       EXECUTE FUNCTION ${FAIL_FN}()`
    );
    try {
      const res = await staffPost(ws.agent, messagesPath(ticket.ticketId), {
        body: "audit fails",
      });
      expect(res.status).toBe(500);
    } finally {
      await dropTrigger(trigger, "AuditLog");
    }

    expect(
      await prisma.message.count({
        where: { ticketId: ticket.ticketId, body: "audit fails" },
      })
    ).toBe(0);
    const after = await prisma.ticket.findUniqueOrThrow({
      where: { id: ticket.ticketId },
    });
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
    expect(
      await prisma.auditLog.count({
        where: { targetId: ticket.ticketId, action: "MESSAGE_CREATED" },
      })
    ).toBe(0);
  });

  it("rolls back when the ticket update fails", async () => {
    const ws = await registerOwner();
    const ticket = await createTicket(ws);
    const trigger = "p6c3_fail_ticket";

    await installTrigger(
      trigger,
      `CREATE TRIGGER ${trigger} BEFORE UPDATE ON "Ticket"
       FOR EACH ROW WHEN (NEW.id = '${ticket.ticketId}')
       EXECUTE FUNCTION ${FAIL_FN}()`
    );
    try {
      const res = await staffPost(ws.agent, messagesPath(ticket.ticketId), {
        body: "ticket update fails",
      });
      expect(res.status).toBe(500);
    } finally {
      await dropTrigger(trigger, "Ticket");
    }

    expect(
      await prisma.message.count({
        where: { ticketId: ticket.ticketId, body: "ticket update fails" },
      })
    ).toBe(0);
    expect(
      await prisma.auditLog.count({
        where: { targetId: ticket.ticketId, action: "MESSAGE_CREATED" },
      })
    ).toBe(0);
  });

  it("rolls back when message creation fails", async () => {
    const ws = await registerOwner();
    const ticket = await createTicket(ws);
    const trigger = "p6c3_fail_msg";

    await installTrigger(
      trigger,
      `CREATE TRIGGER ${trigger} BEFORE INSERT ON "Message"
       FOR EACH ROW WHEN (NEW."ticketId" = '${ticket.ticketId}')
       EXECUTE FUNCTION ${FAIL_FN}()`
    );
    try {
      const res = await staffPost(ws.agent, messagesPath(ticket.ticketId), {
        body: "message create fails",
      });
      expect(res.status).toBe(500);
    } finally {
      await dropTrigger(trigger, "Message");
    }

    expect(
      await prisma.message.count({
        where: { ticketId: ticket.ticketId, body: "message create fails" },
      })
    ).toBe(0);
    expect(
      await prisma.auditLog.count({
        where: { targetId: ticket.ticketId, action: "MESSAGE_CREATED" },
      })
    ).toBe(0);
  });
});
