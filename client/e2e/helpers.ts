import type { APIRequestContext, Page } from "@playwright/test";

export const API_BASE = "http://localhost:4001/api/v1";
export const APP_URL = "http://localhost:5173";

let ipCounter = 0;
export function uniqueClientIp(): string {
  ipCounter += 1;
  return `10.88.${Math.floor(ipCounter / 200)}.${ipCounter % 200}`;
}

let emailCounter = 0;
export function uniqueEmail(): string {
  emailCounter += 1;
  return `e2e-${Date.now()}-${emailCounter}-${Math.random().toString(36).slice(2, 8)}@resolvex.test`;
}

export function uniqueBusinessName(): string {
  return `E2E Business ${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

const TEST_PASSWORD = "E2eTestPass123!";

/** API-level registration against the e2e server (resolvex_test only). */
export async function apiRegister(
  request: APIRequestContext,
  email: string,
  password = TEST_PASSWORD
): Promise<void> {
  const res = await request.post(`${API_BASE}/auth/register`, {
    data: {
      businessName: uniqueBusinessName(),
      ownerName: "E2E Owner",
      email,
      password,
    },
    headers: { Origin: APP_URL, "X-Forwarded-For": uniqueClientIp() },
  });
  if (!res.ok()) {
    throw new Error(`apiRegister failed: ${res.status()} ${await res.text()}`);
  }
}

export async function fillRegisterForm(
  page: Page,
  values: { businessName: string; ownerName: string; email: string; password: string }
): Promise<void> {
  await page.getByPlaceholder("Northstar Electronics").fill(values.businessName);
  await page.getByPlaceholder("Alex Morgan").fill(values.ownerName);
  await page.getByPlaceholder("alex@northstarelectronics.com").fill(values.email);
  await page.getByPlaceholder("Minimum 8 characters").fill(values.password);
  await page.getByPlaceholder("Re-enter password").fill(values.password);
  await page.getByRole("checkbox").check();
}

export async function submitLoginForm(page: Page, email: string, password: string): Promise<void> {
  await page.locator("#login-email").fill(email);
  await page.locator("#login-password").fill(password);
  await page.getByRole("button", { name: "Sign in to workspace" }).click();
}

export async function loginViaUi(
  page: Page,
  credentials: { email: string; password?: string }
): Promise<void> {
  await page.goto("/login");
  await submitLoginForm(page, credentials.email, credentials.password ?? TEST_PASSWORD);
  await page.waitForURL("**/dashboard");
}

export async function registerViaUi(
  page: Page,
  overrides: Partial<{ businessName: string; ownerName: string; email: string; password: string }> = {}
): Promise<{ email: string; password: string }> {
  const email = overrides.email ?? uniqueEmail();
  const password = overrides.password ?? TEST_PASSWORD;
  await page.goto("/register");
  await fillRegisterForm(page, {
    businessName: overrides.businessName ?? uniqueBusinessName(),
    ownerName: overrides.ownerName ?? "E2E Owner",
    email,
    password,
  });
  await page.getByRole("button", { name: "Create workspace" }).click();
  await page.waitForURL("**/dashboard");
  return { email, password };
}
