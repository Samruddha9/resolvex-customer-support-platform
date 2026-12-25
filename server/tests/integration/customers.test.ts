import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import request from "supertest";
import type { Express } from "express";
import type { Agent } from "supertest";
import { prisma } from "../../src/lib/prisma";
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

async function registerOwner(overrides: Record<string, unknown> = {}) {
  const agent = request.agent(app);
  const body = {
    businessName: `Customers ${suffix()}`,
    ownerName: "Customer Owner",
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

async function addAgent(ownerAgent: Agent) {
  const email = `agent-${suffix()}@resolvex.test`;
  const invite = await send(ownerAgent, "post", "/api/v1/team/invitations", { email });
  expect(invite.status).toBe(201);
  const token = new URL(invite.body.invitationUrl as string).searchParams.get("token");
  expect(token).toBeTruthy();
  const agentSession = request.agent(app);
  const accepted = await send(agentSession, "post", "/api/v1/team/invitations/accept", {
    mode: "signup",
    token,
    name: "Invited Agent",
    password: "password123",
  });
  expect(accepted.status).toBe(200);
  trackCreatedUser(accepted.body.user.id);
  return agentSession;
}

async function createCustomer(ownerAgent: Agent, body: Record<string, unknown>) {
  const res = await send(ownerAgent, "post", "/api/v1/customers", body);
  return res;
}

describe("customer CRUD, search and audit", () => {
  it("owner can create name-only and full customers; email is normalized; audit is PII-safe", async () => {
    const owner = await registerOwner();

    const minimal = await createCustomer(owner.agent, { name: "Name Only Person" });
    expect(minimal.status).toBe(201);
    expect(minimal.body.customer.name).toBe("Name Only Person");
    expect(minimal.body.customer.email).toBeNull();
    expect(minimal.body.customer.status).toBe("ACTIVE");
    expect("notes" in minimal.body.customer).toBe(true);

    const full = await createCustomer(owner.agent, {
      name: "  Jane Doe  ",
      email: "  Jane@Example.COM ",
      phone: "+1 555 0100",
      company: "Acme",
      notes: "Prefers email contact",
    });
    expect(full.status).toBe(201);
    expect(full.body.customer.name).toBe("Jane Doe");
    expect(full.body.customer.email).toBe("jane@example.com");

    const audits = await prisma.auditLog.findMany({
      where: {
        businessId: owner.res.body.business.id,
        action: "CUSTOMER_CREATED",
      },
    });
    expect(audits).toHaveLength(2);
    for (const a of audits) {
      expect(a.metadata).toEqual({ customerId: a.targetId });
      expect(JSON.stringify(a.metadata)).not.toContain("Prefers email");
      expect(JSON.stringify(a.metadata)).not.toContain("jane@example.com");
    }
  });

  it("enforces per-workspace email uniqueness including archived customers", async () => {
    const ownerA = await registerOwner({ businessName: "Uniq A" });
    const ownerB = await registerOwner({ businessName: "Uniq B" });
    const sharedEmail = `shared-${suffix()}@resolvex.test`;

    const first = await createCustomer(ownerA.agent, { name: "First", email: sharedEmail.toUpperCase() });
    expect(first.status).toBe(201);
    expect(first.body.customer.email).toBe(sharedEmail.toLowerCase());

    const dupActive = await createCustomer(ownerA.agent, { name: "Dup", email: sharedEmail });
    expect(dupActive.status).toBe(409);
    expect(dupActive.body.error.code).toBe("CUSTOMER_EMAIL_EXISTS");

    // Same email in a different workspace is allowed.
    const otherTenant = await createCustomer(ownerB.agent, { name: "Other", email: sharedEmail });
    expect(otherTenant.status).toBe(201);

    // Archive the original — the email must remain reserved.
    const archived = await send(ownerA.agent, "post", `/api/v1/customers/${first.body.customer.customerId}/archive`);
    expect(archived.status).toBe(200);
    const dupArchived = await createCustomer(ownerA.agent, { name: "Dup2", email: sharedEmail });
    expect(dupArchived.status).toBe(409);
    expect(dupArchived.body.error.code).toBe("CUSTOMER_EMAIL_EXISTS");

    // Multiple name-only customers coexist (NULL emails never conflict).
    const n1 = await createCustomer(ownerA.agent, { name: "No Email 1" });
    const n2 = await createCustomer(ownerA.agent, { name: "No Email 2" });
    expect(n1.status).toBe(201);
    expect(n2.status).toBe(201);
  });

  it("supports case-insensitive name/email search and paginates", async () => {
    const owner = await registerOwner();
    await createCustomer(owner.agent, { name: "Alpha Person", email: `alpha-${suffix()}@resolvex.test`, phone: "SEARCHME-phone", company: "SEARCHME-co", notes: "SEARCHME-notes" });
    await createCustomer(owner.agent, { name: "Beta Person", email: `beta-${suffix()}@resolvex.test` });
    await createCustomer(owner.agent, { name: "Gamma Person" });

    const byName = await send(owner.agent, "get", "/api/v1/customers?q=alpha");
    expect(byName.status).toBe(200);
    expect(byName.body.total).toBe(1);
    expect(byName.body.customers[0].name).toBe("Alpha Person");

    // Search must not match phone, company, or notes.
    const noLeak = await send(owner.agent, "get", "/api/v1/customers?q=SEARCHME");
    expect(noLeak.status).toBe(200);
    expect(noLeak.body.total).toBe(0);

    const page1 = await send(owner.agent, "get", "/api/v1/customers?pageSize=2&page=1");
    const page2 = await send(owner.agent, "get", "/api/v1/customers?pageSize=2&page=2");
    expect(page1.status).toBe(200);
    expect(page1.body.total).toBe(3);
    expect(page1.body.customers).toHaveLength(2);
    expect(page2.body.customers).toHaveLength(1);
    // Newest first: Gamma was created last.
    expect(page1.body.customers[0].name).toBe("Gamma Person");

    const badArchived = await send(owner.agent, "get", "/api/v1/customers?archived=yes");
    expect(badArchived.status).toBe(400);
    expect(badArchived.body.error.code).toBe("VALIDATION_ERROR");

    const oversized = await send(owner.agent, "get", "/api/v1/customers?pageSize=101");
    expect(oversized.status).toBe(400);
  });

  it("supports PATCH semantics: omitted unchanged, null clears, lifecycle fields rejected", async () => {
    const owner = await registerOwner();
    const created = await createCustomer(owner.agent, {
      name: "Patch Person",
      email: `patch-${suffix()}@resolvex.test`,
      phone: "+1 111",
      notes: "secret",
    });
    const id = created.body.customer.customerId;

    const patched = await send(owner.agent, "patch", `/api/v1/customers/${id}`, {
      name: "Patched Name",
      email: null,
      phone: "+1 222",
    });
    expect(patched.status).toBe(200);
    expect(patched.body.customer.name).toBe("Patched Name");
    expect(patched.body.customer.email).toBeNull();
    expect(patched.body.customer.phone).toBe("+1 222");
    expect(patched.body.customer.company).toBeNull();
    expect(patched.body.customer.notes).toBe("secret");

    const lifecycleRejected = await send(owner.agent, "patch", `/api/v1/customers/${id}`, {
      status: "ARCHIVED",
    });
    expect(lifecycleRejected.status).toBe(400);

    const updateAudit = await prisma.auditLog.findFirstOrThrow({
      where: { businessId: owner.res.body.business.id, action: "CUSTOMER_UPDATED", targetId: id },
    });
    const meta = updateAudit.metadata as { customerId: string; changedFields: string[] };
    expect(meta.customerId).toBe(id);
    expect(meta.changedFields.sort()).toEqual(["email", "name", "phone"]);
    expect(JSON.stringify(meta)).not.toContain("secret");
  });

  it("enforces archive/restore lifecycle and audit events", async () => {
    const owner = await registerOwner();
    const created = await createCustomer(owner.agent, { name: "Archive Me" });
    const id = created.body.customer.customerId;

    const archived = await send(owner.agent, "post", `/api/v1/customers/${id}/archive`);
    expect(archived.status).toBe(200);
    expect(archived.body.customer.status).toBe("ARCHIVED");
    expect(archived.body.customer.archivedAt).toBeTruthy();

    // Excluded from default directory, visible via archived filter.
    const activeList = await send(owner.agent, "get", "/api/v1/customers");
    expect(activeList.body.customers.find((c: { customerId: string }) => c.customerId === id)).toBeUndefined();
    const archivedList = await send(owner.agent, "get", "/api/v1/customers?archived=true");
    expect(archivedList.body.customers.map((c: { customerId: string }) => c.customerId)).toContain(id);

    // Archived customers are read-only.
    const patchArchived = await send(owner.agent, "patch", `/api/v1/customers/${id}`, { name: "Nope" });
    expect(patchArchived.status).toBe(409);
    expect(patchArchived.body.error.code).toBe("CUSTOMER_ARCHIVED");

    const rearchive = await send(owner.agent, "post", `/api/v1/customers/${id}/archive`);
    expect(rearchive.status).toBe(409);
    expect(rearchive.body.error.code).toBe("CUSTOMER_ALREADY_ARCHIVED");

    const restored = await send(owner.agent, "post", `/api/v1/customers/${id}/restore`);
    expect(restored.status).toBe(200);
    expect(restored.body.customer.status).toBe("ACTIVE");
    expect(restored.body.customer.archivedAt).toBeNull();

    const restoreAgain = await send(owner.agent, "post", `/api/v1/customers/${id}/restore`);
    expect(restoreAgain.status).toBe(409);
    expect(restoreAgain.body.error.code).toBe("CUSTOMER_NOT_ARCHIVED");

    const actions = await prisma.auditLog.findMany({
      where: {
        businessId: owner.res.body.business.id,
        targetId: id,
        action: { in: ["CUSTOMER_ARCHIVED", "CUSTOMER_RESTORED"] },
      },
      orderBy: { createdAt: "asc" },
    });
    expect(actions.map((a) => a.action)).toEqual(["CUSTOMER_ARCHIVED", "CUSTOMER_RESTORED"]);
  });
});

describe("agent permissions", () => {
  it("agents can list and view customers but never receive notes", async () => {
    const owner = await registerOwner();
    const agentSession = await addAgent(owner.agent);
    const created = await createCustomer(owner.agent, {
      name: "Agent Visible",
      notes: "owner-only-secret",
    });
    const id = created.body.customer.customerId;

    const list = await send(agentSession, "get", "/api/v1/customers");
    expect(list.status).toBe(200);
    expect(list.body.customers.some((c: { customerId: string }) => c.customerId === id)).toBe(true);
    expect(JSON.stringify(list.body)).not.toContain("owner-only-secret");

    const detail = await send(agentSession, "get", `/api/v1/customers/${id}`);
    expect(detail.status).toBe(200);
    expect("notes" in detail.body.customer).toBe(false);
  });

  it("rejects every agent mutation with 403 FORBIDDEN", async () => {
    const owner = await registerOwner();
    const agentSession = await addAgent(owner.agent);
    const created = await createCustomer(owner.agent, { name: "Protected" });
    const id = created.body.customer.customerId;

    const post = await send(agentSession, "post", "/api/v1/customers", { name: "Agent Create" });
    expect(post.status).toBe(403);
    expect(post.body.error.code).toBe("FORBIDDEN");

    const patch = await send(agentSession, "patch", `/api/v1/customers/${id}`, { name: "Agent Edit" });
    expect(patch.status).toBe(403);
    expect(patch.body.error.code).toBe("FORBIDDEN");

    const archive = await send(agentSession, "post", `/api/v1/customers/${id}/archive`);
    expect(archive.status).toBe(403);
    expect(archive.body.error.code).toBe("FORBIDDEN");

    const restore = await send(agentSession, "post", `/api/v1/customers/${id}/restore`);
    expect(restore.status).toBe(403);
    expect(restore.body.error.code).toBe("FORBIDDEN");
  });

  it("blocks agent access to archived customers at list and detail level", async () => {
    const owner = await registerOwner();
    const agentSession = await addAgent(owner.agent);
    const created = await createCustomer(owner.agent, { name: "Soon Archived", notes: "hidden" });
    const id = created.body.customer.customerId;
    await send(owner.agent, "post", `/api/v1/customers/${id}/archive`);

    const archivedList = await send(agentSession, "get", "/api/v1/customers?archived=true");
    expect(archivedList.status).toBe(403);
    expect(archivedList.body.error.code).toBe("FORBIDDEN");

    const detail = await send(agentSession, "get", `/api/v1/customers/${id}`);
    expect(detail.status).toBe(404);
    expect(detail.body.error.code).toBe("CUSTOMER_NOT_FOUND");

    const defaultList = await send(agentSession, "get", "/api/v1/customers");
    expect(defaultList.body.customers.find((c: { customerId: string }) => c.customerId === id)).toBeUndefined();
  });
});

describe("tenant isolation and authentication", () => {
  it("returns 404 for cross-workspace customer access on every endpoint", async () => {
    const ownerA = await registerOwner({ businessName: "Tenant A" });
    const ownerB = await registerOwner({ businessName: "Tenant B" });
    const created = await createCustomer(ownerA.agent, { name: "Tenant A Customer" });
    const id = created.body.customer.customerId;

    const get = await send(ownerB.agent, "get", `/api/v1/customers/${id}`);
    expect(get.status).toBe(404);
    expect(get.body.error.code).toBe("CUSTOMER_NOT_FOUND");

    const patch = await send(ownerB.agent, "patch", `/api/v1/customers/${id}`, { name: "Hijack" });
    expect(patch.status).toBe(404);

    const archive = await send(ownerB.agent, "post", `/api/v1/customers/${id}/archive`);
    expect(archive.status).toBe(404);

    const restore = await send(ownerB.agent, "post", `/api/v1/customers/${id}/restore`);
    expect(restore.status).toBe(404);

    // Tenant B's list must not contain tenant A's customer.
    const list = await send(ownerB.agent, "get", "/api/v1/customers");
    expect(list.body.customers.find((c: { customerId: string }) => c.customerId === id)).toBeUndefined();
  });

  it("rejects unauthenticated requests", async () => {
    const anon = request.agent(app);
    const list = await send(anon, "get", "/api/v1/customers");
    expect(list.status).toBe(401);

    const create = await send(anon, "post", "/api/v1/customers", { name: "Anon" });
    expect(create.status).toBe(401);
  });
});

describe("phase 4c corrections", () => {
  it("normalizes empty or whitespace-only optional fields to null", async () => {
    const owner = await registerOwner();
    const res = await createCustomer(owner.agent, {
      name: "Empty Fields",
      email: "   ",
      phone: "   ",
      company: "",
      notes: "  \t ",
    });
    expect(res.status).toBe(201);
    expect(res.body.customer.email).toBeNull();
    expect(res.body.customer.phone).toBeNull();
    expect(res.body.customer.company).toBeNull();
    expect(res.body.customer.notes).toBeNull();
  });

  it("rejects PATCH to an email owned by another customer in the workspace", async () => {
    const owner = await registerOwner();
    const s = suffix();
    const first = await createCustomer(owner.agent, { name: "First", email: `first-${s}@resolvex.test` });
    const second = await createCustomer(owner.agent, { name: "Second", email: `second-${s}@resolvex.test` });
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);

    const conflict = await send(owner.agent, "patch", `/api/v1/customers/${second.body.customer.customerId}`, {
      email: `FIRST-${s}@resolvex.test`,
    });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe("CUSTOMER_EMAIL_EXISTS");

    // Setting the same email on its own record is a no-op, not a conflict.
    const same = await send(owner.agent, "patch", `/api/v1/customers/${first.body.customer.customerId}`, {
      email: `first-${s}@resolvex.test`,
    });
    expect(same.status).toBe(200);
  });

  it("archived=false returns only active customers; archived=true excludes active", async () => {
    const owner = await registerOwner();
    const active = await createCustomer(owner.agent, { name: "Still Active" });
    const toArchive = await createCustomer(owner.agent, { name: "Going Archived" });
    await send(owner.agent, "post", `/api/v1/customers/${toArchive.body.customer.customerId}/archive`);

    const activeOnly = await send(owner.agent, "get", "/api/v1/customers?archived=false");
    expect(activeOnly.status).toBe(200);
    const activeIds = activeOnly.body.customers.map((c: { customerId: string }) => c.customerId);
    expect(activeIds).toContain(active.body.customer.customerId);
    expect(activeIds).not.toContain(toArchive.body.customer.customerId);

    const archivedOnly = await send(owner.agent, "get", "/api/v1/customers?archived=true");
    expect(archivedOnly.status).toBe(200);
    const archivedIds = archivedOnly.body.customers.map((c: { customerId: string }) => c.customerId);
    expect(archivedIds).toContain(toArchive.body.customer.customerId);
    expect(archivedIds).not.toContain(active.body.customer.customerId);
    expect(archivedOnly.body.customers.every((c: { status: string }) => c.status === "ARCHIVED")).toBe(true);
  });

  it("no-op PATCH does not update updatedAt or create an audit event", async () => {
    const owner = await registerOwner();
    const created = await createCustomer(owner.agent, { name: "No Op", phone: "+1 000" });
    const id = created.body.customer.customerId;
    const before = created.body.customer.updatedAt as string;

    const noop = await send(owner.agent, "patch", `/api/v1/customers/${id}`, {});
    expect(noop.status).toBe(200);
    expect(noop.body.customer.updatedAt).toBe(before);
    expect(noop.body.customer.name).toBe("No Op");

    // PATCH supplying the same values is also a no-op.
    const sameValues = await send(owner.agent, "patch", `/api/v1/customers/${id}`, {
      name: "No Op",
      phone: "+1 000",
    });
    expect(sameValues.status).toBe(200);
    expect(sameValues.body.customer.updatedAt).toBe(before);

    const updateAudits = await prisma.auditLog.count({
      where: {
        businessId: owner.res.body.business.id,
        action: "CUSTOMER_UPDATED",
        targetId: id,
      },
    });
    expect(updateAudits).toBe(0);

    const dbRecord = await prisma.customer.findUniqueOrThrow({ where: { id } });
    expect(dbRecord.updatedAt.toISOString()).toBe(new Date(before).toISOString());
  });

  it("genuine PATCH changes still update the record and audit", async () => {
    const owner = await registerOwner();
    const created = await createCustomer(owner.agent, { name: "Real Change" });
    const id = created.body.customer.customerId;

    const patched = await send(owner.agent, "patch", `/api/v1/customers/${id}`, {
      name: "Really Changed",
      company: "Now Co",
    });
    expect(patched.status).toBe(200);
    expect(patched.body.customer.name).toBe("Really Changed");
    expect(patched.body.customer.company).toBe("Now Co");

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: {
        businessId: owner.res.body.business.id,
        action: "CUSTOMER_UPDATED",
        targetId: id,
      },
    });
    const meta = audit.metadata as { customerId: string; changedFields: string[] };
    expect(meta.changedFields.sort()).toEqual(["company", "name"]);
  });
});
