import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import request from "supertest";
import type { Express } from "express";
import type { Agent } from "supertest";
import { prisma } from "../../src/lib/prisma";
import {
  deleteExpiredNotificationBatch,
  runNotificationRetentionSweepOnce,
  NOTIFICATION_RETENTION_LOCK_KEY,
} from "../../src/modules/notifications/retention-sweeper";
import { createTestApp, uniqueClientIp } from "../helpers/app";
import {
  trackCreatedUser,
  trackCreatedBusiness,
  cleanupTrackedRecords,
  disconnectPrisma,
} from "../helpers/db";

/**
 * Phase 7A S2d — staff notification read APIs & retention tests.
 * Real PostgreSQL + real HTTP auth sessions. Timestamp fixtures for
 * retention use SQL now()±interval only.
 */

const ALLOWED_ORIGIN = "http://localhost:5173";
const suffix = () => Math.random().toString(36).slice(2, 10);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let app: Express;

beforeAll(() => {
  app = createTestApp();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupTrackedRecords();
});

afterAll(async () => {
  await disconnectPrisma();
});

function send(
  agent: Agent,
  method: "get" | "post" | "patch" | "delete",
  path: string,
  body?: unknown
) {
  let req = agent[method](path).set("X-Forwarded-For", uniqueClientIp());
  if (method !== "get" && method !== "delete") {
    req = req.set("Origin", ALLOWED_ORIGIN);
  }
  return body === undefined ? req : req.send(body as object);
}

async function registerOwner(overrides: Record<string, unknown> = {}) {
  const agent = request.agent(app);
  const res = await send(agent, "post", "/api/v1/auth/register", {
    businessName: `Notif ${suffix()}`,
    ownerName: "Notif Owner",
    email: `owner-${suffix()}@resolvex.test`,
    password: "password123",
    ...overrides,
  });
  expect(res.status).toBe(201);
  trackCreatedUser(res.body.user.id);
  trackCreatedBusiness(res.body.business.id);
  return { agent, userId: res.body.user.id as string, businessId: res.body.business.id as string };
}

async function inviteAgent(ownerAgent: Agent) {
  const email = `agent-${suffix()}@resolvex.test`;
  const invite = await send(ownerAgent, "post", "/api/v1/team/invitations", { email });
  expect(invite.status).toBe(201);
  const token = new URL(invite.body.invitationUrl as string).searchParams.get("token")!;
  const agent = request.agent(app);
  const accepted = await send(agent, "post", "/api/v1/team/invitations/accept", {
    mode: "signup",
    token,
    name: "Notif Agent",
    password: "password123",
  });
  expect(accepted.status).toBe(200);
  trackCreatedUser(accepted.body.user.id);
  return { agent, userId: accepted.body.user.id as string };
}

// ---------------------------------------------------------------------------
// Notification fixtures — each notification needs its own outbox event
// (@@unique([ticketId, seq])) and ticket.
// ---------------------------------------------------------------------------

const ticketSeq = new Map<string, number>();

async function seedTicket(businessId: string) {
  const customer = await prisma.customer.create({
    data: {
      businessId,
      name: `Cust ${suffix()}`,
      email: `cust-${suffix()}@example.test`,
    },
  });
  return prisma.ticket.create({
    data: {
      businessId,
      customerId: customer.id,
      reference: `RX-N-${suffix()}`,
      subject: "Notif test",
      description: "Notif test",
    },
  });
}

async function seedNotification(opts: {
  businessId: string;
  userId: string;
  ticketId?: string;
  read?: boolean;
  age?: string; // SQL interval text, e.g. "2 hours", "91 days"
}) {
  const ticketId =
    opts.ticketId ??
    (await seedTicket(opts.businessId)).id;
  const seq = (ticketSeq.get(ticketId) ?? 0) + 1;
  ticketSeq.set(ticketId, seq);

  const event = await prisma.notificationOutboxEvent.create({
    data: {
      businessId: opts.businessId,
      ticketId,
      type: "TICKET_CREATED",
      seq,
      payload: {},
      status: "DONE",
    },
  });
  const n = await prisma.notification.create({
    data: {
      businessId: opts.businessId,
      userId: opts.userId,
      ticketId,
      type: "TICKET_CREATED",
      eventId: event.id,
      readAt: opts.read ? new Date() : null,
    },
  });
  if (opts.age) {
    // Backdate in the SAME clock domain Prisma writes createdAt: Prisma
    // serializes @default(now()) client-side as UTC digits, while SQL
    // now() yields session-TimeZone (IST) wall digits. now() AT TIME
    // ZONE 'UTC' produces the UTC wall — mixing domains would corrupt
    // ordering/pagination assertions.
    await prisma.$executeRaw`
      UPDATE "Notification"
      SET "createdAt" = (now() AT TIME ZONE 'UTC')::timestamp - (${opts.age})::interval
      WHERE "id" = ${n.id}`;
  }
  return n;
}

async function setBusinessState(
  businessId: string,
  patch: { isActive?: boolean; lifecycleState?: "ACTIVE" | "DELETING" | "DELETED" }
) {
  return prisma.business.update({ where: { id: businessId }, data: patch });
}

/**
 * O1 domain check: readAt must be stored as UTC wall digits (same domain
 * as Prisma-written createdAt) AND chronologically >= createdAt. The
 * ±10s window around (now() AT TIME ZONE 'UTC') discriminates domains —
 * session-TZ (IST) digits would land ~5.5h outside the window. All
 * comparisons happen inside PostgreSQL on raw timestamp values.
 */
async function readAtInUtcDomain(notificationId: string): Promise<boolean> {
  const rows = await prisma.$queryRaw<[{ ok: boolean }]>`
    SELECT (
      n."readAt" IS NOT NULL
      AND n."readAt" >= (now() AT TIME ZONE 'UTC') - interval '10 seconds'
      AND n."readAt" <= (now() AT TIME ZONE 'UTC') + interval '10 seconds'
      AND n."readAt" >= n."createdAt"
    ) AS ok
    FROM "Notification" n
    WHERE n."id" = ${notificationId}`;
  return rows[0]?.ok === true;
}

// ---------------------------------------------------------------------------
// Authorization
// ---------------------------------------------------------------------------

describe("authorization", () => {
  it("returns 401 without a session on all endpoints", async () => {
    const anon = request.agent(app);
    expect((await send(anon, "get", "/api/v1/notifications")).status).toBe(401);
    expect((await send(anon, "get", "/api/v1/notifications/unread-count")).status).toBe(401);
    expect((await send(anon, "patch", "/api/v1/notifications/x/read")).status).toBe(401);
    expect((await send(anon, "post", "/api/v1/notifications/read-all")).status).toBe(401);
  });

  it("OWNER and AGENT can list notifications", async () => {
    const owner = await registerOwner();
    await seedNotification({ businessId: owner.businessId, userId: owner.userId });

    const list = await send(owner.agent, "get", "/api/v1/notifications");
    expect(list.status).toBe(200);
    expect(list.body.notifications).toHaveLength(1);

    const agent = await inviteAgent(owner.agent);
    const agentList = await send(agent.agent, "get", "/api/v1/notifications");
    expect(agentList.status).toBe(200);
    expect(agentList.body.notifications).toHaveLength(0);
  });

  it("denies DEACTIVATED membership", async () => {
    const owner = await registerOwner();
    const membership = await prisma.membership.findUniqueOrThrow({
      where: { businessId_userId: { businessId: owner.businessId, userId: owner.userId } },
    });
    await prisma.membership.update({
      where: { id: membership.id },
      data: { status: "DEACTIVATED" },
    });
    const res = await send(owner.agent, "get", "/api/v1/notifications");
    expect(res.status).toBe(403);
  });

  it("denies inactive business and non-ACTIVE lifecycle", async () => {
    const owner = await registerOwner();
    await setBusinessState(owner.businessId, { isActive: false });
    expect((await send(owner.agent, "get", "/api/v1/notifications")).status).toBe(403);

    const owner2 = await registerOwner();
    await setBusinessState(owner2.businessId, { lifecycleState: "DELETING" });
    const res = await send(owner2.agent, "get", "/api/v1/notifications/unread-count");
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("BUSINESS_INACTIVE");
  });

  it("isolates cross-business and cross-user notification IDs (404)", async () => {
    const ownerA = await registerOwner();
    const ownerB = await registerOwner();
    const nA = await seedNotification({ businessId: ownerA.businessId, userId: ownerA.userId });

    // Owner B cannot see or mutate A's notification.
    const listB = await send(ownerB.agent, "get", "/api/v1/notifications");
    expect(listB.body.notifications).toHaveLength(0);
    const patchB = await send(ownerB.agent, "patch", `/api/v1/notifications/${nA.id}/read`);
    expect(patchB.status).toBe(404);

    // Same business, different user (agent) — owner's id is invisible to agent.
    const agent = await inviteAgent(ownerA.agent);
    const patchAgent = await send(agent.agent, "patch", `/api/v1/notifications/${nA.id}/read`);
    expect(patchAgent.status).toBe(404);

    // Nonexistent id.
    const patchNone = await send(ownerA.agent, "patch", "/api/v1/notifications/nope/read");
    expect(patchNone.status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// Feed: ordering, pagination, filtering
// ---------------------------------------------------------------------------

describe("notification feed", () => {
  it("returns newest-first with stable keyset pagination", async () => {
    const owner = await registerOwner();
    const ticket = await seedTicket(owner.businessId);
    const created: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const n = await seedNotification({
        businessId: owner.businessId,
        userId: owner.userId,
        ticketId: ticket.id,
        age: `${i + 1} hours`,
      });
      created.push(n.id);
    }
    // created[0] is oldest (5h... wait: i=0 → 1 hour = newest).
    // age "1 hour" is newest, "5 hours" oldest → expected order newest→oldest:
    const expected = [created[0], created[1], created[2], created[3], created[4]];

    const p1 = await send(owner.agent, "get", "/api/v1/notifications?limit=2");
    expect(p1.status).toBe(200);
    expect(p1.body.notifications.map((n: { id: string }) => n.id)).toEqual(expected.slice(0, 2));
    expect(p1.body.pagination.hasMore).toBe(true);
    expect(p1.body.pagination.nextCursor).toBeTruthy();

    const p2 = await send(
      owner.agent,
      "get",
      `/api/v1/notifications?limit=2&cursor=${encodeURIComponent(p1.body.pagination.nextCursor)}`
    );
    expect(p2.body.notifications.map((n: { id: string }) => n.id)).toEqual(expected.slice(2, 4));
    expect(p2.body.pagination.hasMore).toBe(true);

    const p3 = await send(
      owner.agent,
      "get",
      `/api/v1/notifications?limit=2&cursor=${encodeURIComponent(p2.body.pagination.nextCursor)}`
    );
    expect(p3.body.notifications.map((n: { id: string }) => n.id)).toEqual(expected.slice(4));
    expect(p3.body.pagination.hasMore).toBe(false);
    expect(p3.body.pagination.nextCursor).toBeNull();
  });

  it("stays stable when new notifications arrive between page requests", async () => {
    const owner = await registerOwner();
    const ticket = await seedTicket(owner.businessId);
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      ids.push(
        (await seedNotification({ businessId: owner.businessId, userId: owner.userId, ticketId: ticket.id, age: `${i + 1} hours` })).id
      );
    }
    const p1 = await send(owner.agent, "get", "/api/v1/notifications?limit=2");
    const page1Ids = p1.body.notifications.map((n: { id: string }) => n.id);

    // New notification arrives AFTER page 1 was fetched.
    const fresh = await seedNotification({ businessId: owner.businessId, userId: owner.userId, ticketId: ticket.id });

    const p2 = await send(
      owner.agent,
      "get",
      `/api/v1/notifications?limit=2&cursor=${encodeURIComponent(p1.body.pagination.nextCursor)}`
    );
    const page2Ids = p2.body.notifications.map((n: { id: string }) => n.id);
    // Page 2 continues exactly where page 1 ended — no dup, no skip.
    expect([...page1Ids, ...page2Ids]).toEqual([ids[0], ids[1], ids[2]]);
    expect(page2Ids).not.toContain(fresh.id);
  });

  it("rejects malformed cursors and invalid limits with 400", async () => {
    const owner = await registerOwner();
    for (const cursor of ["!!!not-base64!!!", Buffer.from("{}").toString("base64url"), Buffer.from('{"createdAt":"nope","id":"x"}').toString("base64url")]) {
      const res = await send(owner.agent, "get", `/api/v1/notifications?cursor=${encodeURIComponent(cursor)}`);
      expect(res.status).toBe(400);
    }
    expect((await send(owner.agent, "get", "/api/v1/notifications?limit=0")).status).toBe(400);
    expect((await send(owner.agent, "get", "/api/v1/notifications?limit=51")).status).toBe(400);
    expect((await send(owner.agent, "get", "/api/v1/notifications?bogus=1")).status).toBe(400);
  });

  it("defaults to 20 and caps at 50; unread filter returns only unread", async () => {
    const owner = await registerOwner();
    const ticket = await seedTicket(owner.businessId);
    for (let i = 0; i < 3; i += 1) {
      await seedNotification({ businessId: owner.businessId, userId: owner.userId, ticketId: ticket.id });
    }
    await seedNotification({ businessId: owner.businessId, userId: owner.userId, ticketId: ticket.id, read: true });

    const all = await send(owner.agent, "get", "/api/v1/notifications");
    expect(all.body.notifications).toHaveLength(4);

    const unread = await send(owner.agent, "get", "/api/v1/notifications?unread=true");
    expect(unread.body.notifications).toHaveLength(3);
    expect(unread.body.notifications.every((n: { readAt: string | null }) => n.readAt === null)).toBe(true);

    const readFiltered = await send(owner.agent, "get", "/api/v1/notifications?unread=false");
    expect(readFiltered.body.notifications).toHaveLength(1);
    expect(readFiltered.body.notifications[0].readAt).not.toBeNull();

    // DTO shape — exactly the five approved fields.
    const dto = all.body.notifications[0];
    expect(Object.keys(dto).sort()).toEqual(["createdAt", "id", "readAt", "ticketId", "type"]);
  });
});

// ---------------------------------------------------------------------------
// Unread count
// ---------------------------------------------------------------------------

describe("unread count", () => {
  it("counts only the caller's unread notifications in their business", async () => {
    const owner = await registerOwner();
    const agent = await inviteAgent(owner.agent);
    const ticket = await seedTicket(owner.businessId);
    await seedNotification({ businessId: owner.businessId, userId: owner.userId, ticketId: ticket.id });
    await seedNotification({ businessId: owner.businessId, userId: owner.userId, ticketId: ticket.id });
    await seedNotification({ businessId: owner.businessId, userId: agent.userId, ticketId: ticket.id });
    await seedNotification({ businessId: owner.businessId, userId: owner.userId, ticketId: ticket.id, read: true });

    const ownerCount = await send(owner.agent, "get", "/api/v1/notifications/unread-count");
    expect(ownerCount.body.unreadCount).toBe(2);
    const agentCount = await send(agent.agent, "get", "/api/v1/notifications/unread-count");
    expect(agentCount.body.unreadCount).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Mark one read
// ---------------------------------------------------------------------------

describe("mark one read", () => {
  it("sets readAt idempotently and preserves the original timestamp", async () => {
    const owner = await registerOwner();
    const n = await seedNotification({ businessId: owner.businessId, userId: owner.userId });

    const first = await send(owner.agent, "patch", `/api/v1/notifications/${n.id}/read`);
    expect(first.status).toBe(200);
    expect(first.body.notification.readAt).toBeTruthy();
    // O1: readAt stored in the same UTC wall-digit domain as createdAt.
    expect(await readAtInUtcDomain(n.id)).toBe(true);
    const firstReadAt = first.body.notification.readAt;

    await sleep(20);
    const second = await send(owner.agent, "patch", `/api/v1/notifications/${n.id}/read`);
    expect(second.status).toBe(200);
    expect(second.body.notification.readAt).toBe(firstReadAt);

    const count = await send(owner.agent, "get", "/api/v1/notifications/unread-count");
    expect(count.body.unreadCount).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Mark all read
// ---------------------------------------------------------------------------

describe("mark all read", () => {
  it("marks only currently-unread rows for the caller, atomically", async () => {
    const owner = await registerOwner();
    const agent = await inviteAgent(owner.agent);
    const ticket = await seedTicket(owner.businessId);
    const unreadIds: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      unreadIds.push(
        (await seedNotification({ businessId: owner.businessId, userId: owner.userId, ticketId: ticket.id })).id
      );
    }
    await seedNotification({ businessId: owner.businessId, userId: owner.userId, ticketId: ticket.id, read: true });
    await seedNotification({ businessId: owner.businessId, userId: agent.userId, ticketId: ticket.id });

    const res = await send(owner.agent, "post", "/api/v1/notifications/read-all");
    expect(res.status).toBe(200);
    expect(res.body.updated).toBe(2);

    // O1: every row the UPDATE touched carries UTC-domain readAt.
    for (const id of unreadIds) {
      expect(await readAtInUtcDomain(id)).toBe(true);
    }

    const ownerUnread = await send(owner.agent, "get", "/api/v1/notifications/unread-count");
    expect(ownerUnread.body.unreadCount).toBe(0);
    // Other user's notifications untouched.
    const agentUnread = await send(agent.agent, "get", "/api/v1/notifications/unread-count");
    expect(agentUnread.body.unreadCount).toBe(1);

    // Idempotent: second call updates nothing.
    const again = await send(owner.agent, "post", "/api/v1/notifications/read-all");
    expect(again.body.updated).toBe(0);
  });

  it("does not mark notifications inserted after the UPDATE snapshot", async () => {
    const owner = await registerOwner();
    const ticket = await seedTicket(owner.businessId);
    const seq = (ticketSeq.get(ticket.id) ?? 0) + 1;
    ticketSeq.set(ticket.id, seq);
    const event = await prisma.notificationOutboxEvent.create({
      data: {
        businessId: owner.businessId,
        ticketId: ticket.id,
        type: "TICKET_CREATED",
        seq,
        payload: {},
        status: "DONE",
      },
    });

    // txA inserts a notification and holds the transaction open.
    let releaseInsert!: () => void;
    let inserted!: () => void;
    const insertGate = new Promise<void>((r) => (releaseInsert = r));
    const insertedP = new Promise<void>((r) => (inserted = r));
    const pending = prisma.$transaction(async (tx) => {
      const n = await tx.notification.create({
        data: {
          businessId: owner.businessId,
          userId: owner.userId,
          ticketId: ticket.id,
          type: "TICKET_CREATED",
          eventId: event.id,
        },
      });
      inserted();
      await insertGate;
      return n;
    });
    await insertedP;

    // read-all runs while txA's row is uncommitted — invisible to it.
    const res = await send(owner.agent, "post", "/api/v1/notifications/read-all");
    expect(res.status).toBe(200);
    expect(res.body.updated).toBe(0);

    releaseInsert();
    const committed = await pending;

    const row = await prisma.notification.findUniqueOrThrow({ where: { id: committed.id } });
    expect(row.readAt).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Retention sweeper
// ---------------------------------------------------------------------------

describe("notification retention", () => {
  it("deletes only rows strictly older than 90 days", async () => {
    const owner = await registerOwner();
    const old = await seedNotification({ businessId: owner.businessId, userId: owner.userId, age: "91 days" });
    const boundary = await seedNotification({ businessId: owner.businessId, userId: owner.userId, age: "89 days 23 hours" });
    const recent = await seedNotification({ businessId: owner.businessId, userId: owner.userId, age: "30 days" });
    const fresh = await seedNotification({ businessId: owner.businessId, userId: owner.userId });

    await runNotificationRetentionSweepOnce();

    const remaining = await prisma.notification.findMany({
      where: { businessId: owner.businessId },
      select: { id: true },
    });
    const ids = remaining.map((r) => r.id);
    expect(ids).not.toContain(old.id);
    expect(ids).toEqual(expect.arrayContaining([boundary.id, recent.id, fresh.id]));
    expect(await prisma.notification.findUnique({ where: { id: old.id } })).toBeNull();
  });

  it("deletes Notification rows only — ticket, customer, event survive", async () => {
    const owner = await registerOwner();
    const n = await seedNotification({ businessId: owner.businessId, userId: owner.userId, age: "100 days" });
    const event = await prisma.notificationOutboxEvent.findFirstOrThrow({
      where: { notifications: { some: { id: n.id } } },
    });

    await runNotificationRetentionSweepOnce();

    expect(await prisma.notification.findUnique({ where: { id: n.id } })).toBeNull();
    expect(await prisma.notificationOutboxEvent.findUnique({ where: { id: event.id } })).not.toBeNull();
    expect(await prisma.ticket.findUnique({ where: { id: n.ticketId } })).not.toBeNull();
    expect(await prisma.business.findUnique({ where: { id: owner.businessId } })).not.toBeNull();
    expect(await prisma.user.findUnique({ where: { id: owner.userId } })).not.toBeNull();
  });

  it("respects batch size across repeated calls", async () => {
    const owner = await registerOwner();
    for (let i = 0; i < 5; i += 1) {
      await seedNotification({ businessId: owner.businessId, userId: owner.userId, age: "100 days" });
    }
    expect(await deleteExpiredNotificationBatch(2)).toBe(2);
    expect(await deleteExpiredNotificationBatch(2)).toBe(2);
    expect(await deleteExpiredNotificationBatch(2)).toBe(1);
    expect(await deleteExpiredNotificationBatch(2)).toBe(0);
  });

  it("is idempotent across repeated sweeps", async () => {
    const owner = await registerOwner();
    await seedNotification({ businessId: owner.businessId, userId: owner.userId, age: "100 days" });
    await seedNotification({ businessId: owner.businessId, userId: owner.userId });
    await runNotificationRetentionSweepOnce();
    await runNotificationRetentionSweepOnce();
    const remaining = await prisma.notification.count({ where: { businessId: owner.businessId } });
    expect(remaining).toBe(1);
  });

  it("skips the cycle while another sweeper holds the advisory lock", async () => {
    const owner = await registerOwner();
    const old = await seedNotification({ businessId: owner.businessId, userId: owner.userId, age: "100 days" });

    await prisma.$transaction(async (tx) => {
      // try-lock returns boolean (deserializable); held until commit.
      const lock = await tx.$queryRaw<[{ pg_try_advisory_xact_lock: boolean }]>
        `SELECT pg_try_advisory_xact_lock(${NOTIFICATION_RETENTION_LOCK_KEY}) AS "pg_try_advisory_xact_lock"`;
      expect(lock[0].pg_try_advisory_xact_lock).toBe(true);
      // Sweeper on another connection cannot acquire the try-lock → skips.
      await runNotificationRetentionSweepOnce();
      expect(await prisma.notification.findUnique({ where: { id: old.id } })).not.toBeNull();
    });

    // Lock released → next sweep deletes.
    await runNotificationRetentionSweepOnce();
    expect(await prisma.notification.findUnique({ where: { id: old.id } })).toBeNull();
  });

  it("recovers after a failed sweep cycle", async () => {
    const owner = await registerOwner();
    const old = await seedNotification({ businessId: owner.businessId, userId: owner.userId, age: "100 days" });

    const spy = vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(new Error("db down"));
    await expect(runNotificationRetentionSweepOnce()).resolves.toBeUndefined();
    spy.mockRestore();

    // Sweeper still functions on the next cycle.
    await runNotificationRetentionSweepOnce();
    expect(await prisma.notification.findUnique({ where: { id: old.id } })).toBeNull();
  });
});
