import { test, expect } from "./fixtures";
import type { APIRequestContext, Page } from "@playwright/test";
import {
  API_BASE,
  APP_URL,
  apiRegister,
  loginViaUi,
  uniqueClientIp,
  uniqueEmail,
} from "./helpers";

const TEST_PASSWORD = "E2eTestPass123!";
const AGENT_PASSWORD = "E2eAgentPass123!";

interface CustomerRecord {
  customerId: string;
  name: string;
  email: string | null;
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

/** Creates a customer via the API as the currently-authenticated request context (owner). */
async function createCustomerApi(
  request: APIRequestContext,
  input: { name: string; email?: string | null; phone?: string | null; company?: string | null; notes?: string | null }
): Promise<CustomerRecord> {
  const res = await request.post(`${API_BASE}/customers`, {
    data: input,
    headers: { Origin: APP_URL, "X-Forwarded-For": uniqueClientIp() },
  });
  expect(res.status(), `createCustomer failed: ${await res.text()}`).toBe(201);
  const body = (await res.json()) as { customer: CustomerRecord & Record<string, unknown> };
  return body.customer;
}

async function archiveCustomerApi(request: APIRequestContext, customerId: string): Promise<void> {
  const res = await request.post(`${API_BASE}/customers/${customerId}/archive`, {
    headers: { Origin: APP_URL, "X-Forwarded-For": uniqueClientIp() },
  });
  expect(res.status(), `archiveCustomer failed: ${await res.text()}`).toBe(200);
}

/** Seeds `count` ACTIVE customers; returns them in creation order (oldest first). */
async function seedCustomers(
  request: APIRequestContext,
  count: number,
  namePrefix: string
): Promise<CustomerRecord[]> {
  const seeded: CustomerRecord[] = [];
  for (let i = 1; i <= count; i += 1) {
    seeded.push(
      await createCustomerApi(request, {
        name: `${namePrefix} ${String(i).padStart(2, "0")}`,
        email: uniqueEmail(),
      })
    );
  }
  return seeded;
}

/** Provisions an AGENT membership for a fresh business owned via `request`. */
async function provisionAgent(
  playwright: { request: { newContext(): Promise<APIRequestContext> } },
  request: APIRequestContext
): Promise<string> {
  const agentEmail = uniqueEmail();
  const res = await request.post(`${API_BASE}/team/invitations`, {
    data: { email: agentEmail },
    headers: { Origin: APP_URL, "X-Forwarded-For": uniqueClientIp() },
  });
  expect(res.status(), `createInvitation failed: ${await res.text()}`).toBe(201);
  const body = (await res.json()) as { invitationUrl?: string };
  const token = body.invitationUrl ? new URL(body.invitationUrl).searchParams.get("token") : null;
  expect(token, "invitationUrl/token missing in test env").toBeTruthy();

  const ctx = await playwright.request.newContext();
  try {
    const accept = await ctx.post(`${API_BASE}/team/invitations/accept`, {
      data: { mode: "signup", token, name: "E2E Agent", password: AGENT_PASSWORD },
      headers: { Origin: APP_URL, "X-Forwarded-For": uniqueClientIp() },
    });
    expect(accept.status(), `acceptInvitation failed: ${await accept.text()}`).toBe(200);
  } finally {
    await ctx.dispose();
  }
  return agentEmail;
}

const dataRows = (page: Page) => page.locator("tbody tr");

test.describe("Customer Management — OWNER", () => {
  test("owner sees empty state and creates a customer with validation", async ({
    page,
    request,
  }) => {
    const ownerEmail = uniqueEmail();
    await apiRegister(request, ownerEmail);
    await apiLogin(request, ownerEmail, TEST_PASSWORD);

    await loginViaUi(page, { email: ownerEmail, password: TEST_PASSWORD });
    await page.goto("/customers");

    await expect(page.getByRole("heading", { name: "Customer Directory" })).toBeVisible();
    await expect(page.getByText("No customers yet")).toBeVisible();

    await page.getByRole("button", { name: "New customer" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("New customer");

    // Validation: name required, then invalid email.
    await dialog.getByRole("button", { name: "Create customer" }).click();
    await expect(dialog.getByText("Name is required.")).toBeVisible();

    await dialog.locator("#create-name").fill("Validation Probe");
    await dialog.locator("#create-email").fill("not-an-email");
    await dialog.getByRole("button", { name: "Create customer" }).click();
    await expect(dialog.getByText("Enter a valid email address.")).toBeVisible();

    // Valid submission creates the customer and selects it.
    const email = uniqueEmail();
    await dialog.locator("#create-email").fill(email);
    await dialog.locator("#create-phone").fill("+1 555 0100");
    await dialog.locator("#create-company").fill("Probe Co");
    await dialog.locator("#create-notes").fill("Created via E2E");
    await dialog.getByRole("button", { name: "Create customer" }).click();

    await expect(dialog).toHaveCount(0);
    // role="status" is shared with LoadingState — filter to the notice text.
    await expect(
      page.getByRole("status").filter({ hasText: "Customer created." })
    ).toBeVisible();
    await expect(dataRows(page)).toHaveCount(1);
    await expect(page.getByRole("heading", { name: "Validation Probe" })).toBeVisible();
    await expect(page.getByText("Internal notes")).toBeVisible();
    await expect(page.getByText("Created via E2E")).toBeVisible();
  });

  test("owner searches customers server-side", async ({ page, request }) => {
    const ownerEmail = uniqueEmail();
    await apiRegister(request, ownerEmail);
    await apiLogin(request, ownerEmail, TEST_PASSWORD);
    await createCustomerApi(request, { name: "Searchable Alpha", email: uniqueEmail() });
    await createCustomerApi(request, { name: "Searchable Beta", email: uniqueEmail() });
    await createCustomerApi(request, { name: "Unrelated Gamma", email: uniqueEmail() });

    await loginViaUi(page, { email: ownerEmail, password: TEST_PASSWORD });
    await page.goto("/customers");
    await expect(dataRows(page)).toHaveCount(3);

    const search = page.getByLabel("Search customers");
    await search.fill("Alpha");
    await expect(dataRows(page)).toHaveCount(1);
    await expect(dataRows(page).first()).toContainText("Searchable Alpha");

    await search.fill("no-such-customer");
    await expect(page.getByText("No customers found")).toBeVisible();

    await search.fill("");
    await expect(dataRows(page)).toHaveCount(3);
  });

  test("owner paginates customers server-side", async ({ page, request }) => {
    const ownerEmail = uniqueEmail();
    await apiRegister(request, ownerEmail);
    await apiLogin(request, ownerEmail, TEST_PASSWORD);
    // pageSize is 20 — 21 seeds force a second page.
    await seedCustomers(request, 21, "PageSeed");

    await loginViaUi(page, { email: ownerEmail, password: TEST_PASSWORD });
    await page.goto("/customers");

    await expect(page.getByText("Page 1 of 2 · 21 customers")).toBeVisible();
    await expect(dataRows(page)).toHaveCount(20);

    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.getByText("Page 2 of 2 · 21 customers")).toBeVisible();
    await expect(dataRows(page)).toHaveCount(1);

    await page.getByRole("button", { name: "Previous" }).click();
    await expect(page.getByText("Page 1 of 2 · 21 customers")).toBeVisible();
    await expect(dataRows(page)).toHaveCount(20);
  });

  test("owner views customer detail with internal notes", async ({ page, request }) => {
    const ownerEmail = uniqueEmail();
    await apiRegister(request, ownerEmail);
    await apiLogin(request, ownerEmail, TEST_PASSWORD);
    await createCustomerApi(request, {
      name: "Detail Target",
      email: uniqueEmail(),
      phone: "+1 555 0199",
      company: "Detail Co",
      notes: "VIP — escalate politely",
    });

    await loginViaUi(page, { email: ownerEmail, password: TEST_PASSWORD });
    await page.goto("/customers");
    await page.getByRole("row", { name: /Detail Target/ }).click();

    await expect(page.getByRole("heading", { name: "Detail Target" })).toBeVisible();
    await expect(page.getByText("+1 555 0199")).toBeVisible();
    await expect(page.getByText("Detail Co")).toBeVisible();
    await expect(page.getByText("Internal notes")).toBeVisible();
    await expect(page.getByText("VIP — escalate politely")).toBeVisible();
    // Honest placeholders until Phase 5.
    await expect(page.getByRole("heading", { name: "Ticket history" })).toBeVisible();
  });

  test("owner edits a customer and clears optional fields", async ({ page, request }) => {
    const ownerEmail = uniqueEmail();
    await apiRegister(request, ownerEmail);
    await apiLogin(request, ownerEmail, TEST_PASSWORD);
    await createCustomerApi(request, {
      name: "Editable Pat",
      email: uniqueEmail(),
      phone: "+1 555 0100",
      company: "Acme Corp",
      notes: "keep me",
    });

    await loginViaUi(page, { email: ownerEmail, password: TEST_PASSWORD });
    await page.goto("/customers");
    await page.getByRole("row", { name: /Editable Pat/ }).click();
    await page.getByRole("button", { name: "Edit", exact: true }).click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Edit customer");
    await expect(dialog.locator("#edit-phone")).toHaveValue("+1 555 0100");
    await expect(dialog.locator("#edit-company")).toHaveValue("Acme Corp");

    await dialog.locator("#edit-phone").fill("");
    await dialog.locator("#edit-company").fill("");
    await dialog.getByRole("button", { name: "Save changes" }).click();

    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByRole("status").filter({ hasText: "Customer updated." })
    ).toBeVisible();

    // Cleared fields disappear from the detail panel; notes are preserved.
    await expect(page.getByText("+1 555 0100")).toHaveCount(0);
    await expect(page.getByText("Acme Corp")).toHaveCount(0);
    await expect(page.getByText("keep me")).toBeVisible();
  });

  test("no-op edit shows 'No changes to save'", async ({ page, request }) => {
    const ownerEmail = uniqueEmail();
    await apiRegister(request, ownerEmail);
    await apiLogin(request, ownerEmail, TEST_PASSWORD);
    await createCustomerApi(request, { name: "Noop Nate", email: uniqueEmail() });

    await loginViaUi(page, { email: ownerEmail, password: TEST_PASSWORD });
    await page.goto("/customers");
    await page.getByRole("row", { name: /Noop Nate/ }).click();
    await page.getByRole("button", { name: "Edit", exact: true }).click();

    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByRole("status").filter({ hasText: "No changes to save." })
    ).toBeVisible();
  });

  test("duplicate customer email is rejected", async ({ page, request }) => {
    const ownerEmail = uniqueEmail();
    await apiRegister(request, ownerEmail);
    await apiLogin(request, ownerEmail, TEST_PASSWORD);
    const dupEmail = uniqueEmail();
    await createCustomerApi(request, { name: "First Owner", email: dupEmail });

    await loginViaUi(page, { email: ownerEmail, password: TEST_PASSWORD });
    await page.goto("/customers");

    await page.getByRole("button", { name: "New customer" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("#create-name").fill("Second Owner");
    await dialog.locator("#create-email").fill(dupEmail);
    await dialog.getByRole("button", { name: "Create customer" }).click();

    await expect(dialog.getByText("A customer with this email already exists.")).toBeVisible();
    await expect(dialog).toBeVisible();
    // Failed mutation must not create a second row.
    await expect(dataRows(page)).toHaveCount(1);
  });

  test("archive requires confirmation and removes the customer", async ({ page, request }) => {
    const ownerEmail = uniqueEmail();
    await apiRegister(request, ownerEmail);
    await apiLogin(request, ownerEmail, TEST_PASSWORD);
    await createCustomerApi(request, { name: "Archivable Amy", email: uniqueEmail() });

    await loginViaUi(page, { email: ownerEmail, password: TEST_PASSWORD });
    await page.goto("/customers");
    await page.getByRole("row", { name: /Archivable Amy/ }).click();

    // Cancel path: nothing changes.
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Archivable Amy");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dataRows(page)).toHaveCount(1);

    // Confirm path.
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Archive customer" })
      .click();
    await expect(
      page.getByRole("status").filter({ hasText: "Customer archived." })
    ).toBeVisible();
    await expect(dataRows(page)).toHaveCount(0);
    await expect(page.getByText("No customers yet")).toBeVisible();
    await expect(page.getByText("No customer selected")).toBeVisible();
  });

  test("archived filter shows read-only detail and restore works", async ({
    page,
    request,
  }) => {
    const ownerEmail = uniqueEmail();
    await apiRegister(request, ownerEmail);
    await apiLogin(request, ownerEmail, TEST_PASSWORD);
    const seeded = await createCustomerApi(request, {
      name: "Restorable Rita",
      email: uniqueEmail(),
      notes: "archived note",
    });
    await archiveCustomerApi(request, seeded.customerId);

    await loginViaUi(page, { email: ownerEmail, password: TEST_PASSWORD });
    await page.goto("/customers");

    // Active list is empty; archived toggle reveals the customer.
    await expect(page.getByText("No customers yet")).toBeVisible();

    // OWNER archived filter must request archived=true explicitly (Decision 14).
    const customerRequests: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes("/api/v1/customers")) customerRequests.push(r.url());
    });
    await page.getByRole("checkbox", { name: "Show archived" }).check();
    await expect(dataRows(page)).toHaveCount(1);
    await expect(
      customerRequests.some((u) => u.includes("archived=true")),
      "expected a /customers request with archived=true after enabling the filter"
    ).toBe(true);
    await expect(dataRows(page).first()).toContainText("Restorable Rita");
    await expect(dataRows(page).first()).toContainText("Archived");

    // Archived detail is read-only except Restore; notes remain OWNER-visible.
    await dataRows(page).first().click();
    await expect(page.getByRole("heading", { name: "Restorable Rita" })).toBeVisible();
    const detailPanel = page.locator("aside").filter({ hasText: "Restorable Rita" });
    await expect(detailPanel.getByText("Archived", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Archive", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Restore", exact: true })).toBeVisible();
    await expect(page.getByText("archived note")).toBeVisible();

    // Restore returns the customer to the active directory.
    await page.getByRole("button", { name: "Restore", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Restorable Rita");
    await dialog.getByRole("button", { name: "Restore customer" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Customer restored." })
    ).toBeVisible();
    await expect(page.getByText("No customers found")).toBeVisible();

    // Filter preserved: unchecking shows the customer back in the active list.
    await page.getByRole("checkbox", { name: "Show archived" }).uncheck();
    await expect(dataRows(page)).toHaveCount(1);
    await expect(dataRows(page).first()).toContainText("Restorable Rita");
  });

  test("archiving the last customer on page 2 clamps to a valid page", async ({
    page,
    request,
  }) => {
    const ownerEmail = uniqueEmail();
    await apiRegister(request, ownerEmail);
    await apiLogin(request, ownerEmail, TEST_PASSWORD);
    // 21 ACTIVE customers → page 2 holds exactly one (oldest by createdAt DESC).
    await seedCustomers(request, 21, "ClampSeed");

    await loginViaUi(page, { email: ownerEmail, password: TEST_PASSWORD });
    await page.goto("/customers");
    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.getByText("Page 2 of 2 · 21 customers")).toBeVisible();
    await expect(dataRows(page)).toHaveCount(1);

    await dataRows(page).first().click();
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Archive customer" })
      .click();

    await expect(
      page.getByRole("status").filter({ hasText: "Customer archived." })
    ).toBeVisible();
    // 20 remaining customers fit on page 1 — pagination disappears entirely.
    await expect(dataRows(page)).toHaveCount(20);
    await expect(page.getByRole("button", { name: "Next" })).toHaveCount(0);
    await expect(page.getByText(/Page \d+ of \d+/)).toHaveCount(0);
  });
});

test.describe("Customer Management — AGENT authorization", () => {
  test("agent sees read-only directory without notes or OWNER controls", async ({
    page,
    request,
    playwright,
  }) => {
    const ownerEmail = uniqueEmail();
    await apiRegister(request, ownerEmail);
    await apiLogin(request, ownerEmail, TEST_PASSWORD);
    await createCustomerApi(request, {
      name: "Agent Visible",
      email: uniqueEmail(),
      notes: "owner-only note text",
    });
    const agentEmail = await provisionAgent(playwright, request);

    const customerRequests: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes("/api/v1/customers")) customerRequests.push(r.url());
    });

    await loginViaUi(page, { email: agentEmail, password: AGENT_PASSWORD });
    await page.goto("/customers");

    await expect(page.getByRole("heading", { name: "Customer Directory" })).toBeVisible();
    await expect(dataRows(page)).toHaveCount(1);

    // No OWNER-only controls anywhere.
    await expect(page.getByRole("button", { name: "New customer" })).toHaveCount(0);
    await expect(page.getByRole("checkbox", { name: "Show archived" })).toHaveCount(0);

    // Detail loads but exposes no notes and no mutation controls.
    await dataRows(page).first().click();
    await expect(page.getByRole("heading", { name: "Agent Visible" })).toBeVisible();
    await expect(page.getByText("Internal notes")).toHaveCount(0);
    await expect(page.getByText("owner-only note text")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Archive", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Restore", exact: true })).toHaveCount(0);

    // AGENT must never send archived=true (Decision 17).
    expect(customerRequests.length).toBeGreaterThan(0);
    for (const url of customerRequests) {
      expect(url).not.toContain("archived=true");
    }

    // Backend authorization remains authoritative for direct API calls.
    const agentApi = await playwright.request.newContext();
    try {
      const agentLogin = await agentApi.post(`${API_BASE}/auth/login`, {
        data: { email: agentEmail, password: AGENT_PASSWORD },
        headers: { Origin: APP_URL, "X-Forwarded-For": uniqueClientIp() },
      });
      if (!agentLogin.ok()) {
        throw new Error(
          `agentApi login failed: ${agentLogin.status()} ${await agentLogin.text()}`
        );
      }
      const res = await agentApi.post(`${API_BASE}/customers`, {
        data: { name: "Agent Attempt" },
        headers: { Origin: APP_URL, "X-Forwarded-For": uniqueClientIp() },
      });
      expect(res.status()).toBe(403);
    } finally {
      await agentApi.dispose();
    }
  });
});
