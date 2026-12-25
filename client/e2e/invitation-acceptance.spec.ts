import { test, expect } from "./fixtures";
import type { APIRequestContext, Page } from "@playwright/test";
import {
  API_BASE,
  APP_URL,
  apiRegister,
  uniqueClientIp,
  uniqueEmail,
} from "./helpers";

const TEST_PASSWORD = "E2eTestPass123!";
const AGENT_NAME = "E2E Invitee";
const AGENT_PASSWORD = "E2eAgentPass123!";

interface CreatedInvitation {
  invitationId: string;
  token: string;
}

/** Registers an owner via API and establishes the session in the request context. */
async function registerOwner(request: APIRequestContext): Promise<string> {
  const email = uniqueEmail();
  await apiRegister(request, email);
  const res = await request.post(`${API_BASE}/auth/login`, {
    data: { email, password: TEST_PASSWORD },
    headers: { Origin: APP_URL, "X-Forwarded-For": uniqueClientIp() },
  });
  expect(res.ok(), `owner login failed: ${res.status()}`).toBeTruthy();
  return email;
}

/** Creates an AGENT invitation as the authenticated owner in `request`. */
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

async function revokeInvitationApi(request: APIRequestContext, invitationId: string): Promise<void> {
  const res = await request.post(`${API_BASE}/team/invitations/${invitationId}/revoke`, {
    headers: { Origin: APP_URL, "X-Forwarded-For": uniqueClientIp() },
  });
  expect(res.status(), `revokeInvitation failed: ${await res.text()}`).toBe(200);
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

async function getAuthMe(page: Page) {
  const res = await page.request.get(`${API_BASE}/auth/me`);
  expect(res.status()).toBe(200);
  return (await res.json()) as {
    user: { email: string };
    business: { id: string; name: string } | null;
    membership: { role: string } | null;
  };
}

async function markWindow(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as Window & { __e2eMarker?: string }).__e2eMarker = "alive";
  });
}

async function expectWindowAlive(page: Page): Promise<void> {
  const marker = await page.evaluate(
    () => (window as Window & { __e2eMarker?: string }).__e2eMarker
  );
  expect(marker).toBe("alive");
}

test.describe("Invitation acceptance — existing account", () => {
  test("wrong password is rejected; correct password adopts session without reload", async ({
    page,
    request,
    playwright,
  }) => {
    // Existing user registers their own account first (oldest membership = own workspace).
    const userEmail = uniqueEmail();
    const userCtx = await playwright.request.newContext();
    let ownBusinessId = "";
    try {
      await apiRegister(userCtx, userEmail);
      const meRes = await userCtx.get(`${API_BASE}/auth/me`, {
        headers: { Origin: APP_URL, "X-Forwarded-For": uniqueClientIp() },
      });
      ownBusinessId = ((await meRes.json()) as { business: { id: string } }).business.id;
    } finally {
      await userCtx.dispose();
    }

    await registerOwner(request);
    const inv = await createInvitationApi(request, userEmail);

    await page.goto(`/accept-invitation?token=${inv.token}`);
    await expect(page.getByRole("heading", { name: "Accept your invitation" })).toBeVisible();
    // Default mode is "existing" — password field only.
    await page.getByPlaceholder("Your account password").fill("WrongPassword999!");
    await page.getByRole("button", { name: "Accept invitation" }).click();
    await expect(page.getByRole("alert")).toContainText("Incorrect password");
    await expect(page).toHaveURL(/accept-invitation/);

    // Correct password succeeds and adopts the session client-side.
    await page.getByPlaceholder("Your account password").fill(TEST_PASSWORD);
    await markWindow(page);
    await page.getByRole("button", { name: "Accept invitation" }).click();
    await page.waitForURL("**/dashboard");
    await expectWindowAlive(page);

    const me = await getAuthMe(page);
    expect(me.user.email).toBe(userEmail);
    // Oldest-active-membership policy: session resolves the user's own workspace.
    expect(me.membership?.role).toBe("OWNER");
    expect(me.business?.id).toBe(ownBusinessId);

    // The accepted AGENT membership exists in the inviting owner's workspace.
    const overviewRes = await request.get(`${API_BASE}/team`, {
      headers: { Origin: APP_URL, "X-Forwarded-For": uniqueClientIp() },
    });
    expect(overviewRes.status()).toBe(200);
    const overview = (await overviewRes.json()) as {
      members: { email: string; role: string; status: string }[];
    };
    const agentMember = overview.members.find((m) => m.email === userEmail);
    expect(agentMember?.role).toBe("AGENT");
    expect(agentMember?.status).toBe("ACTIVE");
  });
});

test.describe("Invitation acceptance — new account", () => {
  test("signup mode creates account, adopts session, and persists across reload", async ({
    page,
    request,
  }) => {
    await registerOwner(request);
    const inviteEmail = uniqueEmail();
    const inv = await createInvitationApi(request, inviteEmail);

    await page.goto(`/accept-invitation?token=${inv.token}`);
    await page.getByRole("button", { name: "New account" }).click();
    await page.getByPlaceholder("Alex Morgan").fill(AGENT_NAME);
    await page.getByPlaceholder("Minimum 8 characters").fill(AGENT_PASSWORD);

    await markWindow(page);
    await page.getByRole("button", { name: "Create account & join" }).click();
    await page.waitForURL("**/dashboard");
    await expectWindowAlive(page);

    const me = await getAuthMe(page);
    expect(me.user.email).toBe(inviteEmail);
    expect(me.membership?.role).toBe("AGENT");
    expect(me.business).not.toBeNull();

    // Session persists across a full page reload.
    await page.reload();
    await page.waitForURL("**/dashboard");
    const meAfterReload = await getAuthMe(page);
    expect(meAfterReload.user.email).toBe(inviteEmail);
    expect(meAfterReload.membership?.role).toBe("AGENT");
  });
});

test.describe("Invitation acceptance — negative cases", () => {
  test("missing token shows invalid-link state", async ({ page }) => {
    await page.goto("/accept-invitation");
    await expect(page.getByRole("alert")).toContainText("missing its token");
    await expect(
      page.getByRole("button", { name: "Accept invitation" })
    ).toHaveCount(0);
  });

  test("fabricated token is rejected with invalid-invitation error", async ({ page }) => {
    await page.goto("/accept-invitation?token=definitely-not-a-real-token-1234567890");
    await page.getByPlaceholder("Your account password").fill(TEST_PASSWORD);
    await page.getByRole("button", { name: "Accept invitation" }).click();
    await expect(page.getByRole("alert")).toContainText(
      "invalid, expired, revoked, or has already been used"
    );
  });

  test("consumed token cannot be reused", async ({ page, request, playwright }) => {
    await registerOwner(request);
    const inviteEmail = uniqueEmail();
    const inv = await createInvitationApi(request, inviteEmail);

    // Consume the token via the API first.
    await acceptInvitationApi(playwright, {
      mode: "signup",
      token: inv.token,
      name: AGENT_NAME,
      password: AGENT_PASSWORD,
    });

    await page.goto(`/accept-invitation?token=${inv.token}`);
    await page.getByPlaceholder("Your account password").fill(TEST_PASSWORD);
    await page.getByRole("button", { name: "Accept invitation" }).click();
    await expect(page.getByRole("alert")).toContainText(
      "invalid, expired, revoked, or has already been used"
    );
  });

  test("revoked invitation token is rejected", async ({ page, request }) => {
    await registerOwner(request);
    const inviteEmail = uniqueEmail();
    const inv = await createInvitationApi(request, inviteEmail);
    await revokeInvitationApi(request, inv.invitationId);

    await page.goto(`/accept-invitation?token=${inv.token}`);
    await page.getByPlaceholder("Your account password").fill(TEST_PASSWORD);
    await page.getByRole("button", { name: "Accept invitation" }).click();
    await expect(page.getByRole("alert")).toContainText(
      "invalid, expired, revoked, or has already been used"
    );
  });
});
