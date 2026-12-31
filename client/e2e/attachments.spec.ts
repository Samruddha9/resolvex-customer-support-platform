import { test, expect } from "./fixtures";
import type { APIRequestContext } from "@playwright/test";
import {
  API_BASE,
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
}

async function apiLogin(request: APIRequestContext, email: string): Promise<void> {
  const res = await request.post(`${API_BASE}/auth/login`, {
    data: { email, password: TEST_PASSWORD },
    headers: { Origin: "http://localhost:5173", "X-Forwarded-For": uniqueClientIp() },
  });
  if (!res.ok()) throw new Error(`apiLogin failed: ${res.status()}`);
}

async function apiHeaders() {
  return { Origin: "http://localhost:5173", "X-Forwarded-For": uniqueClientIp() };
}

async function createCustomerApi(request: APIRequestContext): Promise<CustomerRecord> {
  const res = await request.post(`${API_BASE}/customers`, {
    data: { name: `E2E Att Customer ${Date.now()}`, email: uniqueEmail() },
    headers: await apiHeaders(),
  });
  expect(res.status()).toBe(201);
  return ((await res.json()) as { customer: CustomerRecord }).customer;
}

async function createTicketApi(
  request: APIRequestContext,
  customerId: string
): Promise<{ ticket: TicketRecord; accessUrl: string }> {
  const res = await request.post(`${API_BASE}/tickets`, {
    data: {
      customerId,
      subject: `E2E attachments ${Date.now()}`,
      description: "Attachment E2E ticket",
      category: "GENERAL",
    },
    headers: await apiHeaders(),
  });
  expect(res.status()).toBe(201);
  const body = (await res.json()) as {
    ticket: TicketRecord;
    access: { url: string };
  };
  return { ticket: body.ticket, accessUrl: body.access.url };
}

async function exchangeCustomerSessionApi(request: APIRequestContext, accessUrl: string) {
  const token = new URL(accessUrl).searchParams.get("token");
  const res = await request.post(`${API_BASE}/portal/session/exchange`, {
    data: { token },
    headers: await apiHeaders(),
  });
  expect(res.status()).toBe(200);
}

function accessPath(accessUrl: string): string {
  const url = new URL(accessUrl);
  return `${url.pathname}${url.search}`;
}

const PNG = {
  name: "e2e-photo.png",
  mimeType: "image/png",
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64"
  ),
};

test.describe("staff attachments (6D.7)", () => {
  test("staff attaches a file to a reply; chip appears under the message", async ({
    page,
    request,
  }) => {
    const email = uniqueEmail();
    await apiRegister(request, email);
    await apiLogin(request, email);
    const customer = await createCustomerApi(request);
    const { ticket } = await createTicketApi(request, customer.customerId);

    await loginViaUi(page, { email });
    await page.goto(`/tickets/${ticket.ticketId}`);

    const conversation = page.locator('section[aria-label="Customer conversation"]');
    await expect(conversation).toBeVisible();

    // Stage a file in the reply composer and send.
    await conversation.locator('input[type="file"]').setInputFiles(PNG);
    await expect(
      conversation.getByRole("list", { name: "Staged files" }).getByText("e2e-photo.png")
    ).toBeVisible();
    await conversation.getByLabel("Staff reply message").fill("Reply with attachment");
    await conversation.getByRole("button", { name: "Send reply" }).click();

    // Upload completes and the chip groups under the new staff message
    // (the transient "Uploaded" status row clears once done items finish).
    await expect(
      conversation.locator('[data-attachment-id][data-state="scanning"]')
    ).toHaveCount(1, { timeout: 20_000 });
    await expect(conversation.getByText(/e2e-photo\.png \(/)).toBeVisible();
  });

  test("staff attaches a file to an internal note; portal never sees it", async ({
    page,
    request,
  }) => {
    const email = uniqueEmail();
    await apiRegister(request, email);
    await apiLogin(request, email);
    const customer = await createCustomerApi(request);
    const { ticket, accessUrl } = await createTicketApi(request, customer.customerId);

    await loginViaUi(page, { email });
    await page.goto(`/tickets/${ticket.ticketId}`);

    // Second file input on the page belongs to the internal-note composer.
    await page.locator('input[type="file"]').nth(1).setInputFiles(PNG);
    await page.getByRole("textbox", { name: "Internal note" }).fill("Note with attachment");
    await page.getByRole("button", { name: "Add note" }).click();

    await expect(page.locator('[data-attachment-id][data-state="scanning"]').first()).toBeVisible({
      timeout: 20_000,
    });

    // Customer portal must never render the internal-note attachment.
    await exchangeCustomerSessionApi(request, accessUrl);
    await page.goto(accessPath(accessUrl));
    await expect(page.getByText("E2E attachments").first()).toBeVisible();
    await page.waitForLoadState("networkidle");
    await expect(page.getByText(/e2e-photo\.png/)).toHaveCount(0);
  });

  test("staff deletes an attachment via the confirm dialog", async ({ page, request }) => {
    const email = uniqueEmail();
    await apiRegister(request, email);
    await apiLogin(request, email);
    const customer = await createCustomerApi(request);
    const { ticket } = await createTicketApi(request, customer.customerId);

    await loginViaUi(page, { email });
    await page.goto(`/tickets/${ticket.ticketId}`);

    const conversation = page.locator('section[aria-label="Customer conversation"]');
    await conversation.locator('input[type="file"]').setInputFiles(PNG);
    await conversation.getByLabel("Staff reply message").fill("Reply to delete");
    await conversation.getByRole("button", { name: "Send reply" }).click();
    await expect(
      conversation.locator('[data-attachment-id][data-state="scanning"]')
    ).toHaveCount(1, { timeout: 20_000 });

    await conversation.getByRole("button", { name: /Delete e2e-photo\.png/ }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("button", { name: "Delete attachment" }).click();

    // Chip disappears after the list refreshes.
    await expect(
      conversation.locator('[data-attachment-id]')
    ).toHaveCount(0, { timeout: 15_000 });
  });
});

test.describe("customer portal attachments (6D.7)", () => {
  test("customer attaches a file to a reply; chip groups under the message", async ({
    page,
    request,
  }) => {
    const email = uniqueEmail();
    await apiRegister(request, email);
    await apiLogin(request, email);
    const customer = await createCustomerApi(request);
    const { ticket, accessUrl } = await createTicketApi(request, customer.customerId);

    await page.goto(accessPath(accessUrl));
    await expect(page.getByLabel("Reply message")).toBeVisible();

    await page.locator('input[type="file"]').setInputFiles(PNG);
    await expect(
      page.getByRole("list", { name: "Staged files" }).getByText("e2e-photo.png")
    ).toBeVisible();
    await page.getByLabel("Reply message").fill("Customer reply with file");
    await page.getByRole("button", { name: "Send reply" }).click();

    await expect(page.locator('[data-attachment-id][data-state="scanning"]')).toHaveCount(1, {
      timeout: 20_000,
    });
    await expect(page.getByText(/e2e-photo\.png \(/)).toBeVisible();
    await expect(page.getByText("Security check in progress…").first()).toBeVisible();
    // No delete affordance for customers.
    await expect(page.getByRole("button", { name: /Delete/ })).toHaveCount(0);
  });
});
