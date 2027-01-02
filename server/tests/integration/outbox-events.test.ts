import { describe, it, expect, afterEach, afterAll } from "vitest";
import { prisma } from "../../src/lib/prisma";
import {
  appendTicketOutboxEvent,
  nextTicketOutboxSeq,
} from "../../src/lib/outbox";
import { hashToken } from "../../src/lib/tokens";
import {
  createTicket,
  assignTicket,
  updateTicketStatus,
  updateTicketPriority,
  updateTicket,
  addTicketNote,
  createTicketMessage,
} from "../../src/modules/tickets/tickets.service";
import { submitPublicTicket } from "../../src/modules/public/public.service";
import {
  createCustomerMessage,
  exchangeCustomerAccessToken,
} from "../../src/modules/portal/portal.service";
import { getCustomerAuthContext } from "../../src/modules/customer-auth/customer-auth.service";
import type { CustomerAuthContext } from "../../src/modules/customer-auth/customer-auth.service";
import {
  trackCreatedUser,
  trackCreatedBusiness,
  cleanupTrackedRecords,
  disconnectPrisma,
} from "../helpers/db";

/**
 * Stage 7A S2a — transactional outbox writer tests.
 * Proves the five approved mutation paths persist exactly one durable
 * NotificationOutboxEvent inside the originating transaction, that
 * allocation/rollback/concurrency semantics hold, and that payloads carry
 * no secrets or content.
 */

const suffix = () => Math.random().toString(36).slice(2, 10);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterEach(async () => {
  await cleanupTrackedRecords();
});

afterAll(async () => {
  await disconnectPrisma();
});

async function createBusiness() {
  const business = await prisma.business.create({
    data: { name: `Outbox ${suffix()}`, slug: `outbox-${suffix()}` },
  });
  trackCreatedBusiness(business.id);
  return business;
}

async function createUser() {
  const user = await prisma.user.create({
    data: {
      email: `user-${suffix()}@resolvex.test`,
      name: "Outbox User",
      passwordHash: "not-a-real-hash",
    },
  });
  trackCreatedUser(user.id);
  return user;
}

async function createMembership(
  businessId: string,
  role: "OWNER" | "AGENT" = "AGENT",
  status: "ACTIVE" | "DEACTIVATED" = "ACTIVE"
) {
  const user = await createUser();
  return prisma.membership.create({
    data: { businessId, userId: user.id, role, status },
  });
}

async function createCustomer(businessId: string) {
  // S3c / D-B1: exchange requires a verified email — fixtures create the
  // customer already verified for their address.
  const email = `cust-${suffix()}@example.test`;
  return prisma.customer.create({
    data: {
      businessId,
      name: `Customer ${suffix()}`,
      email,
      emailVerifiedEmail: email,
      emailVerifiedAt: new Date(),
    },
  });
}

async function createRawTicket(
  businessId: string,
  customerId: string,
  overrides: Record<string, unknown> = {}
) {
  return prisma.ticket.create({
    data: {
      businessId,
      customerId,
      reference: `RX-T-${suffix()}`,
      subject: "Test subject",
      description: "Test description",
      ...overrides,
    },
  });
}

function eventsFor(ticketId: string) {
  return prisma.notificationOutboxEvent.findMany({
    where: { ticketId },
    orderBy: { seq: "asc" },
  });
}

function payloadOf(event: { payload: unknown }): Record<string, unknown> {
  return event.payload as Record<string, unknown>;
}

/**
 * Exchanges the one-time access URL returned by ticket creation for a real
 * customer session, then resolves the auth context — the same path a
 * customer takes. A ticket holds at most one access token, so tests must
 * reuse the URL disclosed at creation rather than minting another.
 */
async function customerAuthContext(
  accessUrl: string
): Promise<CustomerAuthContext> {
  const rawAccess = new URL(accessUrl).searchParams.get("token");
  if (!rawAccess) throw new Error("access URL has no token parameter");
  const { rawSessionToken } = await exchangeCustomerAccessToken(rawAccess);
  return getCustomerAuthContext(hashToken(rawSessionToken));
}

describe("outbox event creation — approved paths", () => {
  it("staff ticket creation emits exactly one TICKET_CREATED event", async () => {
    const business = await createBusiness();
    const owner = await createMembership(business.id, "OWNER");
    const agent = await createMembership(business.id, "AGENT");
    const customer = await createCustomer(business.id);

    const result = await createTicket(owner.userId, business.id, {
      customerId: customer.id,
      subject: "Staff created",
      description: "desc",
      assigneeId: agent.id,
    });

    const events = await eventsFor(result.ticket.ticketId);
    expect(events).toHaveLength(1);
    const ev = events[0];
    expect(ev.type).toBe("TICKET_CREATED");
    expect(ev.seq).toBe(1);
    expect(ev.businessId).toBe(business.id);
    expect(ev.ticketId).toBe(result.ticket.ticketId);
    expect(ev.status).toBe("PENDING");
    expect(payloadOf(ev)).toEqual({
      actorUserId: owner.userId,
      customerId: customer.id,
      assigneeMembershipId: agent.id,
    });
  });

  it("public submission emits exactly one TICKET_CREATED and no reply event", async () => {
    const business = await createBusiness();
    await createMembership(business.id, "OWNER");

    const result = await submitPublicTicket(business.id, `key-${suffix()}`, {
      name: "Public User",
      email: `pub-${suffix()}@example.test`,
      subject: "Public ticket",
      description: "public body",
    });
    if (result.duplicate) throw new Error("unexpected duplicate");

    // PublicTicketDto intentionally exposes no ticketId; resolve via the
    // unique public reference.
    const ticket = await prisma.ticket.findFirstOrThrow({
      where: { businessId: business.id, reference: result.ticket.reference },
    });

    const events = await eventsFor(ticket.id);
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe("TICKET_CREATED");
    expect(events[0].seq).toBe(1);
    expect(payloadOf(events[0])).toEqual({
      actorUserId: null,
      customerId: expect.any(String),
      assigneeMembershipId: null,
    });
  });

  it("customer reply emits CUSTOMER_MESSAGE_CREATED with the next seq", async () => {
    const business = await createBusiness();
    const owner = await createMembership(business.id, "OWNER");
    const customer = await createCustomer(business.id);

    const created = await createTicket(owner.userId, business.id, {
      customerId: customer.id,
      subject: "Reply target",
      description: "desc",
    });
    const ticketId = created.ticket.ticketId;

    const ctx = await customerAuthContext(created.access.url);
    const message = await createCustomerMessage(ctx, "customer reply body");

    const events = await eventsFor(ticketId);
    expect(events).toHaveLength(2);
    expect(events[0].type).toBe("TICKET_CREATED");
    expect(events[1].type).toBe("CUSTOMER_MESSAGE_CREATED");
    expect(events[1].seq).toBe(2);
    expect(payloadOf(events[1])).toEqual({
      customerId: customer.id,
      messageId: message.id,
    });
  });

  it("assignment, reassignment and unassignment emit ordered events", async () => {
    const business = await createBusiness();
    const owner = await createMembership(business.id, "OWNER");
    const agentA = await createMembership(business.id, "AGENT");
    const agentB = await createMembership(business.id, "AGENT");
    const customer = await createCustomer(business.id);

    const created = await createTicket(owner.userId, business.id, {
      customerId: customer.id,
      subject: "Assign me",
      description: "desc",
    });
    const ticketId = created.ticket.ticketId;

    await assignTicket(owner.userId, business.id, ticketId, {
      assigneeId: agentA.id,
    });
    await assignTicket(owner.userId, business.id, ticketId, {
      assigneeId: agentB.id,
    });
    await assignTicket(owner.userId, business.id, ticketId, {
      assigneeId: null,
    });

    const events = await eventsFor(ticketId);
    const assignment = events.filter(
      (e) => e.type === "TICKET_ASSIGNMENT_CHANGED"
    );
    expect(assignment).toHaveLength(3);
    expect(assignment.map((e) => e.seq)).toEqual([2, 3, 4]);
    expect(payloadOf(assignment[0])).toEqual({
      actorUserId: owner.userId,
      fromAssigneeMembershipId: null,
      toAssigneeMembershipId: agentA.id,
    });
    expect(payloadOf(assignment[1])).toEqual({
      actorUserId: owner.userId,
      fromAssigneeMembershipId: agentA.id,
      toAssigneeMembershipId: agentB.id,
    });
    expect(payloadOf(assignment[2])).toEqual({
      actorUserId: owner.userId,
      fromAssigneeMembershipId: agentB.id,
      toAssigneeMembershipId: null,
    });
  });

  it("status change emits TICKET_STATUS_CHANGED preserving from/to", async () => {
    const business = await createBusiness();
    const owner = await createMembership(business.id, "OWNER");
    const customer = await createCustomer(business.id);

    const created = await createTicket(owner.userId, business.id, {
      customerId: customer.id,
      subject: "Status me",
      description: "desc",
    });
    const ticketId = created.ticket.ticketId;

    await updateTicketStatus(owner.userId, business.id, ticketId, {
      status: "IN_PROGRESS",
    });
    await updateTicketStatus(owner.userId, business.id, ticketId, {
      status: "RESOLVED",
    });
    // Reopen: RESOLVED -> OPEN must be distinguishable downstream.
    await updateTicketStatus(owner.userId, business.id, ticketId, {
      status: "OPEN",
    });

    const events = await eventsFor(ticketId);
    const statusEvents = events.filter(
      (e) => e.type === "TICKET_STATUS_CHANGED"
    );
    expect(statusEvents).toHaveLength(3);
    expect(statusEvents.map((e) => e.seq)).toEqual([2, 3, 4]);
    expect(payloadOf(statusEvents[0])).toEqual({
      actorUserId: owner.userId,
      from: "OPEN",
      to: "IN_PROGRESS",
    });
    expect(payloadOf(statusEvents[2])).toEqual({
      actorUserId: owner.userId,
      from: "RESOLVED",
      to: "OPEN",
    });
  });
});

describe("excluded mutation paths emit no events", () => {
  it("priority change, generic update and note create nothing; staff reply emits STAFF_MESSAGE_CREATED (S3d)", async () => {
    const business = await createBusiness();
    const owner = await createMembership(business.id, "OWNER");
    const customer = await createCustomer(business.id);

    const created = await createTicket(owner.userId, business.id, {
      customerId: customer.id,
      subject: "Excluded paths",
      description: "desc",
    });
    const ticketId = created.ticket.ticketId;
    const before = await prisma.notificationOutboxEvent.count({
      where: { ticketId },
    });
    expect(before).toBe(1); // only TICKET_CREATED

    await updateTicketPriority(owner.userId, business.id, ticketId, {
      priority: "HIGH",
    });
    await updateTicket(owner.userId, business.id, ticketId, {
      subject: "Renamed",
    });
    await addTicketNote(owner.userId, business.id, ticketId, {
      body: "internal note body",
    });
    await createTicketMessage(
      owner.userId,
      business.id,
      ticketId,
      "staff reply body"
    );

    const after = await prisma.notificationOutboxEvent.count({
      where: { ticketId },
    });
    // TICKET_CREATED + STAFF_MESSAGE_CREATED (Phase 7A S3d — staff
    // replies now emit an outbox event for the customer email leg).
    expect(after).toBe(2);
    const staffEvents = await prisma.notificationOutboxEvent.findMany({
      where: { ticketId, type: "STAFF_MESSAGE_CREATED" },
    });
    expect(staffEvents).toHaveLength(1);
    expect(staffEvents[0].payload).toMatchObject({
      actorUserId: owner.userId,
    });
  });

  it("no-op status/assignment updates emit nothing", async () => {
    const business = await createBusiness();
    const owner = await createMembership(business.id, "OWNER");
    const customer = await createCustomer(business.id);

    const created = await createTicket(owner.userId, business.id, {
      customerId: customer.id,
      subject: "No-op",
      description: "desc",
    });
    const ticketId = created.ticket.ticketId;

    // Same status as current (OPEN) and same assignee (null) are no-ops.
    await updateTicketStatus(owner.userId, business.id, ticketId, {
      status: "OPEN",
    });
    await assignTicket(owner.userId, business.id, ticketId, {
      assigneeId: null,
    });

    const events = await eventsFor(ticketId);
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe("TICKET_CREATED");
  });
});

describe("atomicity and rollback", () => {
  it("a rolled-back transaction leaves no event and no sequence allocation", async () => {
    const business = await createBusiness();
    const customer = await createCustomer(business.id);
    const ticket = await createRawTicket(business.id, customer.id);

    await expect(
      prisma.$transaction(async (tx) => {
        await appendTicketOutboxEvent(tx, {
          businessId: business.id,
          ticketId: ticket.id,
          type: "TICKET_STATUS_CHANGED",
          payload: {
            actorUserId: "actor-x",
            from: "OPEN",
            to: "IN_PROGRESS",
          },
        });
        throw new Error("forced rollback");
      })
    ).rejects.toThrow("forced rollback");

    expect(await eventsFor(ticket.id)).toHaveLength(0);
    expect(
      await prisma.ticketOutboxSequence.findUnique({
        where: { ticketId: ticket.id },
      })
    ).toBeNull();
  });

  it("sequence allocation rolls back, so the next event still gets seq 1", async () => {
    const business = await createBusiness();
    const customer = await createCustomer(business.id);
    const ticket = await createRawTicket(business.id, customer.id);

    await expect(
      prisma.$transaction(async (tx) => {
        await nextTicketOutboxSeq(tx, ticket.id);
        throw new Error("forced rollback");
      })
    ).rejects.toThrow("forced rollback");

    const { seq } = await prisma.$transaction((tx) =>
      appendTicketOutboxEvent(tx, {
        businessId: business.id,
        ticketId: ticket.id,
        type: "TICKET_CREATED",
        payload: {
          actorUserId: null,
          customerId: customer.id,
          assigneeMembershipId: null,
        },
      })
    );
    expect(seq).toBe(1);
  });

  it("a failed business operation leaves no orphaned event", async () => {
    const business = await createBusiness();
    const owner = await createMembership(business.id, "OWNER");
    const archived = await prisma.customer.create({
      data: {
        businessId: business.id,
        name: "Archived",
        status: "ARCHIVED",
        archivedAt: new Date(),
      },
    });

    await expect(
      createTicket(owner.userId, business.id, {
        customerId: archived.id,
        subject: "Should fail",
        description: "desc",
      })
    ).rejects.toMatchObject({ code: "CUSTOMER_ARCHIVED" });

    const orphaned = await prisma.notificationOutboxEvent.findMany({
      where: { businessId: business.id },
    });
    expect(orphaned).toHaveLength(0);
    expect(
      await prisma.ticketOutboxSequence.count({
        where: { ticket: { businessId: business.id } },
      })
    ).toBe(0);
  });
});

describe("concurrency and ordering", () => {
  it("concurrent writers on one ticket get unique increasing sequences", async () => {
    const business = await createBusiness();
    const customer = await createCustomer(business.id);
    const ticket = await createRawTicket(business.id, customer.id);

    const N = 5;
    const results = await Promise.all(
      Array.from({ length: N }, (_, i) =>
        prisma.$transaction((tx) =>
          appendTicketOutboxEvent(tx, {
            businessId: business.id,
            ticketId: ticket.id,
            type: "TICKET_STATUS_CHANGED",
            payload: {
              actorUserId: `actor-${i}`,
              from: "OPEN",
              to: "IN_PROGRESS",
            },
          })
        )
      )
    );

    const seqs = results.map((r) => r.seq).sort((a, b) => a - b);
    expect(seqs).toEqual([1, 2, 3, 4, 5]);

    const events = await eventsFor(ticket.id);
    expect(events).toHaveLength(N);
    expect(new Set(events.map((e) => e.seq)).size).toBe(N);
    const persisted = await prisma.ticketOutboxSequence.findUniqueOrThrow({
      where: { ticketId: ticket.id },
    });
    expect(persisted.lastSeq).toBe(N);
  });

  it("a second writer blocks until the first transaction commits", async () => {
    const business = await createBusiness();
    const customer = await createCustomer(business.id);
    const ticket = await createRawTicket(business.id, customer.id);

    const order: string[] = [];
    let seqA = -1;
    let seqB = -1;

    const txA = prisma.$transaction(async (tx) => {
      seqA = await nextTicketOutboxSeq(tx, ticket.id);
      await sleep(200); // hold the row lock before committing
      order.push("A");
    });
    await sleep(50); // ensure A holds the sequence row lock first
    const txB = prisma.$transaction(async (tx) => {
      seqB = await nextTicketOutboxSeq(tx, ticket.id);
      order.push("B");
    });

    await Promise.all([txA, txB]);

    // B could only allocate after A committed (row lock held to tx end),
    // so seq order matches commit order for the same ticket.
    expect(order).toEqual(["A", "B"]);
    expect(seqA).toBe(1);
    expect(seqB).toBe(2);
  });

  it("different tickets allocate sequences independently", async () => {
    const business = await createBusiness();
    const customer = await createCustomer(business.id);
    const t1 = await createRawTicket(business.id, customer.id);
    const t2 = await createRawTicket(business.id, customer.id);

    const [r1, r2] = await Promise.all([
      prisma.$transaction((tx) =>
        appendTicketOutboxEvent(tx, {
          businessId: business.id,
          ticketId: t1.id,
          type: "TICKET_CREATED",
          payload: {
            actorUserId: null,
            customerId: customer.id,
            assigneeMembershipId: null,
          },
        })
      ),
      prisma.$transaction((tx) =>
        appendTicketOutboxEvent(tx, {
          businessId: business.id,
          ticketId: t2.id,
          type: "TICKET_CREATED",
          payload: {
            actorUserId: null,
            customerId: customer.id,
            assigneeMembershipId: null,
          },
        })
      ),
    ]);

    expect(r1.seq).toBe(1);
    expect(r2.seq).toBe(1);
  });
});

describe("privacy and tenant isolation", () => {
  it("payloads contain no tokens, URLs, or content bodies", async () => {
    const business = await createBusiness();
    const owner = await createMembership(business.id, "OWNER");
    const customer = await createCustomer(business.id);

    const created = await createTicket(owner.userId, business.id, {
      customerId: customer.id,
      subject: "Privacy check",
      description: "ticket description body",
    });
    const ticketId = created.ticket.ticketId;

    const ctx = await customerAuthContext(created.access.url);
    await createCustomerMessage(ctx, "SECRET-CUSTOMER-BODY-XYZ");
    await createTicketMessage(
      owner.userId,
      business.id,
      ticketId,
      "SECRET-STAFF-BODY-XYZ"
    );
    await addTicketNote(owner.userId, business.id, ticketId, {
      body: "SECRET-NOTE-BODY-XYZ",
    });

    const events = await eventsFor(ticketId);
    const serialized = JSON.stringify(events.map((e) => e.payload));
    expect(serialized).not.toContain("SECRET-CUSTOMER-BODY-XYZ");
    expect(serialized).not.toContain("SECRET-STAFF-BODY-XYZ");
    expect(serialized).not.toContain("SECRET-NOTE-BODY-XYZ");
    expect(serialized).not.toContain("ticket description body");
    expect(serialized).not.toContain("://");
    expect(serialized).not.toContain("token");
    expect(serialized).not.toContain("access");

    for (const ev of events) {
      const keys = Object.keys(payloadOf(ev));
      for (const k of keys) {
        expect(["actorUserId", "customerId", "assigneeMembershipId",
          "messageId", "fromAssigneeMembershipId",
          "toAssigneeMembershipId", "from", "to"]).toContain(k);
      }
    }
  });

  it("cross-tenant operations are rejected and write no events", async () => {
    const businessA = await createBusiness();
    const businessB = await createBusiness();
    const ownerA = await createMembership(businessA.id, "OWNER");
    const customerB = await createCustomer(businessB.id);
    const ticketB = await createRawTicket(businessB.id, customerB.id);

    // Wrong business on assignment and status transitions.
    await expect(
      assignTicket(ownerA.userId, businessA.id, ticketB.id, {
        assigneeId: null,
      })
    ).rejects.toMatchObject({ code: "TICKET_NOT_FOUND" });
    await expect(
      updateTicketStatus(ownerA.userId, businessA.id, ticketB.id, {
        status: "RESOLVED",
      })
    ).rejects.toMatchObject({ code: "TICKET_NOT_FOUND" });

    // Customer from another business cannot be ticketed here.
    await expect(
      createTicket(ownerA.userId, businessA.id, {
        customerId: customerB.id,
        subject: "Cross tenant",
        description: "desc",
      })
    ).rejects.toMatchObject({ code: "CUSTOMER_NOT_FOUND" });

    expect(await eventsFor(ticketB.id)).toHaveLength(0);
    expect(
      await prisma.notificationOutboxEvent.count({
        where: { businessId: businessA.id },
      })
    ).toBe(0);
  });
});
