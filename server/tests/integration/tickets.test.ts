import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import request from "supertest";
import type { Express } from "express";
import type { Agent } from "supertest";
import { prisma } from "../../src/lib/prisma";
import { hashToken } from "../../src/lib/tokens";
import { createTestApp, uniqueClientIp } from "../helpers/app";
import { markCustomerVerified } from "../helpers/verified-portal";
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

async function registerOwner(overrides: Record<string, unknown> = {}) {
  const agent = request.agent(app);
  const body = {
    businessName: `Tickets ${suffix()}`,
    ownerName: "Ticket Owner",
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

async function addAgent(ownerAgent: Agent, name = "Invited Agent") {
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
  // S3c / D-B1: exchange requires verified email — fixtures mark it.
  const res = await send(ownerAgent, "post", "/api/v1/customers", {
    name,
    email: `cust-${suffix()}@example.com`,
  });
  expect(res.status).toBe(201);
  const customerId = res.body.customer.customerId as string;
  await markCustomerVerified(customerId);
  return customerId;
}

async function createTicket(
  agent: Agent,
  customerId: string,
  overrides: Record<string, unknown> = {}
) {
  return send(agent, "post", "/api/v1/tickets", {
    customerId,
    subject: `Ticket ${suffix()}`,
    description: "Something is broken",
    ...overrides,
  });
}

async function agentMembershipId(businessId: string) {
  const membership = await prisma.membership.findFirstOrThrow({
    where: { businessId, role: "AGENT", status: "ACTIVE" },
  });
  return membership.id;
}

async function auditActions(businessId: string, targetId: string) {
  return prisma.auditLog.findMany({
    where: { businessId, targetId },
    orderBy: { createdAt: "asc" },
  });
}

describe("ticket creation", () => {
  it("owner and agent can create tickets with sequential references and defaults", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    const agentSession = await addAgent(owner.agent);
    const customerId = await createCustomer(owner.agent);

    const first = await createTicket(owner.agent, customerId, { subject: "First" });
    expect(first.status).toBe(201);
    expect(first.body.ticket.reference).toBe("RX-00001");
    expect(first.body.ticket.status).toBe("OPEN");
    expect(first.body.ticket.priority).toBe("MEDIUM");
    expect(first.body.ticket.category).toBeNull();
    expect(first.body.ticket.customer.customerId).toBe(customerId);
    expect(first.body.ticket.assignee).toBeNull();
    expect(first.body.ticket.creator.userId).toBe(owner.res.body.user.id);
    expect(first.body.ticket.notes).toEqual([]);

    const second = await createTicket(agentSession, customerId, {
      subject: "Second",
      category: "TECHNICAL",
      priority: "HIGH",
    });
    expect(second.status).toBe(201);
    expect(second.body.ticket.reference).toBe("RX-00002");
    expect(second.body.ticket.category).toBe("TECHNICAL");
    expect(second.body.ticket.priority).toBe("HIGH");
    expect(second.body.ticket.creator.userId).not.toBe(owner.res.body.user.id);

    const audits = await prisma.auditLog.findMany({
      where: { businessId, action: "TICKET_CREATED" },
    });
    expect(audits).toHaveLength(2);
  });

  it("rejects archived and cross-business customers", async () => {
    const ownerA = await registerOwner({ businessName: "Biz A" });
    const ownerB = await registerOwner({ businessName: "Biz B" });
    const customerId = await createCustomer(ownerA.agent);

    // Archive the customer as owner A.
    const archived = await send(ownerA.agent, "post", `/api/v1/customers/${customerId}/archive`);
    expect(archived.status).toBe(200);

    const onArchived = await createTicket(ownerA.agent, customerId);
    expect(onArchived.status).toBe(409);
    expect(onArchived.body.error.code).toBe("CUSTOMER_ARCHIVED");

    // Customer belongs to business A; business B cannot reference it.
    const otherBizCustomer = await createCustomer(ownerB.agent);
    const crossTenant = await createTicket(ownerA.agent, otherBizCustomer);
    expect(crossTenant.status).toBe(404);
    expect(crossTenant.body.error.code).toBe("CUSTOMER_NOT_FOUND");

    const missing = await createTicket(ownerA.agent, "does-not-exist");
    expect(missing.status).toBe(404);
  });

  it("validates assignee must be an active same-business agent", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    await addAgent(owner.agent);
    const customerId = await createCustomer(owner.agent);
    const membershipId = await agentMembershipId(businessId);

    const ok = await createTicket(owner.agent, customerId, { assigneeId: membershipId });
    expect(ok.status).toBe(201);
    expect(ok.body.ticket.assignee.membershipId).toBe(membershipId);
    expect(ok.body.ticket.assignee.name).toBe("Invited Agent");

    // Owner membership is not an AGENT and cannot be assigned.
    const ownerMembership = await prisma.membership.findFirstOrThrow({
      where: { businessId, role: "OWNER" },
    });
    const ownerAssign = await createTicket(owner.agent, customerId, {
      assigneeId: ownerMembership.id,
    });
    expect(ownerAssign.status).toBe(404);
    expect(ownerAssign.body.error.code).toBe("ASSIGNEE_NOT_FOUND");

    // Cross-business membership rejected.
    const ownerB = await registerOwner({ businessName: "Biz B" });
    const foreignMembership = await prisma.membership.findFirstOrThrow({
      where: { businessId: ownerB.res.body.business.id },
    });
    const foreign = await createTicket(owner.agent, customerId, {
      assigneeId: foreignMembership.id,
    });
    expect(foreign.status).toBe(404);
    expect(foreign.body.error.code).toBe("ASSIGNEE_NOT_FOUND");

    // Deactivated agent cannot receive assignments (attempted by owner,
    // since a deactivated membership loses workspace access entirely).
    await send(owner.agent, "post", `/api/v1/team/members/${membershipId}/deactivate`);
    const deactivated = await createTicket(owner.agent, customerId, {
      assigneeId: membershipId,
    });
    expect(deactivated.status).toBe(404);
    expect(deactivated.body.error.code).toBe("ASSIGNEE_NOT_FOUND");
  });

  it("rejects invalid payloads with 400", async () => {
    const owner = await registerOwner();
    const customerId = await createCustomer(owner.agent);

    const missingSubject = await send(owner.agent, "post", "/api/v1/tickets", {
      customerId,
      description: "no subject",
    });
    expect(missingSubject.status).toBe(400);
    expect(missingSubject.body.error.code).toBe("VALIDATION_ERROR");

    const smuggledStatus = await send(owner.agent, "post", "/api/v1/tickets", {
      customerId,
      subject: "s",
      description: "d",
      status: "RESOLVED",
    });
    expect(smuggledStatus.status).toBe(400);
  });
});

describe("ticket inbox", () => {
  it("lists tickets with summaries; agents see all business tickets; tenants are isolated", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    const agentSession = await addAgent(owner.agent);
    const customerId = await createCustomer(owner.agent, "Acme Corp");

    const t1 = await createTicket(owner.agent, customerId, { subject: "Alpha issue" });
    const t2 = await createTicket(agentSession, customerId, { subject: "Beta issue" });
    expect(t1.status).toBe(201);
    expect(t2.status).toBe(201);

    const ownerList = await send(owner.agent, "get", "/api/v1/tickets");
    expect(ownerList.status).toBe(200);
    expect(ownerList.body.total).toBe(2);
    expect(ownerList.body.tickets).toHaveLength(2);
    const row = ownerList.body.tickets.find(
      (t: { ticketId: string }) => t.ticketId === t1.body.ticket.ticketId
    );
    expect(row.customer.name).toBe("Acme Corp");
    expect(row.assignee).toBeNull();
    expect(row.description).toBeUndefined();

    const agentList = await send(agentSession, "get", "/api/v1/tickets");
    expect(agentList.status).toBe(200);
    expect(agentList.body.total).toBe(2);

    // Cross-tenant isolation.
    const ownerB = await registerOwner({ businessName: "Biz B" });
    const foreignList = await send(ownerB.agent, "get", "/api/v1/tickets");
    expect(foreignList.body.total).toBe(0);
    const foreignDetail = await send(
      ownerB.agent,
      "get",
      `/api/v1/tickets/${t1.body.ticket.ticketId}`
    );
    expect(foreignDetail.status).toBe(404);
    expect(businessId).toBeTruthy();
  });

  it("supports search, filters, sorting and pagination", async () => {
    const owner = await registerOwner();
    const agentSession = await addAgent(owner.agent);
    const membershipId = await agentMembershipId(owner.res.body.business.id);
    const customerA = await createCustomer(owner.agent, "Alpha Buyer");
    const customerB = await createCustomer(owner.agent, "Beta Buyer");

    const t1 = await createTicket(owner.agent, customerA, {
      subject: "Login broken",
      priority: "URGENT",
      category: "TECHNICAL",
    });
    const t2 = await createTicket(agentSession, customerB, {
      subject: "Invoice question",
      priority: "LOW",
      category: "BILLING",
      assigneeId: membershipId,
    });
    expect(t1.status).toBe(201);
    expect(t2.status).toBe(201);

    // Search by reference.
    const byRef = await send(owner.agent, "get", `/api/v1/tickets?q=${t1.body.ticket.reference}`);
    expect(byRef.body.total).toBe(1);
    expect(byRef.body.tickets[0].ticketId).toBe(t1.body.ticket.ticketId);

    // Search by customer name.
    const byCustomer = await send(owner.agent, "get", "/api/v1/tickets?q=alpha");
    expect(byCustomer.body.total).toBe(1);

    // Filters.
    const urgent = await send(owner.agent, "get", "/api/v1/tickets?priority=URGENT");
    expect(urgent.body.total).toBe(1);
    const billing = await send(owner.agent, "get", "/api/v1/tickets?category=BILLING");
    expect(billing.body.total).toBe(1);
    const assigned = await send(owner.agent, "get", `/api/v1/tickets?assigneeId=${membershipId}`);
    expect(assigned.body.total).toBe(1);
    const unassigned = await send(owner.agent, "get", "/api/v1/tickets?assigneeId=unassigned");
    expect(unassigned.body.total).toBe(1);
    const byCustomerFilter = await send(
      owner.agent,
      "get",
      `/api/v1/tickets?customerId=${customerB}`
    );
    expect(byCustomerFilter.body.total).toBe(1);

    // Sorting: createdAt asc → first ticket first.
    const asc = await send(owner.agent, "get", "/api/v1/tickets?sortBy=createdAt&sortDir=asc");
    expect(asc.body.tickets[0].ticketId).toBe(t1.body.ticket.ticketId);
    const desc = await send(owner.agent, "get", "/api/v1/tickets?sortBy=createdAt&sortDir=desc");
    expect(desc.body.tickets[0].ticketId).toBe(t2.body.ticket.ticketId);

    // Pagination.
    const page1 = await send(owner.agent, "get", "/api/v1/tickets?page=1&pageSize=1");
    expect(page1.body.tickets).toHaveLength(1);
    expect(page1.body.total).toBe(2);
    const page2 = await send(owner.agent, "get", "/api/v1/tickets?page=2&pageSize=1");
    expect(page2.body.tickets).toHaveLength(1);
    expect(page2.body.tickets[0].ticketId).not.toBe(page1.body.tickets[0].ticketId);

    // Invalid filter values rejected.
    const bad = await send(owner.agent, "get", "/api/v1/tickets?status=NOPE");
    expect(bad.status).toBe(400);
  });
});

describe("ticket detail and edits", () => {
  it("returns full detail with customer, assignee, creator and ordered notes", async () => {
    const owner = await registerOwner();
    const agentSession = await addAgent(owner.agent);
    const businessId = owner.res.body.business.id;
    const membershipId = await agentMembershipId(businessId);
    const customerId = await createCustomer(owner.agent);

    const created = await createTicket(owner.agent, customerId, {
      assigneeId: membershipId,
      subject: "Detail check",
      description: "Full description",
      category: "ACCOUNT",
    });
    const ticketId = created.body.ticket.ticketId;

    await send(agentSession, "post", `/api/v1/tickets/${ticketId}/notes`, {
      body: "first note",
    });
    await send(owner.agent, "post", `/api/v1/tickets/${ticketId}/notes`, {
      body: "second note",
    });

    const detail = await send(owner.agent, "get", `/api/v1/tickets/${ticketId}`);
    expect(detail.status).toBe(200);
    const ticket = detail.body.ticket;
    expect(ticket.description).toBe("Full description");
    expect(ticket.assignee.membershipId).toBe(membershipId);
    expect(ticket.creator.userId).toBe(owner.res.body.user.id);
    expect(ticket.notes).toHaveLength(2);
    expect(ticket.notes[0].body).toBe("first note");
    expect(ticket.notes[1].body).toBe("second note");
    expect(ticket.notes[0].author.name).toBe("Invited Agent");
    expect(ticket.notes[1].author.name).toBe("Ticket Owner");
    expect(
      new Date(ticket.notes[0].createdAt).getTime()
    ).toBeLessThanOrEqual(new Date(ticket.notes[1].createdAt).getTime());
  });

  it("edits subject, description and category with TICKET_UPDATED audit", async () => {
    const owner = await registerOwner();
    const customerId = await createCustomer(owner.agent);
    const created = await createTicket(owner.agent, customerId, { category: "GENERAL" });
    const ticketId = created.body.ticket.ticketId;
    const businessId = owner.res.body.business.id;

    const edited = await send(owner.agent, "patch", `/api/v1/tickets/${ticketId}`, {
      subject: "Updated subject",
      category: null,
    });
    expect(edited.status).toBe(200);
    expect(edited.body.ticket.subject).toBe("Updated subject");
    expect(edited.body.ticket.category).toBeNull();
    expect(edited.body.ticket.description).toBe("Something is broken");

    const audits = await auditActions(businessId, ticketId);
    const updateAudit = audits.find((a) => a.action === "TICKET_UPDATED");
    expect(updateAudit).toBeTruthy();
    expect(updateAudit!.metadata).toEqual({
      ticketId,
      changedFields: ["subject", "category"],
    });
    // No ticket text leaks into audit metadata.
    expect(JSON.stringify(updateAudit!.metadata)).not.toContain("Updated subject");

    // No-op edit produces no additional audit record.
    const noop = await send(owner.agent, "patch", `/api/v1/tickets/${ticketId}`, {
      subject: "Updated subject",
    });
    expect(noop.status).toBe(200);
    const auditsAfter = await auditActions(businessId, ticketId);
    expect(auditsAfter.filter((a) => a.action === "TICKET_UPDATED")).toHaveLength(1);
  });

  it("changes status including reopen, and priority, with audits", async () => {
    const owner = await registerOwner();
    const customerId = await createCustomer(owner.agent);
    const created = await createTicket(owner.agent, customerId);
    const ticketId = created.body.ticket.ticketId;
    const businessId = owner.res.body.business.id;

    const inProgress = await send(owner.agent, "post", `/api/v1/tickets/${ticketId}/status`, {
      status: "IN_PROGRESS",
    });
    expect(inProgress.status).toBe(200);
    expect(inProgress.body.ticket.status).toBe("IN_PROGRESS");

    const resolved = await send(owner.agent, "post", `/api/v1/tickets/${ticketId}/status`, {
      status: "RESOLVED",
    });
    expect(resolved.body.ticket.status).toBe("RESOLVED");

    // Reopen to OPEN without requiring a note.
    const reopened = await send(owner.agent, "post", `/api/v1/tickets/${ticketId}/status`, {
      status: "OPEN",
    });
    expect(reopened.status).toBe(200);
    expect(reopened.body.ticket.status).toBe("OPEN");

    const priority = await send(owner.agent, "post", `/api/v1/tickets/${ticketId}/priority`, {
      priority: "URGENT",
    });
    expect(priority.status).toBe(200);
    expect(priority.body.ticket.priority).toBe("URGENT");

    const audits = await auditActions(businessId, ticketId);
    const statusAudits = audits.filter((a) => a.action === "TICKET_STATUS_CHANGED");
    expect(statusAudits).toHaveLength(3);
    expect(statusAudits[0].metadata).toMatchObject({ from: "OPEN", to: "IN_PROGRESS" });
    expect(statusAudits[2].metadata).toMatchObject({ from: "RESOLVED", to: "OPEN" });
    const priorityAudit = audits.find((a) => a.action === "TICKET_PRIORITY_CHANGED");
    expect(priorityAudit!.metadata).toMatchObject({ from: "MEDIUM", to: "URGENT" });

    // Same-value status is a no-op without audit.
    const noop = await send(owner.agent, "post", `/api/v1/tickets/${ticketId}/status`, {
      status: "OPEN",
    });
    expect(noop.status).toBe(200);
    const auditsAfter = await auditActions(businessId, ticketId);
    expect(auditsAfter.filter((a) => a.action === "TICKET_STATUS_CHANGED")).toHaveLength(3);
  });

  it("assigns, reassigns and unassigns with TICKET_ASSIGNED audits", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    const agentA = await addAgent(owner.agent, "Agent A");
    const agentB = await addAgent(owner.agent, "Agent B");
    const membershipA = await prisma.membership.findFirstOrThrow({
      where: { businessId, role: "AGENT", status: "ACTIVE", user: { name: "Agent A" } },
    });
    const membershipB = await prisma.membership.findFirstOrThrow({
      where: { businessId, role: "AGENT", status: "ACTIVE", user: { name: "Agent B" } },
    });
    const customerId = await createCustomer(owner.agent);
    const created = await createTicket(owner.agent, customerId);
    const ticketId = created.body.ticket.ticketId;

    // Agent self-assigns.
    const selfAssign = await send(agentA, "post", `/api/v1/tickets/${ticketId}/assignment`, {
      assigneeId: membershipA.id,
    });
    expect(selfAssign.status).toBe(200);
    expect(selfAssign.body.ticket.assignee.membershipId).toBe(membershipA.id);

    // Agent reassigns to another agent.
    const reassign = await send(agentA, "post", `/api/v1/tickets/${ticketId}/assignment`, {
      assigneeId: membershipB.id,
    });
    expect(reassign.status).toBe(200);
    expect(reassign.body.ticket.assignee.membershipId).toBe(membershipB.id);

    // Unassign with null.
    const unassign = await send(owner.agent, "post", `/api/v1/tickets/${ticketId}/assignment`, {
      assigneeId: null,
    });
    expect(unassign.status).toBe(200);
    expect(unassign.body.ticket.assignee).toBeNull();

    const audits = await auditActions(businessId, ticketId);
    const assignAudits = audits.filter((a) => a.action === "TICKET_ASSIGNED");
    expect(assignAudits).toHaveLength(3);
    expect(assignAudits[0].metadata).toMatchObject({ from: null, to: membershipA.id });
    expect(assignAudits[1].metadata).toMatchObject({ from: membershipA.id, to: membershipB.id });
    expect(assignAudits[2].metadata).toMatchObject({ from: membershipB.id, to: null });
    void agentB;
  });

  it("rejects assignment to inactive agents and cross-tenant tickets", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    const agentSession = await addAgent(owner.agent);
    const membershipId = await agentMembershipId(businessId);
    const customerId = await createCustomer(owner.agent);
    const created = await createTicket(owner.agent, customerId);
    const ticketId = created.body.ticket.ticketId;

    await send(owner.agent, "post", `/api/v1/team/members/${membershipId}/deactivate`);
    const inactive = await send(owner.agent, "post", `/api/v1/tickets/${ticketId}/assignment`, {
      assigneeId: membershipId,
    });
    expect(inactive.status).toBe(404);
    expect(inactive.body.error.code).toBe("ASSIGNEE_NOT_FOUND");

    const ownerB = await registerOwner({ businessName: "Biz B" });
    const foreign = await send(
      ownerB.agent,
      "post",
      `/api/v1/tickets/${ticketId}/assignment`,
      { assigneeId: membershipId }
    );
    expect(foreign.status).toBe(404);
    void agentSession;
  });
});

describe("ticket edit concurrency", () => {
  it("allows concurrent PATCHes to different fields; both audits stay accurate", async () => {
    const owner = await registerOwner();
    const customerId = await createCustomer(owner.agent);
    const created = await createTicket(owner.agent, customerId, {
      subject: "Original",
      description: "Original body",
    });
    const ticketId = created.body.ticket.ticketId;
    const businessId = owner.res.body.business.id;

    const [resA, resB] = await Promise.all([
      send(owner.agent, "patch", `/api/v1/tickets/${ticketId}`, {
        subject: "Subject by A",
      }),
      send(owner.agent, "patch", `/api/v1/tickets/${ticketId}`, {
        description: "Description by B",
      }),
    ]);

    // Disjoint fields never conflict, regardless of interleaving.
    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);

    const detail = await send(owner.agent, "get", `/api/v1/tickets/${ticketId}`);
    expect(detail.body.ticket.subject).toBe("Subject by A");
    expect(detail.body.ticket.description).toBe("Description by B");

    const audits = (await auditActions(businessId, ticketId)).filter(
      (a) => a.action === "TICKET_UPDATED"
    );
    expect(audits).toHaveLength(2);
    const fieldSets = audits
      .map((a) => (a.metadata as { changedFields: string[] }).changedFields)
      .map((fields) => [...fields].sort().join(","))
      .sort();
    expect(fieldSets).toEqual(["description", "subject"]);
  });

  it("prevents stale audits on concurrent same-field PATCHes", async () => {
    const owner = await registerOwner();
    const customerId = await createCustomer(owner.agent);
    const created = await createTicket(owner.agent, customerId, {
      subject: "Before",
    });
    const ticketId = created.body.ticket.ticketId;
    const businessId = owner.res.body.business.id;

    const [resA, resB] = await Promise.all([
      send(owner.agent, "patch", `/api/v1/tickets/${ticketId}`, {
        subject: "Concurrent value",
      }),
      send(owner.agent, "patch", `/api/v1/tickets/${ticketId}`, {
        subject: "Concurrent value",
      }),
    ]);

    // Interleavings: both succeed (second becomes a no-op or sequential
    // write of the same value), or one wins and the other gets 409.
    const statuses = [resA.status, resB.status].sort();
    expect(statuses.every((s) => s === 200 || s === 409)).toBe(true);
    expect(statuses).toContain(200);

    const detail = await send(owner.agent, "get", `/api/v1/tickets/${ticketId}`);
    expect(detail.body.ticket.subject).toBe("Concurrent value");

    // At most one real change can be audited — never a phantom duplicate.
    const audits = (await auditActions(businessId, ticketId)).filter(
      (a) => a.action === "TICKET_UPDATED"
    );
    expect(audits.length).toBeLessThanOrEqual(1);
    for (const audit of audits) {
      expect(audit.metadata).toEqual({
        ticketId,
        changedFields: ["subject"],
      });
    }
  });
});

describe("internal notes", () => {
  it("appends notes transactionally with audit and author summary", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    const customerId = await createCustomer(owner.agent);
    const created = await createTicket(owner.agent, customerId);
    const ticketId = created.body.ticket.ticketId;

    const note = await send(owner.agent, "post", `/api/v1/tickets/${ticketId}/notes`, {
      body: "Internal only note",
    });
    expect(note.status).toBe(201);
    expect(note.body.note.body).toBe("Internal only note");
    expect(note.body.note.author.userId).toBe(owner.res.body.user.id);

    const audits = await auditActions(businessId, ticketId);
    const noteAudit = audits.find((a) => a.action === "TICKET_NOTE_ADDED");
    expect(noteAudit).toBeTruthy();
    expect(JSON.stringify(noteAudit!.metadata)).not.toContain("Internal only note");

    // Notes are append-only: no update/delete endpoints exist.
    const updateAttempt = await send(
      owner.agent,
      "patch",
      `/api/v1/tickets/${ticketId}/notes/${note.body.note.noteId}`,
      { body: "changed" }
    );
    expect(updateAttempt.status).toBe(404);
  });

  it("rejects notes on missing or cross-tenant tickets and empty bodies", async () => {
    const owner = await registerOwner();
    const customerId = await createCustomer(owner.agent);
    const created = await createTicket(owner.agent, customerId);
    const ticketId = created.body.ticket.ticketId;

    const empty = await send(owner.agent, "post", `/api/v1/tickets/${ticketId}/notes`, {
      body: "   ",
    });
    expect(empty.status).toBe(400);

    const missing = await send(owner.agent, "post", "/api/v1/tickets/nope/notes", {
      body: "hi",
    });
    expect(missing.status).toBe(404);

    const ownerB = await registerOwner({ businessName: "Biz B" });
    const foreign = await send(ownerB.agent, "post", `/api/v1/tickets/${ticketId}/notes`, {
      body: "hi",
    });
    expect(foreign.status).toBe(404);
  });
});

describe("customer ticket integration", () => {
  it("exposes ticket stats and lastTicketInteractionAt on customer detail", async () => {
    const owner = await registerOwner();
    const customerId = await createCustomer(owner.agent, "Stats Customer");

    const empty = await send(owner.agent, "get", `/api/v1/customers/${customerId}`);
    expect(empty.status).toBe(200);
    expect(empty.body.customer.ticketStats).toEqual({
      total: 0,
      open: 0,
      inProgress: 0,
      waiting: 0,
      resolved: 0,
    });
    expect(empty.body.customer.lastTicketInteractionAt).toBeNull();

    const t1 = await createTicket(owner.agent, customerId, { subject: "One" });
    const t2 = await createTicket(owner.agent, customerId, { subject: "Two" });
    await send(owner.agent, "post", `/api/v1/tickets/${t2.body.ticket.ticketId}/status`, {
      status: "RESOLVED",
    });

    const detail = await send(owner.agent, "get", `/api/v1/customers/${customerId}`);
    expect(detail.body.customer.ticketStats.total).toBe(2);
    expect(detail.body.customer.ticketStats.open).toBe(1);
    expect(detail.body.customer.ticketStats.resolved).toBe(1);
    expect(detail.body.customer.lastTicketInteractionAt).toBeTruthy();

    // A note bumps lastTicketInteractionAt even though ticket.updatedAt is unchanged.
    const before = new Date(detail.body.customer.lastTicketInteractionAt).getTime();
    await new Promise((r) => setTimeout(r, 20));
    await send(owner.agent, "post", `/api/v1/tickets/${t1.body.ticket.ticketId}/notes`, {
      body: "note bumps interaction",
    });
    const after = await send(owner.agent, "get", `/api/v1/customers/${customerId}`);
    const afterTime = new Date(after.body.customer.lastTicketInteractionAt).getTime();
    expect(afterTime).toBeGreaterThan(before);
    void t1;
  });

  it("serves paginated customer ticket history with tenant and role isolation", async () => {
    const owner = await registerOwner();
    const agentSession = await addAgent(owner.agent);
    const customerA = await createCustomer(owner.agent, "History A");
    const customerB = await createCustomer(owner.agent, "History B");
    await createTicket(owner.agent, customerA, { subject: "A1" });
    await createTicket(owner.agent, customerA, { subject: "A2" });
    await createTicket(owner.agent, customerB, { subject: "B1" });

    const history = await send(owner.agent, "get", `/api/v1/customers/${customerA}/tickets`);
    expect(history.status).toBe(200);
    expect(history.body.total).toBe(2);
    expect(history.body.tickets.every((t: { customer: { customerId: string } }) =>
      t.customer.customerId === customerA
    )).toBe(true);

    const agentHistory = await send(agentSession, "get", `/api/v1/customers/${customerA}/tickets`);
    expect(agentHistory.status).toBe(200);
    expect(agentHistory.body.total).toBe(2);

    // Cross-tenant customer → 404.
    const ownerB = await registerOwner({ businessName: "Biz B" });
    const foreign = await send(ownerB.agent, "get", `/api/v1/customers/${customerA}/tickets`);
    expect(foreign.status).toBe(404);

    // Archived customer: OWNER retains access, AGENT gets 404.
    await send(owner.agent, "post", `/api/v1/customers/${customerA}/archive`);
    const ownerArchived = await send(owner.agent, "get", `/api/v1/customers/${customerA}/tickets`);
    expect(ownerArchived.status).toBe(200);
    const agentArchived = await send(agentSession, "get", `/api/v1/customers/${customerA}/tickets`);
    expect(agentArchived.status).toBe(404);

    // Archived customers cannot receive new tickets but history remains.
    const newTicket = await createTicket(owner.agent, customerA);
    expect(newTicket.status).toBe(409);
    const stillThere = await send(owner.agent, "get", `/api/v1/customers/${customerA}/tickets`);
    expect(stillThere.body.total).toBe(2);
  });
});

describe("team agents endpoint", () => {
  it("lists only active agents of the caller's business for OWNER and AGENT", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    const agentSession = await addAgent(owner.agent, "Agent One");
    await addAgent(owner.agent, "Agent Two");

    const ownerList = await send(owner.agent, "get", "/api/v1/team/agents");
    expect(ownerList.status).toBe(200);
    expect(ownerList.body.agents).toHaveLength(2);
    expect(ownerList.body.agents.every((a: { name: string }) => a.name.startsWith("Agent"))).toBe(true);

    const agentList = await send(agentSession, "get", "/api/v1/team/agents");
    expect(agentList.status).toBe(200);
    expect(agentList.body.agents).toHaveLength(2);

    // Deactivated agents are excluded.
    const membership = await prisma.membership.findFirstOrThrow({
      where: { businessId, role: "AGENT", status: "ACTIVE", user: { name: "Agent One" } },
    });
    await send(owner.agent, "post", `/api/v1/team/members/${membership.id}/deactivate`);
    const afterDeactivate = await send(owner.agent, "get", "/api/v1/team/agents");
    expect(afterDeactivate.body.agents).toHaveLength(1);

    // Other businesses' agents never appear.
    const ownerB = await registerOwner({ businessName: "Biz B" });
    await addAgent(ownerB.agent, "Foreign Agent");
    const isolated = await send(owner.agent, "get", "/api/v1/team/agents");
    expect(isolated.body.agents).toHaveLength(1);
    expect(isolated.body.agents[0].name).toBe("Agent Two");
  });

  it("requires authentication", async () => {
    const res = await request(app).get("/api/v1/team/agents");
    expect(res.status).toBe(401);
  });
});

describe("ticket rate limiting", () => {
  it("limits ticket mutations to 60 requests per 15 minutes per IP", async () => {
    const owner = await registerOwner();
    const customerId = await createCustomer(owner.agent);
    const created = await createTicket(owner.agent, customerId);
    const ticketId = created.body.ticket.ticketId;

    // Fixed IP shares one rate-limit bucket across all mutation attempts.
    const fixedIp = "10.77.0.1";
    const mutate = () =>
      request(app)
        .patch(`/api/v1/tickets/${ticketId}`)
        .set("X-Forwarded-For", fixedIp)
        .set("Origin", ALLOWED_ORIGIN)
        .send({ subject: "rate limited" });

    let lastStatus = 0;
    for (let i = 0; i < 61; i++) {
      const res = await mutate();
      lastStatus = res.status;
      if (res.status === 429) break;
    }
    expect(lastStatus).toBe(429);

    // Read endpoints carry no mutation limiter.
    const listRes = await send(owner.agent, "get", "/api/v1/tickets");
    expect(listRes.status).toBe(200);
  });
});

describe("staff-create access link (Phase 6 §8.7)", () => {
  function rawTokenFromAccessUrl(accessUrl: string): string {
    const token = new URL(accessUrl).searchParams.get("token");
    expect(token).toBeTruthy();
    return token as string;
  }

  it("issues exactly one STAFF_CREATE link with one-time URL, hash-only persistence and audit", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    const ownerUserId = owner.res.body.user.id;
    const customerId = await createCustomer(owner.agent);

    const res = await createTicket(owner.agent, customerId);
    expect(res.status).toBe(201);
    const ticketId = res.body.ticket.ticketId as string;

    // One-time disclosure: URL + expiry in the creation response only.
    expect(res.body.access.url).toContain("/support/access?token=");
    expect(res.body.access.expiresAt).toBeTruthy();
    const rawToken = rawTokenFromAccessUrl(res.body.access.url as string);
    const expiresAt = new Date(res.body.access.expiresAt as string);
    const ttlMs = expiresAt.getTime() - Date.now();
    expect(ttlMs).toBeGreaterThan(29 * 24 * 60 * 60 * 1000);
    expect(ttlMs).toBeLessThanOrEqual(30 * 24 * 60 * 60 * 1000);

    // Exactly one token, STAFF_CREATE, ACTIVE, hash-only persistence.
    const links = await prisma.customerAccessToken.findMany({ where: { ticketId } });
    expect(links).toHaveLength(1);
    const link = links[0];
    expect(link.source).toBe("STAFF_CREATE");
    expect(link.status).toBe("ACTIVE");
    expect(link.customerId).toBe(customerId);
    expect(link.businessId).toBe(businessId);
    expect(link.createdByUserId).toBe(ownerUserId);
    expect(link.tokenHash).toBe(hashToken(rawToken));
    expect(link.tokenHash).not.toBe(rawToken);
    expect(link.expiresAt.getTime()).toBe(expiresAt.getTime());

    // Audit: TICKET_CREATED + CUSTOMER_ACCESS_ISSUED, safe metadata only.
    const audits = await prisma.auditLog.findMany({
      where: { businessId, targetId: ticketId },
      orderBy: { createdAt: "asc" },
    });
    const issueAudit = audits.find((a) => a.action === "CUSTOMER_ACCESS_ISSUED");
    expect(issueAudit).toBeTruthy();
    expect(issueAudit!.actorUserId).toBe(ownerUserId);
    expect(issueAudit!.metadata).toEqual({
      accessLinkId: link.id,
      source: "STAFF_CREATE",
    });
    const auditJson = JSON.stringify(audits.map((a) => a.metadata));
    expect(auditJson).not.toContain(rawToken);
    expect(auditJson).not.toContain(res.body.access.url);
    expect(auditJson).not.toContain(link.tokenHash);

    // Later reads never disclose the raw token or URL.
    const detail = await send(owner.agent, "get", `/api/v1/tickets/${ticketId}`);
    expect(detail.status).toBe(200);
    expect(JSON.stringify(detail.body)).not.toContain(rawToken);
    expect(JSON.stringify(detail.body)).not.toContain("accessUrl");

    const list = await send(owner.agent, "get", `/api/v1/tickets/${ticketId}/access-links`);
    expect(list.status).toBe(200);
    expect(list.body.accessLinks).toHaveLength(1);
    expect(list.body.accessLinks[0].source).toBe("STAFF_CREATE");
    expect(list.body.accessLinks[0].status).toBe("ACTIVE");
    const listJson = JSON.stringify(list.body);
    expect(listJson).not.toContain(rawToken);
    expect(listJson).not.toContain(res.body.access.url);
    expect(listJson).not.toContain(link.tokenHash);

    // The disclosed URL is usable: exchange yields a customer session.
    const exchange = await send(
      request.agent(app),
      "post",
      "/api/v1/portal/session/exchange",
      { token: rawToken }
    );
    expect(exchange.status).toBe(200);
    expect(exchange.body.ticketId).toBe(ticketId);
  });

  it("preserves manual issue/reissue/revoke lifecycle after auto-issuance", async () => {
    const owner = await registerOwner();
    const customerId = await createCustomer(owner.agent);
    const res = await createTicket(owner.agent, customerId);
    const ticketId = res.body.ticket.ticketId as string;

    const autoLink = await prisma.customerAccessToken.findFirstOrThrow({
      where: { ticketId },
    });

    // Manual issue is still refused while the auto-issued link is ACTIVE.
    const issue = await send(owner.agent, "post", `/api/v1/tickets/${ticketId}/access-links`);
    expect(issue.status).toBe(409);
    expect(issue.body.error.code).toBe("ACCESS_LINK_ACTIVE_EXISTS");

    // Reissue rotates: old STAFF_CREATE link revoked, new STAFF_REISSUED link.
    const reissue = await send(
      owner.agent,
      "post",
      `/api/v1/tickets/${ticketId}/access-links/reissue`
    );
    expect(reissue.status).toBe(200);
    expect(reissue.body.accessLink.accessLinkId).not.toBe(autoLink.id);
    expect(reissue.body.accessLink.source).toBe("STAFF_REISSUED");
    expect(reissue.body.accessUrl).toContain("/support/access?token=");
    const rotated = await prisma.customerAccessToken.findUniqueOrThrow({
      where: { id: autoLink.id },
    });
    expect(rotated.status).toBe("REVOKED");
    expect(rotated.revokedAt).not.toBeNull();

    // Revoke still works on the rotated link.
    const newLinkId = reissue.body.accessLink.accessLinkId as string;
    const revoke = await send(
      owner.agent,
      "post",
      `/api/v1/tickets/${ticketId}/access-links/${newLinkId}/revoke`
    );
    expect(revoke.status).toBe(200);
    const revoked = await prisma.customerAccessToken.findUniqueOrThrow({
      where: { id: newLinkId },
    });
    expect(revoked.status).toBe("REVOKED");

    // After revocation, manual issue succeeds again — unchanged semantics.
    const issueAgain = await send(owner.agent, "post", `/api/v1/tickets/${ticketId}/access-links`);
    expect(issueAgain.status).toBe(201);
    expect(issueAgain.body.accessLink.source).toBe("STAFF_ISSUED");
  });

  it("creates no ticket, token or audit rows when creation fails mid-transaction", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    const customerId = await createCustomer(owner.agent);

    // Fail the CUSTOMER_ACCESS_ISSUED audit insert so the transaction must
    // roll back the ticket AND the access token atomically.
    const fn = "resolvex_inject_fail_staff_create";
    const trigger = "resolvex_trig_fail_staff_create";
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'injected audit failure'; END;
      $$ LANGUAGE plpgsql
    `);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER ${trigger} BEFORE INSERT ON "AuditLog"
      FOR EACH ROW WHEN (NEW.action = 'CUSTOMER_ACCESS_ISSUED'::"AuditAction"
                         AND NEW."businessId" = '${businessId}')
      EXECUTE FUNCTION ${fn}()
    `);
    try {
      const res = await createTicket(owner.agent, customerId);
      expect(res.status).toBe(500);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${trigger} ON "AuditLog"`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${fn}()`);
    }

    expect(await prisma.ticket.count({ where: { businessId } })).toBe(0);
    expect(await prisma.customerAccessToken.count({ where: { businessId } })).toBe(0);
    expect(
      await prisma.auditLog.count({
        where: { businessId, action: { in: ["TICKET_CREATED", "CUSTOMER_ACCESS_ISSUED"] } },
      })
    ).toBe(0);
  });

  it("still rejects archived customers and invalid assignees with no side effects", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id;
    const customerId = await createCustomer(owner.agent);

    const archived = await send(owner.agent, "post", `/api/v1/customers/${customerId}/archive`);
    expect(archived.status).toBe(200);
    const onArchived = await createTicket(owner.agent, customerId);
    expect(onArchived.status).toBe(409);
    expect(onArchived.body.error.code).toBe("CUSTOMER_ARCHIVED");

    const activeCustomerId = await createCustomer(owner.agent);
    const badAssignee = await createTicket(owner.agent, activeCustomerId, {
      assigneeId: "nonexistent-membership",
    });
    expect(badAssignee.status).toBe(404);

    expect(await prisma.ticket.count({ where: { businessId } })).toBe(0);
    expect(await prisma.customerAccessToken.count({ where: { businessId } })).toBe(0);
  });
});
