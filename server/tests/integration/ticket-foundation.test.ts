import { describe, it, expect, afterEach, afterAll } from "vitest";
import { prisma } from "../../src/lib/prisma";
import { Prisma } from "@prisma/client";
import {
  formatTicketReference,
  nextTicketReference,
} from "../../src/lib/ticket-references";
import {
  trackCreatedUser,
  trackCreatedBusiness,
  cleanupTrackedRecords,
  disconnectPrisma,
} from "../helpers/db";

/**
 * Stage 5A foundation tests: schema, relations, cascade behavior and
 * per-business ticket reference generation. No HTTP endpoints exist yet.
 */

const suffix = () => Math.random().toString(36).slice(2, 10);

afterEach(async () => {
  await cleanupTrackedRecords();
});

afterAll(async () => {
  await disconnectPrisma();
});

async function createBusiness() {
  const business = await prisma.business.create({
    data: { name: `Tickets ${suffix()}`, slug: `tickets-${suffix()}` },
  });
  trackCreatedBusiness(business.id);
  return business;
}

async function createUser() {
  const user = await prisma.user.create({
    data: {
      email: `user-${suffix()}@resolvex.test`,
      name: "Ticket User",
      passwordHash: "not-a-real-hash",
    },
  });
  trackCreatedUser(user.id);
  return user;
}

async function createMembership(businessId: string, role: "OWNER" | "AGENT" = "AGENT") {
  const user = await createUser();
  return prisma.membership.create({
    data: { businessId, userId: user.id, role, status: "ACTIVE" },
  });
}

async function createCustomer(businessId: string) {
  return prisma.customer.create({
    data: { businessId, name: `Customer ${suffix()}` },
  });
}

async function createTicket(
  businessId: string,
  customerId: string,
  overrides: Partial<Prisma.TicketUncheckedCreateInput> = {}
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

describe("ticket reference generation", () => {
  it("numbers independently per business", async () => {
    const a = await createBusiness();
    const b = await createBusiness();

    expect(await nextTicketReference(prisma, a.id)).toBe("RX-00001");
    expect(await nextTicketReference(prisma, b.id)).toBe("RX-00001");
    expect(await nextTicketReference(prisma, a.id)).toBe("RX-00002");
    expect(await nextTicketReference(prisma, b.id)).toBe("RX-00002");
  });

  it("generates unique sequential references under concurrency", async () => {
    const business = await createBusiness();
    const count = 10;

    const references = await Promise.all(
      Array.from({ length: count }, () =>
        prisma.$transaction((tx) => nextTicketReference(tx, business.id))
      )
    );

    expect(new Set(references).size).toBe(count);
    const numeric = references
      .map((r) => Number(r.slice(3)))
      .sort((x, y) => x - y);
    expect(numeric).toEqual(Array.from({ length: count }, (_, i) => i + 1));
  });

  it("does not consume a sequence value when the transaction rolls back", async () => {
    const business = await createBusiness();

    await expect(
      prisma.$transaction(async (tx) => {
        await nextTicketReference(tx, business.id);
        throw new Error("forced rollback");
      })
    ).rejects.toThrow("forced rollback");

    const sequence = await prisma.ticketSequence.findUnique({
      where: { businessId: business.id },
    });
    expect(sequence).toBeNull();

    expect(await nextTicketReference(prisma, business.id)).toBe("RX-00001");
  });
});

describe("ticket schema and referential integrity", () => {
  it("creates a ticket with approved defaults", async () => {
    const business = await createBusiness();
    const customer = await createCustomer(business.id);

    const ticket = await createTicket(business.id, customer.id);

    expect(ticket.status).toBe("OPEN");
    expect(ticket.priority).toBe("MEDIUM");
    expect(ticket.category).toBeNull();
    expect(ticket.assigneeId).toBeNull();
    expect(ticket.createdByUserId).toBeNull();
    expect(ticket.reference).toMatch(/^RX-/);
  });

  it("rejects tickets referencing nonexistent business, customer or assignee", async () => {
    const business = await createBusiness();
    const customer = await createCustomer(business.id);

    await expect(
      createTicket("nonexistent-business", customer.id)
    ).rejects.toThrow();
    await expect(
      createTicket(business.id, "nonexistent-customer")
    ).rejects.toThrow();
    await expect(
      createTicket(business.id, customer.id, { assigneeId: "nonexistent-membership" })
    ).rejects.toThrow();
    await expect(
      createTicket(business.id, customer.id, { createdByUserId: "nonexistent-user" })
    ).rejects.toThrow();
  });

  it("accepts a valid membership assignee and creator", async () => {
    const business = await createBusiness();
    const customer = await createCustomer(business.id);
    const membership = await createMembership(business.id);
    const creator = await prisma.user.findUniqueOrThrow({
      where: { id: membership.userId },
    });

    const ticket = await createTicket(business.id, customer.id, {
      assigneeId: membership.id,
      createdByUserId: creator.id,
      category: "BILLING",
      priority: "URGENT",
      status: "IN_PROGRESS",
    });

    expect(ticket.assigneeId).toBe(membership.id);
    expect(ticket.createdByUserId).toBe(creator.id);
    expect(ticket.category).toBe("BILLING");
    expect(ticket.priority).toBe("URGENT");
    expect(ticket.status).toBe("IN_PROGRESS");
  });

  it("enforces unique reference per business but allows reuse across businesses", async () => {
    const a = await createBusiness();
    const b = await createBusiness();
    const ca = await createCustomer(a.id);
    const cb = await createCustomer(b.id);

    await createTicket(a.id, ca.id, { reference: "RX-00001" });
    await expect(
      createTicket(a.id, ca.id, { reference: "RX-00001" })
    ).rejects.toThrow();
    // Same reference value is legal in a different business.
    const other = await createTicket(b.id, cb.id, { reference: "RX-00001" });
    expect(other.reference).toBe("RX-00001");
  });
});

describe("internal notes", () => {
  it("persists append-only notes linked to ticket, business and author", async () => {
    const business = await createBusiness();
    const customer = await createCustomer(business.id);
    const author = await createUser();
    const ticket = await createTicket(business.id, customer.id);

    const note = await prisma.internalNote.create({
      data: {
        businessId: business.id,
        ticketId: ticket.id,
        authorUserId: author.id,
        body: "Internal-only note body",
      },
    });

    const fetched = await prisma.internalNote.findUniqueOrThrow({
      where: { id: note.id },
      include: { author: true, ticket: true },
    });
    expect(fetched.body).toBe("Internal-only note body");
    expect(fetched.authorUserId).toBe(author.id);
    expect(fetched.ticketId).toBe(ticket.id);
    expect(fetched.businessId).toBe(business.id);
    // Append-only model: no updatedAt column exists by design.
    expect("updatedAt" in fetched).toBe(false);
  });

  it("rejects notes referencing nonexistent ticket or business", async () => {
    const business = await createBusiness();
    const customer = await createCustomer(business.id);
    const ticket = await createTicket(business.id, customer.id);

    await expect(
      prisma.internalNote.create({
        data: { businessId: business.id, ticketId: "missing", body: "x" },
      })
    ).rejects.toThrow();
    await expect(
      prisma.internalNote.create({
        data: { businessId: "missing", ticketId: ticket.id, body: "x" },
      })
    ).rejects.toThrow();
  });
});

describe("deletion and cascade behavior", () => {
  it("cascades tickets, notes and sequence when the business is deleted", async () => {
    const business = await createBusiness();
    const customer = await createCustomer(business.id);
    const author = await createUser();

    await nextTicketReference(prisma, business.id);
    const ticket = await createTicket(business.id, customer.id, {
      reference: "RX-00001",
    });
    await prisma.internalNote.create({
      data: {
        businessId: business.id,
        ticketId: ticket.id,
        authorUserId: author.id,
        body: "note",
      },
    });

    await prisma.business.delete({ where: { id: business.id } });
    // cleanupTrackedRecords re-deletes by id; deleteMany on the removed
    // business is a harmless no-op.

    expect(await prisma.ticket.count({ where: { businessId: business.id } })).toBe(0);
    expect(await prisma.internalNote.count({ where: { businessId: business.id } })).toBe(0);
    expect(
      await prisma.ticketSequence.count({ where: { businessId: business.id } })
    ).toBe(0);
    // The customer row cascades with the business as well.
    expect(await prisma.customer.count({ where: { businessId: business.id } })).toBe(0);
  });

  it("keeps tickets when the creator user is deleted (SetNull)", async () => {
    const business = await createBusiness();
    const customer = await createCustomer(business.id);
    const creator = await createUser();
    const ticket = await createTicket(business.id, customer.id, {
      createdByUserId: creator.id,
    });

    await prisma.user.delete({ where: { id: creator.id } });
    // Remove from tracking so cleanup does not re-delete.
    // (cleanupTrackedRecords deletes by id; deleting twice is harmless,
    // but keep tracking accurate anyway.)

    const reloaded = await prisma.ticket.findUniqueOrThrow({
      where: { id: ticket.id },
    });
    expect(reloaded.createdByUserId).toBeNull();
  });

  it("clears assignee when the assigned membership is removed (SetNull)", async () => {
    const business = await createBusiness();
    const customer = await createCustomer(business.id);
    const membership = await createMembership(business.id);
    const ticket = await createTicket(business.id, customer.id, {
      assigneeId: membership.id,
    });

    // Deleting the membership's user cascades the membership row.
    await prisma.user.delete({ where: { id: membership.userId } });

    const reloaded = await prisma.ticket.findUniqueOrThrow({
      where: { id: ticket.id },
    });
    expect(reloaded.assigneeId).toBeNull();
  });
});

describe("customer deletion protection (deferrable FK)", () => {
  it("rejects deleting a customer that is referenced by tickets", async () => {
    const business = await createBusiness();
    const customer = await createCustomer(business.id);
    await createTicket(business.id, customer.id);

    // The FK is DEFERRABLE INITIALLY DEFERRED: the check runs at commit,
    // so the standalone delete is still rejected.
    await expect(
      prisma.customer.delete({ where: { id: customer.id } })
    ).rejects.toThrow();

    // The customer and its ticket remain intact.
    expect(await prisma.customer.count({ where: { id: customer.id } })).toBe(1);
    expect(
      await prisma.ticket.count({ where: { customerId: customer.id } })
    ).toBe(1);
  });

  it("allows deleting a customer with no ticket references", async () => {
    const business = await createBusiness();
    const customer = await createCustomer(business.id);

    await prisma.customer.delete({ where: { id: customer.id } });

    expect(await prisma.customer.count({ where: { id: customer.id } })).toBe(0);
  });
});

describe("internal note integrity", () => {
  it("clears note author when the author user is deleted (SetNull)", async () => {
    const business = await createBusiness();
    const customer = await createCustomer(business.id);
    const author = await createUser();
    const ticket = await createTicket(business.id, customer.id);
    const note = await prisma.internalNote.create({
      data: {
        businessId: business.id,
        ticketId: ticket.id,
        authorUserId: author.id,
        body: "authored note",
      },
    });

    await prisma.user.delete({ where: { id: author.id } });

    const reloaded = await prisma.internalNote.findUniqueOrThrow({
      where: { id: note.id },
    });
    expect(reloaded.authorUserId).toBeNull();
    expect(reloaded.body).toBe("authored note");
  });

  it("cascades internal notes when their ticket is deleted", async () => {
    const business = await createBusiness();
    const customer = await createCustomer(business.id);
    const ticket = await createTicket(business.id, customer.id);
    await prisma.internalNote.create({
      data: { businessId: business.id, ticketId: ticket.id, body: "n1" },
    });
    await prisma.internalNote.create({
      data: { businessId: business.id, ticketId: ticket.id, body: "n2" },
    });

    await prisma.ticket.delete({ where: { id: ticket.id } });

    expect(
      await prisma.internalNote.count({ where: { ticketId: ticket.id } })
    ).toBe(0);
    // Sibling records are untouched.
    expect(await prisma.customer.count({ where: { id: customer.id } })).toBe(1);
    expect(await prisma.business.count({ where: { id: business.id } })).toBe(1);
  });

  it("rejects a ticket row without a description at the database level", async () => {
    const business = await createBusiness();
    const customer = await createCustomer(business.id);

    // Bypass the Prisma client type (description is required) to prove the
    // NOT NULL constraint itself rejects the row.
    await expect(
      prisma.$executeRaw`
        INSERT INTO "Ticket" ("id", "businessId", "customerId", "reference",
                              "subject", "status", "priority",
                              "createdAt", "updatedAt")
        VALUES ('ticket-no-desc', ${business.id}, ${customer.id}, 'RX-99998',
                'Missing description', 'OPEN', 'MEDIUM',
                CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    ).rejects.toThrow();

    expect(
      await prisma.ticket.count({ where: { reference: "RX-99998" } })
    ).toBe(0);
  });
});
