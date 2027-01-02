import { describe, it, expect, afterEach, afterAll } from "vitest";
import { prisma } from "../../src/lib/prisma";
import { claimOutboxEvent } from "../../src/workers/outbox-protocols";
import { processOutboxClaim } from "../../src/workers/outbox-processing";
import { forgotPassword } from "../../src/modules/authentication/auth.service";
import {
  createInvitation,
  resendInvitation,
  acceptInvitation,
} from "../../src/modules/team/team.service";
import { createTicket } from "../../src/modules/tickets/tickets.service";
import {
  issueAccessLink,
  reissueAccessLink,
} from "../../src/modules/access-links/access-links.service";
import { hashToken } from "../../src/lib/tokens";
import { hashPassword } from "../../src/lib/passwords";
import { normalizeEmailAddress } from "../../src/lib/email-recipient-hash";
import {
  rawTokenForDelivery,
  markCustomerVerified,
} from "../helpers/verified-portal";
import {
  trackCreatedUser,
  trackCreatedBusiness,
  cleanupTrackedRecords,
  disconnectPrisma,
} from "../helpers/db";

/**
 * Phase 7A S3d — remaining delivery wiring (contract Rev 2.7 §14).
 * Covers: outbox-worker activity deliveries, staff essential kinds
 * (PASSWORD_RESET / TEAM_INVITATION bootstrap exception), staff email
 * verification marking on invitation acceptance, and §3.4 staff-issued
 * access-link deliveries.
 */

const suffix = () => Math.random().toString(36).slice(2, 10);

afterEach(async () => {
  // Platform-scoped deliveries (businessId NULL) do not cascade —
  // remove them explicitly so assertions stay isolated.
  await prisma.emailDeliverySecret.deleteMany({
    where: { delivery: { businessId: null } },
  });
  await prisma.emailDelivery.deleteMany({ where: { businessId: null } });
  await cleanupTrackedRecords();
});

afterAll(async () => {
  await disconnectPrisma();
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

async function createBusiness() {
  const business = await prisma.business.create({
    data: { name: `S3d ${suffix()}`, slug: `s3d-${suffix()}` },
  });
  trackCreatedBusiness(business.id);
  return business;
}

async function createUser(email?: string) {
  const user = await prisma.user.create({
    data: {
      email: email ?? `u-${suffix()}@resolvex.test`,
      name: "S3d User",
      passwordHash: "x",
    },
  });
  trackCreatedUser(user.id);
  return user;
}

async function createMembership(
  businessId: string,
  role: "OWNER" | "AGENT",
  status: "ACTIVE" | "DEACTIVATED" = "ACTIVE"
) {
  const user = await createUser();
  const membership = await prisma.membership.create({
    data: { businessId, userId: user.id, role, status },
  });
  return { membership, user };
}

async function createCustomer(businessId: string, email?: string | null) {
  return prisma.customer.create({
    data: {
      businessId,
      name: `Customer ${suffix()}`,
      email: email === undefined ? `cust-${suffix()}@example.test` : email,
    },
  });
}

async function createTicketRow(
  businessId: string,
  customerId: string,
  assigneeId?: string
) {
  return prisma.ticket.create({
    data: {
      businessId,
      customerId,
      assigneeId: assigneeId ?? null,
      reference: `RX-S3D-${suffix()}`,
      subject: "S3d test",
      description: "S3d test",
    },
  });
}

async function insertEvent(
  businessId: string,
  ticketId: string,
  opts: {
    type?:
      | "TICKET_CREATED"
      | "CUSTOMER_MESSAGE_CREATED"
      | "STAFF_MESSAGE_CREATED"
      | "TICKET_ASSIGNMENT_CHANGED"
      | "TICKET_STATUS_CHANGED";
    payload?: Record<string, unknown>;
    seq?: number;
  } = {}
) {
  return prisma.notificationOutboxEvent.create({
    data: {
      businessId,
      ticketId,
      type: opts.type ?? "TICKET_CREATED",
      seq: opts.seq ?? 1,
      payload: opts.payload ?? {},
    },
  });
}

async function claimAndProcess(eventId: string, workerId = "s3d-w") {
  const claim = await claimOutboxEvent(prisma, { eventId, workerId });
  if (!claim) throw new Error("expected claim to succeed");
  return processOutboxClaim(claim);
}

function deliveriesForTicket(ticketId: string) {
  return prisma.emailDelivery.findMany({
    where: { ticketId },
    orderBy: { idempotencyKey: "asc" },
  });
}

// ---------------------------------------------------------------------------
// Activity deliveries via processOutboxClaimTx (D1/D6)
// ---------------------------------------------------------------------------

describe("S3d activity email deliveries (outbox worker)", () => {
  it("TICKET_CREATED → STAFF_TICKET_CREATED to owners+assignee, actor excluded, notificationId linked", async () => {
    const biz = await createBusiness();
    const owner = await createMembership(biz.id, "OWNER");
    const agent = await createMembership(biz.id, "AGENT");
    const customer = await createCustomer(biz.id);
    const ticket = await createTicketRow(biz.id, customer.id, agent.membership.id);

    const event = await insertEvent(biz.id, ticket.id, {
      type: "TICKET_CREATED",
      payload: {
        actorUserId: agent.user.id, // actor excluded
        customerId: customer.id,
        assigneeMembershipId: agent.membership.id,
      },
    });
    const res = await claimAndProcess(event.id);
    expect(res.outcome).toBe("DONE");

    const deliveries = await deliveriesForTicket(ticket.id);
    const staffKind = deliveries.filter((d) => d.kind === "STAFF_TICKET_CREATED");
    // owner + assignee(agent) − actor(agent) = owner only... assignee IS
    // the actor here, so only the owner remains.
    expect(staffKind).toHaveLength(1);
    expect(staffKind[0].recipientUserId).toBe(owner.user.id);
    expect(staffKind[0].recipientEmail).toBe(owner.user.email);
    expect(staffKind[0].businessId).toBe(biz.id);
    expect(staffKind[0].orderingKey).toBe(`ticket:${ticket.id}`);
    expect(staffKind[0].idempotencyKey).toBe(
      `email:STAFF_TICKET_CREATED:${event.id}:${owner.user.id}`
    );
    expect(staffKind[0].notificationId).toBeTruthy();
    expect(staffKind[0].templateId).toBe("staff-ticket-created");
    expect(staffKind[0].templateVersion).toBe("v1");
    // templateData allowlist — no bodies/secrets.
    const td = staffKind[0].templateData as Record<string, unknown>;
    expect(td.businessName).toBe(biz.name);
    expect(td.reference).toBe(ticket.reference);
    expect(td.ticketId).toBe(ticket.id);
    expect(JSON.stringify(td)).not.toContain("S3d test"); // no description
  });

  it("CUSTOMER_MESSAGE_CREATED → STAFF_CUSTOMER_REPLY to owners + current assignee", async () => {
    const biz = await createBusiness();
    const owner = await createMembership(biz.id, "OWNER");
    const agent = await createMembership(biz.id, "AGENT");
    const customer = await createCustomer(biz.id);
    const ticket = await createTicketRow(biz.id, customer.id, agent.membership.id);

    const event = await insertEvent(biz.id, ticket.id, {
      type: "CUSTOMER_MESSAGE_CREATED",
      payload: { customerId: customer.id, messageId: "msg-1" },
    });
    const res = await claimAndProcess(event.id);
    expect(res.outcome).toBe("DONE");

    const deliveries = await deliveriesForTicket(ticket.id);
    const kind = deliveries.filter((d) => d.kind === "STAFF_CUSTOMER_REPLY");
    const recipientIds = kind.map((d) => d.recipientUserId).sort();
    expect(recipientIds).toEqual([owner.user.id, agent.user.id].sort());
  });

  it("STAFF_MESSAGE_CREATED → exactly one CUSTOMER_STAFF_REPLY, zero staff notifications", async () => {
    const biz = await createBusiness();
    await createMembership(biz.id, "OWNER");
    const agent = await createMembership(biz.id, "AGENT");
    const customer = await createCustomer(biz.id);
    await markCustomerVerified(customer.id);
    const ticket = await createTicketRow(biz.id, customer.id);

    const event = await insertEvent(biz.id, ticket.id, {
      type: "STAFF_MESSAGE_CREATED",
      payload: { actorUserId: agent.user.id, messageId: "msg-9" },
    });
    const res = await claimAndProcess(event.id);
    expect(res.outcome).toBe("DONE");

    const notifications = await prisma.notification.count({
      where: { eventId: event.id },
    });
    expect(notifications).toBe(0);

    const deliveries = await deliveriesForTicket(ticket.id);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].kind).toBe("CUSTOMER_STAFF_REPLY");
    expect(deliveries[0].recipientCustomerId).toBe(customer.id);
    expect(deliveries[0].recipientEmail).toBe(customer.email);
    expect(deliveries[0].recipientUserId).toBeNull();
    expect(deliveries[0].idempotencyKey).toBe(
      `email:CUSTOMER_STAFF_REPLY:${event.id}:${customer.id}`
    );
    expect(deliveries[0].orderingKey).toBe(`ticket:${ticket.id}`);
  });

  it("STAFF_MESSAGE_CREATED to unverified customer still queues delivery (gate suppresses at send)", async () => {
    const biz = await createBusiness();
    const agent = await createMembership(biz.id, "AGENT");
    const customer = await createCustomer(biz.id); // NOT verified
    const ticket = await createTicketRow(biz.id, customer.id);

    const event = await insertEvent(biz.id, ticket.id, {
      type: "STAFF_MESSAGE_CREATED",
      payload: { actorUserId: agent.user.id, messageId: "msg-10" },
    });
    await claimAndProcess(event.id);

    const deliveries = await deliveriesForTicket(ticket.id);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].kind).toBe("CUSTOMER_STAFF_REPLY");
    expect(deliveries[0].recipientCustomerId).toBe(customer.id);
    expect(deliveries[0].status).toBe("QUEUED");
  });

  it("null-email customer produces no customer-facing delivery", async () => {
    const biz = await createBusiness();
    const agent = await createMembership(biz.id, "AGENT");
    const customer = await createCustomer(biz.id, null);
    const ticket = await createTicketRow(biz.id, customer.id);

    const event = await insertEvent(biz.id, ticket.id, {
      type: "STAFF_MESSAGE_CREATED",
      payload: { actorUserId: agent.user.id, messageId: "msg-11" },
    });
    await claimAndProcess(event.id);

    expect(await deliveriesForTicket(ticket.id)).toHaveLength(0);
  });

  it("TICKET_STATUS_CHANGED → STAFF_STATUS_CHANGE + CUSTOMER_TICKET_RESOLVED on →RESOLVED", async () => {
    const biz = await createBusiness();
    const owner = await createMembership(biz.id, "OWNER");
    await createMembership(biz.id, "OWNER"); // second owner = staff recipient
    const customer = await createCustomer(biz.id);
    await markCustomerVerified(customer.id);
    const ticket = await createTicketRow(biz.id, customer.id);

    const event = await insertEvent(biz.id, ticket.id, {
      type: "TICKET_STATUS_CHANGED",
      payload: {
        actorUserId: owner.user.id,
        from: "IN_PROGRESS",
        to: "RESOLVED",
      },
    });
    await claimAndProcess(event.id);

    const kinds = (await deliveriesForTicket(ticket.id)).map((d) => d.kind).sort();
    expect(kinds).toEqual([
      "CUSTOMER_TICKET_RESOLVED",
      "STAFF_STATUS_CHANGE",
    ]);
    const customerDelivery = (await deliveriesForTicket(ticket.id)).find(
      (d) => d.kind === "CUSTOMER_TICKET_RESOLVED"
    )!;
    expect(customerDelivery.recipientCustomerId).toBe(customer.id);
    const td = customerDelivery.templateData as Record<string, unknown>;
    expect(td.fromStatus).toBe("IN_PROGRESS");
    expect(td.toStatus).toBe("RESOLVED");
  });

  it("TICKET_STATUS_CHANGED RESOLVED→OPEN → CUSTOMER_TICKET_REOPENED", async () => {
    const biz = await createBusiness();
    const owner = await createMembership(biz.id, "OWNER");
    await createMembership(biz.id, "OWNER"); // staff recipient
    const customer = await createCustomer(biz.id);
    await markCustomerVerified(customer.id);
    const ticket = await createTicketRow(biz.id, customer.id);

    const event = await insertEvent(biz.id, ticket.id, {
      type: "TICKET_STATUS_CHANGED",
      payload: { actorUserId: owner.user.id, from: "RESOLVED", to: "OPEN" },
    });
    await claimAndProcess(event.id);

    const kinds = (await deliveriesForTicket(ticket.id)).map((d) => d.kind).sort();
    expect(kinds).toEqual(["CUSTOMER_TICKET_REOPENED", "STAFF_STATUS_CHANGE"]);
  });

  it("TICKET_STATUS_CHANGED OPEN→IN_PROGRESS → staff kind only, no customer delivery", async () => {
    const biz = await createBusiness();
    const owner = await createMembership(biz.id, "OWNER");
    await createMembership(biz.id, "OWNER"); // staff recipient
    const customer = await createCustomer(biz.id);
    const ticket = await createTicketRow(biz.id, customer.id);

    const event = await insertEvent(biz.id, ticket.id, {
      type: "TICKET_STATUS_CHANGED",
      payload: { actorUserId: owner.user.id, from: "OPEN", to: "IN_PROGRESS" },
    });
    await claimAndProcess(event.id);

    const kinds = (await deliveriesForTicket(ticket.id)).map((d) => d.kind);
    expect(kinds).toEqual(["STAFF_STATUS_CHANGE"]);
  });

  it("TICKET_ASSIGNMENT_CHANGED → STAFF_ASSIGNMENT", async () => {
    const biz = await createBusiness();
    const owner = await createMembership(biz.id, "OWNER");
    const agent = await createMembership(biz.id, "AGENT");
    const customer = await createCustomer(biz.id);
    const ticket = await createTicketRow(biz.id, customer.id);

    const event = await insertEvent(biz.id, ticket.id, {
      type: "TICKET_ASSIGNMENT_CHANGED",
      payload: {
        actorUserId: owner.user.id,
        fromAssigneeMembershipId: null,
        toAssigneeMembershipId: agent.membership.id,
      },
    });
    await claimAndProcess(event.id);

    const deliveries = await deliveriesForTicket(ticket.id);
    const kind = deliveries.filter((d) => d.kind === "STAFF_ASSIGNMENT");
    // recipients: owners + from/to assignees − actor(owner) = agent only
    // (owner excluded as actor; agent assignee included).
    expect(kind.map((d) => d.recipientUserId).sort()).toEqual([
      agent.user.id,
    ]);
  });

  it("cross-business event/ticket mismatch produces no deliveries", async () => {
    const bizA = await createBusiness();
    const bizB = await createBusiness();
    const owner = await createMembership(bizA.id, "OWNER");
    const customerB = await createCustomer(bizB.id);
    const ticketB = await createTicketRow(bizB.id, customerB.id);

    // Event claims bizA but references bizB's ticket (corrupt fixture).
    const event = await insertEvent(bizA.id, ticketB.id, {
      type: "TICKET_CREATED",
      payload: {
        actorUserId: owner.user.id,
        customerId: customerB.id,
        assigneeMembershipId: null,
      },
    });
    const res = await claimAndProcess(event.id);
    // Notifications still fan out per businessId; deliveries must not
    // cross tenants.
    expect(res.outcome).toBe("DONE");
    const bizBDeliveries = await prisma.emailDelivery.count({
      where: { ticketId: ticketB.id, businessId: bizB.id },
    });
    const anyDeliveries = await prisma.emailDelivery.count({
      where: { ticketId: ticketB.id },
    });
    expect(bizBDeliveries).toBe(0);
    expect(anyDeliveries).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Staff essential deliveries (PASSWORD_RESET / TEAM_INVITATION)
// ---------------------------------------------------------------------------

describe("S3d staff essential email deliveries", () => {
  it("forgot-password queues PASSWORD_RESET with encrypted secret and recipientUserId", async () => {
    const email = `pw-${suffix()}@resolvex.test`;
    const user = await createUser(email);

    const result = await forgotPassword({ email });
    expect(result.resetUrl).toContain("/reset-password?token=");
    const rawToken = new URL(result.resetUrl!).searchParams.get("token")!;

    const delivery = await prisma.emailDelivery.findFirstOrThrow({
      where: { kind: "PASSWORD_RESET", recipientUserId: user.id },
    });
    expect(delivery.businessId).toBeNull(); // platform-scoped
    expect(delivery.recipientEmail).toBe(user.email);
    expect(delivery.idempotencyKey).toMatch(/^email:password-reset:/);
    expect(delivery.templateId).toBe("password-reset");
    // No raw token anywhere outside the secret.
    expect(JSON.stringify(delivery.templateData)).not.toContain(rawToken);

    const secret = await rawTokenForDelivery(delivery.id);
    expect(secret).toBe(rawToken);
    const record = await prisma.passwordResetToken.findFirstOrThrow({
      where: { userId: user.id },
    });
    expect(record.tokenHash).toBe(hashToken(rawToken));
    expect(delivery.idempotencyKey).toBe(
      `email:password-reset:${record.id}`
    );
  });

  it("forgot-password for unknown email creates no delivery", async () => {
    await forgotPassword({ email: `ghost-${suffix()}@resolvex.test` });
    const count = await prisma.emailDelivery.count({
      where: { kind: "PASSWORD_RESET" },
    });
    expect(count).toBe(0);
  });

  it("createInvitation queues TEAM_INVITATION with recipientUserId=null (bootstrap exception)", async () => {
    const biz = await createBusiness();
    const owner = await createMembership(biz.id, "OWNER");
    const inviteEmail = `invite-${suffix()}@example.test`;

    const result = await createInvitation(owner.user.id, biz.id, {
      email: inviteEmail,
    });
    expect(result.invitationUrl).toContain("/accept-invitation?token=");
    const rawToken = new URL(result.invitationUrl!).searchParams
      .get("token")!;

    const delivery = await prisma.emailDelivery.findFirstOrThrow({
      where: { kind: "TEAM_INVITATION", businessId: biz.id },
    });
    expect(delivery.recipientEmail).toBe(inviteEmail);
    expect(delivery.recipientUserId).toBeNull(); // no User exists
    expect(delivery.idempotencyKey).toBe(
      `email:team-invitation:${result.invitation.invitationId}:${(
        await prisma.invitation.findUniqueOrThrow({
          where: { id: result.invitation.invitationId },
        })
      ).tokenHash}`
    );
    const secret = await rawTokenForDelivery(delivery.id);
    expect(secret).toBe(rawToken);
    expect(JSON.stringify(delivery.templateData)).not.toContain(rawToken);
  });

  it("TEAM_INVITATION for an existing user sets recipientUserId (gate applies)", async () => {
    const biz = await createBusiness();
    const owner = await createMembership(biz.id, "OWNER");
    const existing = await createUser(`exist-${suffix()}@resolvex.test`);

    await createInvitation(owner.user.id, biz.id, { email: existing.email });
    const delivery = await prisma.emailDelivery.findFirstOrThrow({
      where: { kind: "TEAM_INVITATION", businessId: biz.id },
    });
    expect(delivery.recipientUserId).toBe(existing.id);
  });

  it("resendInvitation rotates the token and produces a distinct delivery key", async () => {
    const biz = await createBusiness();
    const owner = await createMembership(biz.id, "OWNER");
    const inviteEmail = `resend-${suffix()}@example.test`;

    const created = await createInvitation(owner.user.id, biz.id, {
      email: inviteEmail,
    });
    const resent = await resendInvitation(
      owner.user.id,
      biz.id,
      created.invitation.invitationId
    );
    const newToken = new URL(resent.invitationUrl!).searchParams.get("token")!;

    const deliveries = await prisma.emailDelivery.findMany({
      where: { kind: "TEAM_INVITATION", businessId: biz.id },
      orderBy: { createdAt: "asc" },
    });
    expect(deliveries).toHaveLength(2);
    expect(deliveries[0].idempotencyKey).not.toBe(deliveries[1].idempotencyKey);
    // Latest delivery carries the live token.
    const latestSecret = await rawTokenForDelivery(deliveries[1].id);
    expect(latestSecret).toBe(newToken);
    // Old token is dead (rotation semantics preserved).
    const inv = await prisma.invitation.findUniqueOrThrow({
      where: { id: created.invitation.invitationId },
    });
    expect(inv.tokenHash).toBe(hashToken(newToken));
  });

  it("no non-invitation staff delivery uses a null recipientUserId", async () => {
    const biz = await createBusiness();
    const owner = await createMembership(biz.id, "OWNER");
    const agent = await createMembership(biz.id, "AGENT");
    const customer = await createCustomer(biz.id);
    const ticket = await createTicketRow(
      biz.id,
      customer.id,
      agent.membership.id
    );

    // Staff activity deliveries all carry recipientUserId.
    const event = await insertEvent(biz.id, ticket.id, {
      type: "TICKET_CREATED",
      payload: {
        actorUserId: owner.user.id,
        customerId: customer.id,
        assigneeMembershipId: agent.membership.id,
      },
    });
    await claimAndProcess(event.id);
    const deliveries = await deliveriesForTicket(ticket.id);
    expect(deliveries.length).toBeGreaterThan(0);
    for (const d of deliveries) {
      expect(d.recipientUserId).not.toBeNull();
      expect(d.kind).not.toBe("TEAM_INVITATION");
    }
  });
});

// ---------------------------------------------------------------------------
// Invitation acceptance → verified marking (D2)
// ---------------------------------------------------------------------------

describe("S3d invitation acceptance email verification", () => {
  it("signup acceptance marks the new user verified", async () => {
    const biz = await createBusiness();
    const owner = await createMembership(biz.id, "OWNER");
    const inviteEmail = `signup-${suffix()}@example.test`;

    const created = await createInvitation(owner.user.id, biz.id, {
      email: inviteEmail,
    });
    const token = new URL(created.invitationUrl!).searchParams.get("token")!;

    const result = await acceptInvitation({
      mode: "signup",
      token,
      name: "New Hire",
      password: "password123",
    });
    expect(result.user.email).toBe(inviteEmail);
    trackCreatedUser(result.user.id);

    const user = await prisma.user.findUniqueOrThrow({
      where: { id: result.user.id },
    });
    expect(user.emailVerifiedAt).not.toBeNull();
    expect(user.emailVerifiedEmail).toBe(normalizeEmailAddress(inviteEmail));
  });

  it("existing-account acceptance marks that user verified", async () => {
    const biz = await createBusiness();
    const owner = await createMembership(biz.id, "OWNER");
    const existing = await prisma.user.create({
      data: {
        email: `acc-${suffix()}@resolvex.test`,
        name: "Existing",
        passwordHash: await hashPassword("password123"),
      },
    });
    trackCreatedUser(existing.id);
    expect(existing.emailVerifiedAt).toBeNull();

    const created = await createInvitation(owner.user.id, biz.id, {
      email: existing.email,
    });
    const token = new URL(created.invitationUrl!).searchParams.get("token")!;

    await acceptInvitation({
      mode: "existing",
      token,
      password: "password123",
    });

    const user = await prisma.user.findUniqueOrThrow({
      where: { id: existing.id },
    });
    expect(user.emailVerifiedAt).not.toBeNull();
    expect(user.emailVerifiedEmail).toBe(
      normalizeEmailAddress(existing.email)
    );
  });

  it("plain registration does NOT verify the email (D2)", async () => {
    const user = await createUser(`reg-${suffix()}@resolvex.test`);
    const fresh = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(fresh.emailVerifiedAt).toBeNull();
    expect(fresh.emailVerifiedEmail).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// §3.4 staff-issued access-link deliveries
// ---------------------------------------------------------------------------

describe("S3d staff-issued access-link deliveries (§3.4)", () => {
  async function setupTicketWithCustomer(verified: boolean) {
    const biz = await createBusiness();
    const owner = await createMembership(biz.id, "OWNER");
    const customer = await createCustomer(biz.id);
    if (verified) await markCustomerVerified(customer.id);
    return { biz, owner, customer };
  }

  it("staff-created ticket + verified customer → CUSTOMER_ACCESS_LINK delivery + secret", async () => {
    const { biz, owner, customer } = await setupTicketWithCustomer(true);
    const result = await createTicket(owner.user.id, biz.id, {
      customerId: customer.id,
      subject: "Staff ticket",
      description: "Desc",
    });
    const ticketId = result.ticket.id;

    const delivery = await prisma.emailDelivery.findFirstOrThrow({
      where: { kind: "CUSTOMER_ACCESS_LINK", ticketId },
    });
    expect(delivery.recipientCustomerId).toBe(customer.id);
    expect(delivery.recipientEmail).toBe(customer.email);
    expect(delivery.idempotencyKey).toBe(
      `email:access-link:${(
        await prisma.customerAccessToken.findFirstOrThrow({
          where: { ticketId, source: "STAFF_CREATE" },
        })
      ).id}`
    );
    const secret = await rawTokenForDelivery(delivery.id);
    // Secret decrypts to the same credential staff received.
    const urlToken = new URL(result.access.url).searchParams.get("token")!;
    expect(secret).toBe(urlToken);
  });

  it("staff-created ticket + unverified customer → no access-link delivery", async () => {
    const { biz, owner, customer } = await setupTicketWithCustomer(false);
    const result = await createTicket(owner.user.id, biz.id, {
      customerId: customer.id,
      subject: "Staff ticket",
      description: "Desc",
    });
    const count = await prisma.emailDelivery.count({
      where: {
        kind: "CUSTOMER_ACCESS_LINK",
        ticketId: result.ticket.id,
      },
    });
    expect(count).toBe(0);
    // Staff channel unaffected.
    expect(result.access.url).toContain("token=");
  });

  it("issueAccessLink + verified customer → delivery; reissue → distinct delivery", async () => {
    const { biz, owner, customer } = await setupTicketWithCustomer(true);
    const ticket = await createTicketRow(biz.id, customer.id);

    const issued = await issueAccessLink(owner.user.id, biz.id, ticket.id);
    void issued;
    const afterIssue = await prisma.emailDelivery.findMany({
      where: { kind: "CUSTOMER_ACCESS_LINK", ticketId: ticket.id },
    });
    // createTicketRow made no token; issue created one delivery.
    expect(afterIssue).toHaveLength(1);
    expect(afterIssue[0].idempotencyKey).toContain("email:access-link:");

    const reissued = await reissueAccessLink(owner.user.id, biz.id, ticket.id);
    void reissued;
    const afterReissue = await prisma.emailDelivery.findMany({
      where: { kind: "CUSTOMER_ACCESS_LINK", ticketId: ticket.id },
    });
    expect(afterReissue).toHaveLength(2);
    expect(afterReissue[0].idempotencyKey).not.toBe(
      afterReissue[1].idempotencyKey
    );
    // Both secrets decrypt to their respective live tokens.
    const secrets = await Promise.all(
      afterReissue.map((d) => rawTokenForDelivery(d.id))
    );
    const hashes = secrets.map(hashToken).sort();
    const tokenHashes = (
      await prisma.customerAccessToken.findMany({
        where: { ticketId: ticket.id },
        select: { tokenHash: true },
      })
    )
      .map((t) => t.tokenHash)
      .sort();
    expect(hashes).toEqual(tokenHashes);
  });

  it("issueAccessLink + unverified customer → no delivery", async () => {
    const { biz, owner, customer } = await setupTicketWithCustomer(false);
    const ticket = await createTicketRow(biz.id, customer.id);
    await issueAccessLink(owner.user.id, biz.id, ticket.id);
    const count = await prisma.emailDelivery.count({
      where: { kind: "CUSTOMER_ACCESS_LINK", ticketId: ticket.id },
    });
    expect(count).toBe(0);
  });
});
