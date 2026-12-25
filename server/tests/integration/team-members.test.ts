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

function send(agent: Agent, method: "get" | "post", path: string, body?: unknown) {
  let req = agent[method](path).set("X-Forwarded-For", uniqueClientIp());
  if (method === "post") req = req.set("Origin", ALLOWED_ORIGIN);
  return body === undefined ? req : req.send(body as object);
}

async function registerOwner(overrides: Record<string, unknown> = {}) {
  const agent = request.agent(app);
  const body = {
    businessName: `Members ${suffix()}`,
    ownerName: "Team Owner",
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

function invitationToken(res: request.Response): string {
  const token = new URL(res.body.invitationUrl as string).searchParams.get("token");
  expect(token).toBeTruthy();
  return token!;
}

async function inviteAndAcceptSignup(ownerAgent: Agent, email: string) {
  const invite = await send(ownerAgent, "post", "/api/v1/team/invitations", { email });
  expect(invite.status).toBe(201);
  const token = invitationToken(invite);
  const acceptAgent = request.agent(app);
  const accepted = await send(acceptAgent, "post", "/api/v1/team/invitations/accept", {
    mode: "signup",
    token,
    name: "Invited Agent",
    password: "password123",
  });
  expect(accepted.status).toBe(200);
  trackCreatedUser(accepted.body.user.id);
  return { acceptAgent, accepted, invitationId: invite.body.invitation.invitationId };
}

async function membershipId(businessId: string, userId: string) {
  const membership = await prisma.membership.findUniqueOrThrow({
    where: { businessId_userId: { businessId, userId } },
  });
  return membership.id;
}

describe("team member management", () => {
  it("owner can deactivate and reactivate an agent without affecting global sessions", async () => {
    const owner = await registerOwner({ businessName: "Lifecycle Co" });
    const agentEmail = `agent-${suffix()}@resolvex.test`;
    const { acceptAgent, accepted } = await inviteAndAcceptSignup(owner.agent, agentEmail);
    const agentUserId = accepted.body.user.id;
    const agentMembershipId = await membershipId(owner.res.body.business.id, agentUserId);

    const deactivated = await send(owner.agent, "post", `/api/v1/team/members/${agentMembershipId}/deactivate`);
    expect(deactivated.status).toBe(200);
    expect(deactivated.body.member.status).toBe("DEACTIVATED");

    const membership = await prisma.membership.findUniqueOrThrow({ where: { id: agentMembershipId } });
    expect(membership.status).toBe("DEACTIVATED");

    const sessionStillValid = await send(acceptAgent, "get", "/api/v1/auth/me");
    expect(sessionStillValid.status).toBe(200);
    expect(sessionStillValid.body.user.id).toBe(agentUserId);
    expect(sessionStillValid.body.membership).toBeNull();

    const teamAfterDeactivate = await send(acceptAgent, "get", "/api/v1/team");
    expect(teamAfterDeactivate.status).toBe(403);
    expect(teamAfterDeactivate.body.error.code).toBe("NO_MEMBERSHIP");

    const activated = await send(owner.agent, "post", `/api/v1/team/members/${agentMembershipId}/activate`);
    expect(activated.status).toBe(200);
    expect(activated.body.member.status).toBe("ACTIVE");

    const teamAfterActivate = await send(acceptAgent, "get", "/api/v1/team");
    expect(teamAfterActivate.status).toBe(403);
    expect(teamAfterActivate.body.error.code).toBe("FORBIDDEN");

    const auditActions = await prisma.auditLog.findMany({
      where: {
        businessId: owner.res.body.business.id,
        targetId: agentMembershipId,
        action: { in: ["MEMBER_DEACTIVATED", "MEMBER_ACTIVATED"] },
      },
      orderBy: { createdAt: "asc" },
    });
    expect(auditActions.map((a) => a.action)).toEqual(["MEMBER_DEACTIVATED", "MEMBER_ACTIVATED"]);
  });

  it("rejects owner targets and invalid transitions", async () => {
    const owner = await registerOwner();
    const ownerMembership = await prisma.membership.findFirstOrThrow({
      where: { businessId: owner.res.body.business.id, userId: owner.res.body.user.id },
    });

    const deactivateOwner = await send(
      owner.agent,
      "post",
      `/api/v1/team/members/${ownerMembership.id}/deactivate`
    );
    expect(deactivateOwner.status).toBe(403);
    expect(deactivateOwner.body.error.code).toBe("OWNER_IMMUTABLE");

    const activateOwner = await send(
      owner.agent,
      "post",
      `/api/v1/team/members/${ownerMembership.id}/activate`
    );
    expect(activateOwner.status).toBe(403);
    expect(activateOwner.body.error.code).toBe("OWNER_IMMUTABLE");

    const agentEmail = `agent-${suffix()}@resolvex.test`;
    const { accepted } = await inviteAndAcceptSignup(owner.agent, agentEmail);
    const agentMembershipId = await membershipId(owner.res.body.business.id, accepted.body.user.id);

    const secondDeactivate = await send(
      owner.agent,
      "post",
      `/api/v1/team/members/${agentMembershipId}/deactivate`
    );
    expect(secondDeactivate.status).toBe(200);

    const deactivateAgain = await send(
      owner.agent,
      "post",
      `/api/v1/team/members/${agentMembershipId}/deactivate`
    );
    expect(deactivateAgain.status).toBe(409);
    expect(deactivateAgain.body.error.code).toBe("MEMBERSHIP_ALREADY_DEACTIVATED");

    const activate = await send(owner.agent, "post", `/api/v1/team/members/${agentMembershipId}/activate`);
    expect(activate.status).toBe(200);

    const activateAgain = await send(owner.agent, "post", `/api/v1/team/members/${agentMembershipId}/activate`);
    expect(activateAgain.status).toBe(409);
    expect(activateAgain.body.error.code).toBe("MEMBERSHIP_ALREADY_ACTIVE");
  });

  it("rejects cross-tenant member mutations", async () => {
    const ownerA = await registerOwner({ businessName: "Tenant A" });
    const ownerB = await registerOwner({ businessName: "Tenant B" });
    const agentEmail = `agent-${suffix()}@resolvex.test`;
    const { accepted } = await inviteAndAcceptSignup(ownerA.agent, agentEmail);
    const agentMembershipId = await membershipId(ownerA.res.body.business.id, accepted.body.user.id);

    const deactivate = await send(ownerB.agent, "post", `/api/v1/team/members/${agentMembershipId}/deactivate`);
    expect(deactivate.status).toBe(404);
    expect(deactivate.body.error.code).toBe("MEMBERSHIP_NOT_FOUND");

    const activate = await send(ownerB.agent, "post", `/api/v1/team/members/${agentMembershipId}/activate`);
    expect(activate.status).toBe(404);
    expect(activate.body.error.code).toBe("MEMBERSHIP_NOT_FOUND");
  });

  it("agents cannot mutate members even with a valid membership id", async () => {
    const owner = await registerOwner();
    const { acceptAgent, accepted } = await inviteAndAcceptSignup(
      owner.agent,
      `agent-${suffix()}@resolvex.test`
    );
    const ownerMembership = await prisma.membership.findFirstOrThrow({
      where: { businessId: owner.res.body.business.id, userId: owner.res.body.user.id },
    });

    const deactivate = await send(
      acceptAgent,
      "post",
      `/api/v1/team/members/${ownerMembership.id}/deactivate`
    );
    expect(deactivate.status).toBe(403);
    expect(deactivate.body.error.code).toBe("FORBIDDEN");

    const activate = await send(
      acceptAgent,
      "post",
      `/api/v1/team/members/${accepted.body.user.id}/activate`
    );
    expect(activate.status).toBe(403);
    expect(activate.body.error.code).toBe("FORBIDDEN");
  });
});
