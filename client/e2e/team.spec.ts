import { test, expect } from "./fixtures";
import type { APIRequestContext } from "@playwright/test";
import {
  API_BASE,
  APP_URL,
  apiRegister,
  loginViaUi,
  submitLoginForm,
  uniqueClientIp,
  uniqueEmail,
} from "./helpers";

const TEST_PASSWORD = "E2eTestPass123!";
const AGENT_PASSWORD = "E2eAgentPass123!";

interface CreatedInvitation {
  invitationId: string;
  token: string;
}

async function apiLogin(request: APIRequestContext, email: string, password: string): Promise<void> {
  const res = await request.post(`${API_BASE}/auth/login`, {
    data: { email, password },
    headers: { Origin: APP_URL, "X-Forwarded-For": uniqueClientIp() },
  });
  if (!res.ok()) {
    throw new Error(`apiLogin failed: ${res.status()} ${await res.text()}`);
  }
}

/** Creates an AGENT invitation as the currently-authenticated request context (owner). */
async function createInvitationApi(request: APIRequestContext, email: string): Promise<CreatedInvitation> {
  const res = await request.post(`${API_BASE}/team/invitations`, {
    data: { email },
    headers: { Origin: APP_URL, "X-Forwarded-For": uniqueClientIp() },
  });
  expect(res.status(), `createInvitation failed: ${await res.text()}`).toBe(201);
  const body = (await res.json()) as {
    invitation: { invitationId: string };
    invitationUrl?: string;
  };
  const token = body.invitationUrl ? new URL(body.invitationUrl).searchParams.get("token") : null;
  expect(token, "invitationUrl/token missing in test env").toBeTruthy();
  return { invitationId: body.invitation.invitationId, token: token as string };
}

/** Accepts an invitation via the public endpoint in a throwaway request context. */
async function acceptInvitationApi(
  playwright: { request: { newContext(): Promise<APIRequestContext> } },
  payload: Record<string, unknown>
): Promise<void> {
  const ctx = await playwright.request.newContext();
  try {
    const res = await ctx.post(`${API_BASE}/team/invitations/accept`, {
      data: payload,
      headers: { Origin: APP_URL, "X-Forwarded-For": uniqueClientIp() },
    });
    expect(res.status(), `acceptInvitation failed: ${await res.text()}`).toBe(200);
  } finally {
    await ctx.dispose();
  }
}

async function getOverviewApi(request: APIRequestContext) {
  const res = await request.get(`${API_BASE}/team`, {
    headers: { Origin: APP_URL, "X-Forwarded-For": uniqueClientIp() },
  });
  expect(res.status()).toBe(200);
  return (await res.json()) as {
    members: { membershipId: string; email: string; role: string; status: string }[];
    invitations: { invitationId: string; email: string }[];
  };
}

test.describe("Team Management — OWNER", () => {
  test("owner sees real team overview with members and pending invitations", async ({
    page,
    request,
  }) => {
    const ownerEmail = uniqueEmail();
    await apiRegister(request, ownerEmail);
    await apiLogin(request, ownerEmail, TEST_PASSWORD);
    const inviteEmail = uniqueEmail();
    await createInvitationApi(request, inviteEmail);

    await loginViaUi(page, { email: ownerEmail, password: TEST_PASSWORD });
    await page.goto("/team");

    await expect(page.getByRole("heading", { name: "Support Team" })).toBeVisible();
    await expect(page.getByText(ownerEmail).first()).toBeVisible();
    await expect(page.getByText(inviteEmail)).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Joined" })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Assigned" })).toHaveCount(0);

    const body = await page.locator("body").innerText();
    expect(body).not.toMatch(/Northstar|Alex Morgan|Priya Sharma|Jordan Lee|Nadia Khan/);

    const ownerRow = page.getByRole("row", { name: new RegExp(ownerEmail) });
    await expect(ownerRow.getByRole("button", { name: /activate|deactivate/i })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Send invitation" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Resend", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Revoke", exact: true })).toBeVisible();
  });

  test("owner creates invitation, copies link, dismisses it, and sees duplicate error", async ({
    page,
    request,
    context,
  }) => {
    const ownerEmail = uniqueEmail();
    await apiRegister(request, ownerEmail);
    await apiLogin(request, ownerEmail, TEST_PASSWORD);
    await loginViaUi(page, { email: ownerEmail, password: TEST_PASSWORD });
    await page.goto("/team");

    const inviteEmail = uniqueEmail();
    await page.getByPlaceholder("agent@company.com").fill(inviteEmail);
    await page.getByRole("button", { name: "Send invitation" }).click();

    await expect(page.getByRole("status")).toContainText("Invitation created");
    const linkInput = page.getByRole("textbox", { name: "Invitation link", exact: true });
    await expect(linkInput).toBeVisible();

    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: APP_URL });
    await page.getByRole("button", { name: "Copy link" }).click();
    await expect(page.getByRole("button", { name: "Copied!" })).toBeVisible();

    await page.getByRole("button", { name: "Dismiss invitation link" }).click();
    await expect(linkInput).toHaveCount(0);

    // Duplicate pending invitation for the same email is rejected.
    await page.getByPlaceholder("agent@company.com").fill(inviteEmail);
    await page.getByRole("button", { name: "Send invitation" }).click();
    await expect(page.getByRole("alert")).toContainText(/pending invitation already exists/i);
    // Failed mutation must not resurrect the URL panel (F-01 regression check).
    await expect(page.getByRole("textbox", { name: "Invitation link", exact: true })).toHaveCount(0);
  });

  test("owner resends and revokes a pending invitation", async ({ page, request }) => {
    const ownerEmail = uniqueEmail();
    await apiRegister(request, ownerEmail);
    await apiLogin(request, ownerEmail, TEST_PASSWORD);
    const inviteEmail = uniqueEmail();
    await createInvitationApi(request, inviteEmail);

    await loginViaUi(page, { email: ownerEmail, password: TEST_PASSWORD });
    await page.goto("/team");

    // Resend: no confirmation modal; rotated URL is returned in test env.
    await page.getByRole("button", { name: "Resend", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("Invitation resent");
    await expect(page.getByRole("textbox", { name: "Invitation link", exact: true })).toBeVisible();

    // Revoke: confirmation modal required.
    await page.getByRole("button", { name: "Revoke", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("stop working");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByText(inviteEmail)).toBeVisible();

    await page.getByRole("button", { name: "Revoke", exact: true }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Revoke invitation" })
      .click();
    await expect(page.getByRole("status")).toContainText("Invitation revoked");
    await expect(page.getByText(inviteEmail)).toHaveCount(0);
    // Revocation clears any previously displayed invitation URL (F-01).
    await expect(page.getByRole("textbox", { name: "Invitation link", exact: true })).toHaveCount(0);
  });

  test("owner activates and deactivates an AGENT membership", async ({
    page,
    request,
    playwright,
  }) => {
    const ownerEmail = uniqueEmail();
    await apiRegister(request, ownerEmail);
    await apiLogin(request, ownerEmail, TEST_PASSWORD);
    const agentEmail = uniqueEmail();
    const inv = await createInvitationApi(request, agentEmail);
    await acceptInvitationApi(playwright, {
      mode: "signup",
      token: inv.token,
      name: "E2E Agent",
      password: AGENT_PASSWORD,
    });

    await loginViaUi(page, { email: ownerEmail, password: TEST_PASSWORD });
    await page.goto("/team");

    const agentRow = page.getByRole("row", { name: new RegExp(agentEmail) });
    await expect(agentRow.getByText("Active")).toBeVisible();

    // Deactivate requires confirmation and explains workspace access loss.
    await agentRow.getByRole("button", { name: "Deactivate", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("lose access to this workspace");
    await dialog.getByRole("button", { name: "Deactivate", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("Member deactivated");
    await expect(agentRow.getByText("Deactivated")).toBeVisible();
    await expect(agentRow.getByRole("button", { name: "Activate", exact: true })).toBeVisible();

    // Activate requires no confirmation.
    await agentRow.getByRole("button", { name: "Activate", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("Member activated");
    await expect(agentRow.getByText("Active")).toBeVisible();
    await expect(agentRow.getByRole("button", { name: "Deactivate", exact: true })).toBeVisible();
  });
});

test.describe("Team Management — AGENT authorization", () => {
  test("agent is redirected from /team and cannot call team APIs", async ({
    page,
    request,
    playwright,
  }) => {
    const ownerEmail = uniqueEmail();
    await apiRegister(request, ownerEmail);
    await apiLogin(request, ownerEmail, TEST_PASSWORD);
    const agentEmail = uniqueEmail();
    const inv = await createInvitationApi(request, agentEmail);
    await acceptInvitationApi(playwright, {
      mode: "signup",
      token: inv.token,
      name: "E2E Agent",
      password: AGENT_PASSWORD,
    });

    await loginViaUi(page, { email: agentEmail, password: AGENT_PASSWORD });

    let teamApiCalls = 0;
    page.on("request", (r) => {
      if (r.url().includes("/api/v1/team")) teamApiCalls += 1;
    });
    await page.goto("/team");
    await page.waitForURL("**/agent-dashboard");
    await page.waitForTimeout(1000);
    expect(teamApiCalls).toBe(0);

    // Backend authorization remains authoritative for direct API calls.
    const agentApi = await playwright.request.newContext();
    try {
      await agentApi.post(`${API_BASE}/auth/login`, {
        data: { email: agentEmail, password: AGENT_PASSWORD },
        headers: { Origin: APP_URL, "X-Forwarded-For": uniqueClientIp() },
      });
      const res = await agentApi.post(`${API_BASE}/team/invitations`, {
        data: { email: uniqueEmail() },
        headers: { Origin: APP_URL, "X-Forwarded-For": uniqueClientIp() },
      });
      expect(res.status()).toBe(403);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("FORBIDDEN");
    } finally {
      await agentApi.dispose();
    }
  });

  test("deactivated agent membership loses workspace access", async ({
    page,
    request,
    playwright,
  }) => {
    const ownerEmail = uniqueEmail();
    await apiRegister(request, ownerEmail);
    await apiLogin(request, ownerEmail, TEST_PASSWORD);
    const agentEmail = uniqueEmail();
    const inv = await createInvitationApi(request, agentEmail);
    await acceptInvitationApi(playwright, {
      mode: "signup",
      token: inv.token,
      name: "E2E Agent",
      password: AGENT_PASSWORD,
    });

    const overview = await getOverviewApi(request);
    const agentMember = overview.members.find((m) => m.email === agentEmail);
    if (!agentMember) throw new Error("agent member not found in overview");
    const deactivate = await request.post(
      `${API_BASE}/team/members/${agentMember.membershipId}/deactivate`,
      { headers: { Origin: APP_URL, "X-Forwarded-For": uniqueClientIp() } }
    );
    expect(deactivate.status()).toBe(200);

    // Deactivated membership: login succeeds but UI reports no active workspace.
    await page.goto("/login");
    await submitLoginForm(page, agentEmail, AGENT_PASSWORD);
    await expect(page.getByRole("alert")).toContainText("no active workspace membership");

    // Direct /team navigation must not render team data.
    await page.goto("/team");
    await expect(page.getByRole("heading", { name: "Support Team" })).toHaveCount(0);
  });
});

test.describe("Team Management — membership context", () => {
  test("user with multiple memberships keeps oldest workspace context", async ({
    page,
    request,
    playwright,
  }) => {
    // User registers their own workspace first (oldest membership).
    const userEmail = uniqueEmail();
    const userCtx = await playwright.request.newContext();
    try {
      await apiRegister(userCtx, userEmail);
      const meRes = await userCtx.get(`${API_BASE}/auth/me`, {
        headers: { Origin: APP_URL, "X-Forwarded-For": uniqueClientIp() },
      });
      const firstBusinessId = ((await meRes.json()) as { business: { id: string } }).business.id;

      // A second workspace owner invites the same email; accept in existing mode.
      const ownerEmail = uniqueEmail();
      await apiRegister(request, ownerEmail);
    await apiLogin(request, ownerEmail, TEST_PASSWORD);
      const inv = await createInvitationApi(request, userEmail);
      const acceptCtx = await playwright.request.newContext();
      try {
        const res = await acceptCtx.post(`${API_BASE}/team/invitations/accept`, {
          data: { mode: "existing", token: inv.token, password: TEST_PASSWORD },
          headers: { Origin: APP_URL, "X-Forwarded-For": uniqueClientIp() },
        });
        expect(res.status()).toBe(200);
        const body = (await res.json()) as {
          business: { id: string };
          membership: { role: string };
        };
        // Accept adopts the session's resolved membership — oldest ACTIVE
        // workspace (the user's own, registered before the invite).
        expect(body.membership.role).toBe("OWNER");
        expect(body.business.id).toBe(firstBusinessId);
      } finally {
        await acceptCtx.dispose();
      }

      // Fresh UI login resolves the oldest ACTIVE membership (own workspace).
      await loginViaUi(page, { email: userEmail, password: TEST_PASSWORD });
      const me = await (await page.request.get(`${API_BASE}/auth/me`)).json();
      expect((me as { business: { id: string } }).business.id).toBe(firstBusinessId);
      expect((me as { membership: { role: string } }).membership.role).toBe("OWNER");
    } finally {
      await userCtx.dispose();
    }
  });
});
