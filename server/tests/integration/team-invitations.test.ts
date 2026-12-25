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

function registerBody(overrides: Record<string, unknown> = {}) {
  return {
    businessName: `Team ${suffix()}`,
    ownerName: "Team Owner",
    email: `owner-${suffix()}@resolvex.test`,
    password: "password123",
    ...overrides,
  };
}

function send(agent: Agent, method: "get" | "post", path: string, body?: unknown) {
  let req = agent[method](path).set("X-Forwarded-For", uniqueClientIp());
  if (method === "post") req = req.set("Origin", ALLOWED_ORIGIN);
  return body === undefined ? req : req.send(body as object);
}

async function registerOwner(overrides: Record<string, unknown> = {}) {
  const agent = request.agent(app);
  const body = registerBody(overrides);
  const res = await send(agent, "post", "/api/v1/auth/register", body);
  if (res.status === 201) {
    trackCreatedUser(res.body.user.id);
    trackCreatedBusiness(res.body.business.id);
  }
  return { res, agent, body };
}

function invitationToken(res: request.Response): string {
  const url = res.body.invitationUrl as string | undefined;
  expect(url).toBeTruthy();
  const token = new URL(url!).searchParams.get("token");
  expect(token).toBeTruthy();
  return token!;
}

async function createInvitation(agent: Agent, email: string) {
  return send(agent, "post", "/api/v1/team/invitations", { email });
}

async function acceptInvitation(
  payload: Record<string, unknown>,
  agent: Agent = request.agent(app)
) {
  return send(agent, "post", "/api/v1/team/invitations/accept", payload);
}

describe("GET /team", () => {
  it("returns only the authenticated workspace members and pending invitations", async () => {
    const ownerA = await registerOwner({ businessName: "Alpha Team" });
    const ownerB = await registerOwner({ businessName: "Beta Team" });
    expect(ownerA.res.status).toBe(201);
    expect(ownerB.res.status).toBe(201);

    const inviteA = await createInvitation(ownerA.agent, `agent-a-${suffix()}@resolvex.test`);
    expect(inviteA.status).toBe(201);

    const overviewA = await send(ownerA.agent, "get", "/api/v1/team");
    expect(overviewA.status).toBe(200);
    expect(overviewA.body.members).toHaveLength(1);
    expect(overviewA.body.members[0].role).toBe("OWNER");
    expect(overviewA.body.members[0].email).toBe(ownerA.body.email.toLowerCase());
    expect(overviewA.body.invitations).toHaveLength(1);
    expect(overviewA.body.invitations[0].email).toBe(inviteA.body.invitation.email);
    expect(overviewA.body.invitations[0].status).toBe("PENDING");
    expect(JSON.stringify(overviewA.body)).not.toContain("tokenHash");
    expect(JSON.stringify(overviewA.body)).not.toContain("pendingKey");

    const overviewB = await send(ownerB.agent, "get", "/api/v1/team");
    expect(overviewB.status).toBe(200);
    expect(overviewB.body.members).toHaveLength(1);
    expect(overviewB.body.members[0].email).toBe(ownerB.body.email.toLowerCase());
    expect(overviewB.body.invitations).toHaveLength(0);
  });

  it("rejects agents and users without an active membership", async () => {
    const owner = await registerOwner();
    const invite = await createInvitation(owner.agent, `agent-${suffix()}@resolvex.test`);
    const token = invitationToken(invite);

    const acceptAgent = request.agent(app);
    const accepted = await acceptInvitation(
      { mode: "signup", token, name: "Team Agent", password: "password123" },
      acceptAgent
    );
    expect(accepted.status).toBe(200);
    trackCreatedUser(accepted.body.user.id);

    const agentOverview = await send(acceptAgent, "get", "/api/v1/team");
    expect(agentOverview.status).toBe(403);
    expect(agentOverview.body.error.code).toBe("FORBIDDEN");

    const agentInvite = await send(acceptAgent, "post", "/api/v1/team/invitations", {
      email: `blocked-${suffix()}@resolvex.test`,
    });
    expect(agentInvite.status).toBe(403);
    expect(agentInvite.body.error.code).toBe("FORBIDDEN");

    await prisma.membership.updateMany({
      where: { businessId: owner.res.body.business.id, userId: accepted.body.user.id },
      data: { status: "DEACTIVATED" },
    });
    const noMembership = await send(acceptAgent, "get", "/api/v1/team");
    expect(noMembership.status).toBe(403);
    expect(noMembership.body.error.code).toBe("NO_MEMBERSHIP");
  });
});

describe("POST /team/invitations", () => {
  it("creates an AGENT invitation, stores only the token hash, and audits it", async () => {
    const owner = await registerOwner();
    const email = `invite-${suffix()}@resolvex.test`;

    const res = await createInvitation(owner.agent, email);
    expect(res.status).toBe(201);
    expect(res.body.invitation.email).toBe(email);
    expect(res.body.invitation.role).toBe("AGENT");
    expect(res.body.invitation.status).toBe("PENDING");

    const token = invitationToken(res);
    const invitation = await prisma.invitation.findUniqueOrThrow({
      where: { id: res.body.invitation.invitationId },
    });
    expect(invitation.tokenHash).toBe(hashToken(token));
    expect(invitation.tokenHash).not.toBe(token);
    expect(invitation.pendingKey).toBe(`${owner.res.body.business.id}:${email}`);
    expect(invitation.expiresAt.getTime()).toBeGreaterThan(Date.now() + 6 * 24 * 60 * 60 * 1000);

    const audit = await prisma.auditLog.findFirst({
      where: {
        businessId: owner.res.body.business.id,
        action: "INVITATION_CREATED",
        targetId: invitation.id,
      },
    });
    expect(audit).not.toBeNull();
    expect(audit!.actorUserId).toBe(owner.res.body.user.id);
  });

  it("rejects duplicate active pending invitations deterministically", async () => {
    const owner = await registerOwner();
    const email = `dup-${suffix()}@resolvex.test`;

    const first = await createInvitation(owner.agent, email);
    expect(first.status).toBe(201);
    const second = await createInvitation(owner.agent, email);
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe("INVITATION_PENDING_EXISTS");
  });

  it("rejects emails that already belong to the workspace", async () => {
    const owner = await registerOwner();
    const res = await createInvitation(owner.agent, owner.body.email);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("MEMBER_ALREADY_EXISTS");
  });

  it("rejects invalid email input", async () => {
    const owner = await registerOwner();
    const res = await createInvitation(owner.agent, "not-an-email");
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
  });
});

describe("invitation resend and revoke", () => {
  it("resend invalidates the previous token and audits the resend", async () => {
    const owner = await registerOwner();
    const email = `resend-${suffix()}@resolvex.test`;
    const created = await createInvitation(owner.agent, email);
    const firstToken = invitationToken(created);
    const invitationId = created.body.invitation.invitationId;

    const resent = await send(owner.agent, "post", `/api/v1/team/invitations/${invitationId}/resend`);
    expect(resent.status).toBe(200);
    const secondToken = invitationToken(resent);
    expect(secondToken).not.toBe(firstToken);

    const invitation = await prisma.invitation.findUniqueOrThrow({ where: { id: invitationId } });
    expect(invitation.tokenHash).toBe(hashToken(secondToken));

    const oldAccept = await acceptInvitation({ mode: "signup", token: firstToken, name: "Old", password: "password123" });
    expect(oldAccept.status).toBe(400);
    expect(oldAccept.body.error.code).toBe("INVITATION_INVALID");

    const audit = await prisma.auditLog.findFirst({
      where: { businessId: owner.res.body.business.id, action: "INVITATION_RESENT", targetId: invitationId },
    });
    expect(audit).not.toBeNull();
  });

  it("revoke blocks acceptance and audits the revocation", async () => {
    const owner = await registerOwner();
    const created = await createInvitation(owner.agent, `revoke-${suffix()}@resolvex.test`);
    const token = invitationToken(created);
    const invitationId = created.body.invitation.invitationId;

    const revoked = await send(owner.agent, "post", `/api/v1/team/invitations/${invitationId}/revoke`);
    expect(revoked.status).toBe(200);
    expect(revoked.body.invitation.status).toBe("REVOKED");

    const invitation = await prisma.invitation.findUniqueOrThrow({ where: { id: invitationId } });
    expect(invitation.status).toBe("REVOKED");
    expect(invitation.pendingKey).toBeNull();

    const accept = await acceptInvitation({ mode: "signup", token, name: "Revoked", password: "password123" });
    expect(accept.status).toBe(400);
    expect(accept.body.error.code).toBe("INVITATION_INVALID");

    const secondRevoke = await send(owner.agent, "post", `/api/v1/team/invitations/${invitationId}/revoke`);
    expect(secondRevoke.status).toBe(409);
    expect(secondRevoke.body.error.code).toBe("INVITATION_NOT_PENDING");

    const audit = await prisma.auditLog.findFirst({
      where: { businessId: owner.res.body.business.id, action: "INVITATION_REVOKED", targetId: invitationId },
    });
    expect(audit).not.toBeNull();
  });

  it("rejects cross-tenant resend and revoke attempts", async () => {
    const ownerA = await registerOwner({ businessName: "Tenant A" });
    const ownerB = await registerOwner({ businessName: "Tenant B" });
    const created = await createInvitation(ownerA.agent, `cross-${suffix()}@resolvex.test`);
    const invitationId = created.body.invitation.invitationId;

    const resend = await send(ownerB.agent, "post", `/api/v1/team/invitations/${invitationId}/resend`);
    expect(resend.status).toBe(404);
    expect(resend.body.error.code).toBe("INVITATION_NOT_FOUND");

    const revoke = await send(ownerB.agent, "post", `/api/v1/team/invitations/${invitationId}/revoke`);
    expect(revoke.status).toBe(404);
    expect(revoke.body.error.code).toBe("INVITATION_NOT_FOUND");
  });
});

describe("POST /team/invitations/accept", () => {
  it("signup acceptance creates user, AGENT membership, session, and audit atomically", async () => {
    const owner = await registerOwner();
    const email = `newagent-${suffix()}@resolvex.test`;
    const created = await createInvitation(owner.agent, email);
    const token = invitationToken(created);
    const invitationId = created.body.invitation.invitationId;

    const acceptAgent = request.agent(app);
    const accepted = await acceptInvitation(
      { mode: "signup", token, name: "New Agent", password: "password123" },
      acceptAgent
    );
    expect(accepted.status).toBe(200);
    expect(accepted.body.user.email).toBe(email);
    expect(accepted.body.business.id).toBe(owner.res.body.business.id);
    expect(accepted.body.membership.role).toBe("AGENT");
    trackCreatedUser(accepted.body.user.id);

    const setCookie = accepted.headers["set-cookie"] as unknown as string[];
    expect(setCookie.some((c) => c.startsWith("resolvex_session="))).toBe(true);

    const invitation = await prisma.invitation.findUniqueOrThrow({ where: { id: invitationId } });
    expect(invitation.status).toBe("ACCEPTED");
    expect(invitation.acceptedAt).not.toBeNull();
    expect(invitation.pendingKey).toBeNull();

    const membership = await prisma.membership.findFirst({
      where: { businessId: owner.res.body.business.id, userId: accepted.body.user.id },
    });
    expect(membership?.role).toBe("AGENT");
    expect(membership?.status).toBe("ACTIVE");

    const audit = await prisma.auditLog.findFirst({
      where: { businessId: owner.res.body.business.id, action: "INVITATION_ACCEPTED", targetId: invitationId },
    });
    expect(audit).not.toBeNull();
    expect(audit!.actorUserId).toBe(accepted.body.user.id);

    const me = await send(acceptAgent, "get", "/api/v1/auth/me");
    expect(me.status).toBe(200);
    expect(me.body.membership.role).toBe("AGENT");
    expect(me.body.business.id).toBe(owner.res.body.business.id);

    const replay = await acceptInvitation({ mode: "signup", token, name: "Replay", password: "password123" });
    expect(replay.status).toBe(400);
    expect(replay.body.error.code).toBe("INVITATION_INVALID");
  });

  it("existing-account acceptance verifies password and adds a second membership", async () => {
    const ownerA = await registerOwner({ businessName: "Invite Target" });
    const existing = await registerOwner({ businessName: "Existing User Co" });
    expect(existing.res.status).toBe(201);

    const created = await createInvitation(ownerA.agent, existing.body.email);
    expect(created.status).toBe(201);
    const token = invitationToken(created);

    const wrongPassword = await acceptInvitation({
      mode: "existing",
      token,
      password: "wrong-password",
    });
    expect(wrongPassword.status).toBe(401);
    expect(wrongPassword.body.error.code).toBe("INVALID_CREDENTIALS");

    const accepted = await acceptInvitation({
      mode: "existing",
      token,
      password: "password123",
    });
    expect(accepted.status).toBe(200);
    expect(accepted.body.user.id).toBe(existing.res.body.user.id);
    // Oldest-active-membership rule keeps the user's original workspace as session context.
    expect(accepted.body.business.id).toBe(existing.res.body.business.id);
    expect(accepted.body.membership.role).toBe("OWNER");

    const addedMembership = await prisma.membership.findUnique({
      where: {
        businessId_userId: {
          businessId: ownerA.res.body.business.id,
          userId: existing.res.body.user.id,
        },
      },
    });
    expect(addedMembership?.role).toBe("AGENT");
    expect(addedMembership?.status).toBe("ACTIVE");
  });

  it("rejects signup mode for an existing email and existing mode for an unknown email", async () => {
    const owner = await registerOwner();
    const existing = await registerOwner({ businessName: "Mode Check" });

    const existingInvite = await createInvitation(owner.agent, existing.body.email);
    const existingToken = invitationToken(existingInvite);
    const signupMode = await acceptInvitation({
      mode: "signup",
      token: existingToken,
      name: "Should Fail",
      password: "password123",
    });
    expect(signupMode.status).toBe(409);
    expect(signupMode.body.error.code).toBe("ACCOUNT_EXISTS");

    const unknownEmail = `missing-${suffix()}@resolvex.test`;
    const unknownInvite = await createInvitation(owner.agent, unknownEmail);
    const unknownToken = invitationToken(unknownInvite);
    const existingMode = await acceptInvitation({
      mode: "existing",
      token: unknownToken,
      password: "password123",
    });
    expect(existingMode.status).toBe(400);
    expect(existingMode.body.error.code).toBe("INVITATION_ACCOUNT_NOT_FOUND");
  });

  it("allows a new invitation after the previous one expires", async () => {
    const owner = await registerOwner();
    const email = `expired-${suffix()}@resolvex.test`;
    const first = await createInvitation(owner.agent, email);
    const firstId = first.body.invitation.invitationId;
    const firstToken = invitationToken(first);

    await prisma.invitation.update({
      where: { id: firstId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const expiredAccept = await acceptInvitation({
      mode: "signup",
      token: firstToken,
      name: "Expired",
      password: "password123",
    });
    expect(expiredAccept.status).toBe(400);
    expect(expiredAccept.body.error.code).toBe("INVITATION_INVALID");

    const second = await createInvitation(owner.agent, email);
    expect(second.status).toBe(201);

    const expiredRow = await prisma.invitation.findUniqueOrThrow({ where: { id: firstId } });
    expect(expiredRow.status).toBe("EXPIRED");
    expect(expiredRow.pendingKey).toBeNull();

    const activePending = await prisma.invitation.count({
      where: { businessId: owner.res.body.business.id, email, status: "PENDING" },
    });
    expect(activePending).toBe(1);
  });

  it("concurrent acceptance produces exactly one membership", async () => {
    const owner = await registerOwner();
    const email = `race-${suffix()}@resolvex.test`;
    const created = await createInvitation(owner.agent, email);
    const token = invitationToken(created);

    const [first, second] = await Promise.all([
      acceptInvitation({ mode: "signup", token, name: "Race One", password: "password123" }),
      acceptInvitation({ mode: "signup", token, name: "Race Two", password: "password123" }),
    ]);

    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([200, 400]);
    const winner = first.status === 200 ? first : second;
    const loser = first.status === 200 ? second : first;
    expect(loser.body.error.code).toBe("INVITATION_INVALID");
    trackCreatedUser(winner.body.user.id);

    const memberships = await prisma.membership.count({
      where: { businessId: owner.res.body.business.id, user: { email } },
    });
    expect(memberships).toBe(1);

    const acceptedAudits = await prisma.auditLog.count({
      where: {
        businessId: owner.res.body.business.id,
        action: "INVITATION_ACCEPTED",
        targetId: created.body.invitation.invitationId,
      },
    });
    expect(acceptedAudits).toBe(1);
  });
});
