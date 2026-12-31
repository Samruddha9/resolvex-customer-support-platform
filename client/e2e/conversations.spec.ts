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

interface CustomerRecord {
  customerId: string;
}

interface TicketRecord {
  ticketId: string;
  reference: string;
  subject: string;
}

async function apiLogin(request: APIRequestContext, email: string): Promise<void> {
  const res = await request.post(`${API_BASE}/auth/login`, {
    data: { email, password: TEST_PASSWORD },
    headers: { Origin: APP_URL, "X-Forwarded-For": uniqueClientIp() },
  });
  if (!res.ok()) {
    throw new Error(`apiLogin failed: ${res.status()} ${await res.text()}`);
  }
}

async function apiHeaders(): Promise<Record<string, string>> {
  return { Origin: APP_URL, "X-Forwarded-For": uniqueClientIp() };
}

async function createCustomerApi(request: APIRequestContext): Promise<CustomerRecord> {
  const res = await request.post(`${API_BASE}/customers`, {
    data: { name: `E2E Customer ${Date.now()}`, email: uniqueEmail() },
    headers: await apiHeaders(),
  });
  expect(res.status(), `createCustomer failed: ${await res.text()}`).toBe(201);
  const body = (await res.json()) as { customer: CustomerRecord };
  return body.customer;
}

async function createTicketApi(
  request: APIRequestContext,
  customerId: string,
  overrides: { subject?: string; description?: string } = {}
): Promise<{ ticket: TicketRecord; accessUrl: string }> {
  const subject = overrides.subject ?? `E2E ticket ${Date.now()}`;
  const description = overrides.description ?? `Description for ${subject}`;
  const res = await request.post(`${API_BASE}/tickets`, {
    data: { customerId, subject, description, category: "GENERAL" },
    headers: await apiHeaders(),
  });
  expect(res.status(), `createTicket failed: ${await res.text()}`).toBe(201);
  const body = (await res.json()) as {
    ticket: TicketRecord;
    access: { url: string };
  };
  return { ticket: body.ticket, accessUrl: body.access.url };
}

async function postStaffMessageApi(
  request: APIRequestContext,
  ticketId: string,
  body: string
): Promise<void> {
  const res = await request.post(`${API_BASE}/tickets/${ticketId}/messages`, {
    data: { body },
    headers: await apiHeaders(),
  });
  expect(res.status(), `postStaffMessage failed: ${await res.text()}`).toBe(201);
}

/** Exchanges an access-link token for a customer session on this request context. */
async function exchangeCustomerSessionApi(
  request: APIRequestContext,
  accessUrl: string
): Promise<void> {
  const token = new URL(accessUrl).searchParams.get("token");
  expect(token, "accessUrl missing token").toBeTruthy();
  const res = await request.post(`${API_BASE}/portal/session/exchange`, {
    data: { token },
    headers: await apiHeaders(),
  });
  expect(res.status(), `exchange failed: ${await res.text()}`).toBe(200);
}

/** Posts a CUSTOMER reply through the portal API (customer session cookie). */
async function postCustomerMessageApi(
  request: APIRequestContext,
  ticketId: string,
  body: string
): Promise<void> {
  const res = await request.post(`${API_BASE}/portal/tickets/${ticketId}/messages`, {
    data: { body },
    headers: await apiHeaders(),
  });
  expect(res.status(), `postCustomerMessage failed: ${await res.text()}`).toBe(201);
}

/** Extracts the path+query from a client access URL for same-origin navigation. */
function accessPath(accessUrl: string): string {
  const url = new URL(accessUrl);
  return `${url.pathname}${url.search}`;
}

test.describe("customer conversation (portal)", () => {
  test("customer opens the access link, views the conversation, and replies", async ({
    page,
    request,
  }) => {
    const email = uniqueEmail();
    await apiRegister(request, email);
    await apiLogin(request, email);
    const customer = await createCustomerApi(request);
    const { ticket, accessUrl } = await createTicketApi(request, customer.customerId, {
      subject: "E2E portal reply subject",
      description: "Initial problem description from customer",
    });
    // Staff-created tickets have no initial Message; seed the customer's
    // opening message through the portal API.
    await exchangeCustomerSessionApi(request, accessUrl);
    await postCustomerMessageApi(
      request,
      ticket.ticketId,
      "Initial problem description from customer"
    );

    await page.goto(accessPath(accessUrl));

    // Ticket summary and first customer message render.
    await expect(page.getByText("E2E portal reply subject").first()).toBeVisible();
    await expect(page.getByText("Initial problem description from customer")).toBeVisible();
    await expect(page.getByText("You").first()).toBeVisible();

    // Customer reply via the composer.
    await page.getByLabel("Reply message").fill("Customer follow-up via UI");
    await page.getByRole("button", { name: "Send reply" }).click();
    await expect(page.getByText("Customer follow-up via UI")).toBeVisible();

    // Staff reply via API appears after reload.
    await postStaffMessageApi(request, ticket.ticketId, "Staff answer from agent");
    await page.reload();
    await expect(page.getByText("Customer follow-up via UI")).toBeVisible();
    await expect(page.getByText("Staff answer from agent")).toBeVisible();
    await expect(page.getByText("Support team").first()).toBeVisible();
  });

  test("whitespace-only reply is rejected client-side", async ({ page, request }) => {
    const email = uniqueEmail();
    await apiRegister(request, email);
    await apiLogin(request, email);
    const customer = await createCustomerApi(request);
    const { ticket, accessUrl } = await createTicketApi(request, customer.customerId);

    await page.goto(accessPath(accessUrl));
    await expect(page.getByLabel("Reply message")).toBeVisible();

    await page.getByLabel("Reply message").fill("   \n  ");
    await page.getByRole("button", { name: "Send reply" }).click();
    await expect(page.getByRole("alert")).toContainText("Write a message before sending");
  });

  test("cursor pagination appends newer messages without duplicates", async ({
    page,
    request,
  }) => {
    const email = uniqueEmail();
    await apiRegister(request, email);
    await apiLogin(request, email);
    const customer = await createCustomerApi(request);
    const { ticket, accessUrl } = await createTicketApi(request, customer.customerId, {
      description: "pagination seed",
    });
    await exchangeCustomerSessionApi(request, accessUrl);
    await postCustomerMessageApi(request, ticket.ticketId, "pagination seed message");

    // 1 customer + 21 staff messages = 22 total; page size is 20.
    for (let i = 1; i <= 21; i += 1) {
      await postStaffMessageApi(request, ticket.ticketId, `staff msg ${i}`);
    }

    await page.goto(accessPath(accessUrl));

    await expect(page.locator('article[data-sender-type]')).toHaveCount(20);
    await page.getByRole("button", { name: "Load more messages" }).click();
    await expect(page.locator('article[data-sender-type]')).toHaveCount(22);
    await expect(page.getByText("staff msg 21")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Load more messages" })
    ).not.toBeVisible();
  });

  test("invalid ticket session shows the expired state", async ({ page }) => {
    await page.goto("/support/ticket/does-not-exist");
    await expect(page.getByText("Session expired")).toBeVisible();
  });
});

test.describe("staff conversation (ticket detail)", () => {
  test("staff views the public conversation separately from internal notes and replies", async ({
    page,
    request,
  }) => {
    const email = uniqueEmail();
    await apiRegister(request, email);
    await apiLogin(request, email);
    const customer = await createCustomerApi(request);
    const { ticket, accessUrl } = await createTicketApi(request, customer.customerId, {
      subject: "E2E staff conversation",
      description: "Customer-visible problem body",
    });
    // Staff-created tickets have no initial Message; seed one as the
    // customer via the portal API so the conversation is non-empty.
    await exchangeCustomerSessionApi(request, accessUrl);
    await postCustomerMessageApi(
      request,
      ticket.ticketId,
      "Customer-visible problem body"
    );

    await loginViaUi(page, { email });
    await page.goto(`/tickets/${ticket.ticketId}`);

    // Public conversation renders the customer message.
    const conversation = page.locator('section[aria-label="Customer conversation"]');
    await expect(conversation.getByText("Customer-visible problem body")).toBeVisible();
    await expect(conversation.getByText("Customer").first()).toBeVisible();

    // Staff reply via the composer appears as a public message.
    await page.getByLabel("Staff reply message").fill("Agent public reply");
    await page.getByRole("button", { name: "Send reply" }).click();
    await expect(conversation.getByText("Agent public reply")).toBeVisible();
    await expect(conversation.getByText("Support team").first()).toBeVisible();

    // Internal note stays private: visible with its label, absent from the
    // public conversation region.
    await page.getByRole("textbox", { name: "Internal note" }).fill("Secret internal note body");
    await page.getByRole("button", { name: "Add note" }).click();
    await expect(page.getByText("Secret internal note body")).toBeVisible();
    await expect(
      conversation.getByText("Secret internal note body")
    ).not.toBeVisible();
    await expect(page.getByText("Internal note · Private to team").first()).toBeVisible();
  });
});
