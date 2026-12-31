import { test, expect } from "./fixtures";
import type { APIRequestContext, Page } from "@playwright/test";
import {
  API_BASE,
  APP_URL,
  loginViaUi,
  uniqueClientIp,
  uniqueEmail,
} from "./helpers";

const TEST_PASSWORD = "E2eTestPass123!";

async function apiLogin(request: APIRequestContext, email: string): Promise<void> {
  const res = await request.post(`${API_BASE}/auth/login`, {
    data: { email, password: TEST_PASSWORD },
    headers: { Origin: APP_URL, "X-Forwarded-For": uniqueClientIp() },
  });
  if (!res.ok()) throw new Error(`apiLogin failed: ${res.status()}`);
}

interface RegisterResult {
  slug: string;
  email: string;
}

/** Registers a workspace and returns its public portal slug + login email. */
async function registerWorkspace(
  request: APIRequestContext
): Promise<RegisterResult> {
  const email = uniqueEmail();
  const res = await request.post(`${API_BASE}/auth/register`, {
    data: {
      businessName: `E2E Portal ${Date.now()}`,
      ownerName: "E2E Owner",
      email,
      password: TEST_PASSWORD,
    },
    headers: { Origin: APP_URL, "X-Forwarded-For": uniqueClientIp() },
  });
  expect(res.status(), `register failed: ${await res.text()}`).toBe(201);
  const body = (await res.json()) as { business: { slug: string } };
  return { slug: body.business.slug, email };
}

async function fillSubmissionForm(
  page: Page,
  overrides: { subject?: string; description?: string } = {}
) {
  const subject = overrides.subject ?? `E2E submission ${Date.now()}`;
  const description = overrides.description ?? `Details for ${subject}`;
  await page.getByLabel("Full name").fill("Portal Customer");
  await page.getByLabel("Email address").fill(uniqueEmail());
  await page.getByLabel("Subject").fill(subject);
  await page.getByLabel("Issue description").fill(description);
  return { subject, description };
}

test.describe("public customer submission (6E)", () => {
  test("portal renders for the slug and links to the submit form", async ({
    page,
    request,
  }) => {
    const { slug } = await registerWorkspace(request);

    await page.goto(`/support/${slug}`);
    await expect(
      page.getByRole("heading", { name: "How can we help you today?" })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Submit a support request" })
    ).toBeVisible();

    await page.getByRole("link", { name: "Start a new request" }).click();
    await page.waitForURL(`**/support/${slug}/submit`);
    await expect(
      page.getByRole("heading", { name: "Submit a support request" }).first()
    ).toBeVisible();
  });

  test("successful submission shows the one-time link and opens tracking", async ({
    page,
    request,
  }) => {
    const { slug } = await registerWorkspace(request);
    const subject = `E2E submission ${Date.now()}`;

    await page.goto(`/support/${slug}/submit`);
    await fillSubmissionForm(page, { subject });
    await page.getByRole("button", { name: "Submit request" }).click();

    // One-time disclosure: reference + copy/open actions, form replaced.
    await expect(page.getByText(/Request received — Reference RX-/)).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Copy tracking link" })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Open secure link" })
    ).toBeVisible();
    await expect(page.getByLabel("Full name")).toHaveCount(0);

    // The secure link performs the real token exchange and lands on the
    // ticket conversation with the submitted content.
    await page.getByRole("button", { name: "Open secure link" }).click();
    await page.waitForURL("**/support/ticket/**");
    await expect(page.getByText(subject).first()).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Conversation" })
    ).toBeVisible();

    // Customer can reply through the portal session.
    await page.getByLabel("Reply message").fill("Following up on my request");
    await page.getByRole("button", { name: "Send reply" }).click();
    await expect(page.getByText("Following up on my request")).toBeVisible();
  });

  test("client-side validation blocks empty submissions", async ({
    page,
    request,
  }) => {
    const { slug } = await registerWorkspace(request);
    await page.goto(`/support/${slug}/submit`);
    await page.getByRole("button", { name: "Submit request" }).click();

    await expect(page.getByText("Name is required.")).toBeVisible();
    await expect(page.getByText("Email address is required.")).toBeVisible();
    await expect(page.getByText("Subject is required.")).toBeVisible();
    await expect(page.getByText("Description is required.")).toBeVisible();
    await expect(page.getByText(/Request received/)).toHaveCount(0);
  });

  test("submission errors surface and the form can be retried", async ({
    page,
    request,
  }) => {
    const { slug } = await registerWorkspace(request);

    // First attempt: force a network failure, then retry successfully.
    await page.route("**/api/v1/public/**", (route) => route.abort());
    await page.goto(`/support/${slug}/submit`);
    await fillSubmissionForm(page);
    await page.getByRole("button", { name: "Submit request" }).click();
    await expect(
      page.getByText(/couldn't reach the support portal/i)
    ).toBeVisible();
    await page.unroute("**/api/v1/public/**");

    await page.getByRole("button", { name: "Submit request" }).click();
    await expect(page.getByText(/Request received — Reference RX-/)).toBeVisible();
  });

  test("unknown business slug shows the unavailable-portal error", async ({
    page,
  }) => {
    await page.goto("/support/no-such-business-xyz/submit");
    await fillSubmissionForm(page);
    await page.getByRole("button", { name: "Submit request" }).click();

    await expect(
      page.getByText(/support portal is unavailable/i)
    ).toBeVisible();
    // Form remains for correction/retry.
    await expect(page.getByLabel("Full name")).toBeVisible();
  });

  test("staff sees the submitted ticket in the inbox", async ({
    page,
    request,
  }) => {
    const { slug, email } = await registerWorkspace(request);
    const subject = `E2E submission ${Date.now()}`;

    await page.goto(`/support/${slug}/submit`);
    await fillSubmissionForm(page, { subject });
    await page.getByRole("button", { name: "Submit request" }).click();
    await expect(page.getByText(/Request received — Reference RX-/)).toBeVisible();

    // Staff login sees the customer-submitted ticket.
    await apiLogin(request, email);
    await loginViaUi(page, { email });
    await page.goto("/tickets");
    await expect(
      page.getByRole("cell", { name: subject }).first()
    ).toBeVisible();
  });
});
