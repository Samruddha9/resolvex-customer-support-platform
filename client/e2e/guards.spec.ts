import { test, expect } from "./fixtures";
import {
  apiRegister,
  loginViaUi,
  registerViaUi,
  submitLoginForm,
  uniqueEmail,
} from "./helpers";

test.describe("Route guards & navigation", () => {
  test("guest visiting a protected route is redirected to login with ?next=", async ({ page }) => {
    await page.goto("/tickets");
    await expect(page).toHaveURL(/\/login\?next=/);
    const url = new URL(page.url());
    expect(url.searchParams.get("next")).toBe("/tickets");
  });

  test("?next= destination is preserved through login", async ({ page, request }) => {
    const email = uniqueEmail();
    await apiRegister(request, email);

    await page.goto("/tickets");
    await expect(page).toHaveURL(/\/login\?next=/);
    await submitLoginForm(page, email, "E2eTestPass123!");
    await page.waitForURL("**/tickets");
    await expect(page).toHaveURL(/\/tickets$/);
  });

  test("external ?next= destination falls back to dashboard", async ({ page, request }) => {
    const email = uniqueEmail();
    await apiRegister(request, email);

    await page.goto("/login?next=https%3A%2F%2Fevil.example.com");
    await submitLoginForm(page, email, "E2eTestPass123!");
    await page.waitForURL("**/dashboard");
    const url = new URL(page.url());
    expect(url.hostname).toBe("localhost");
    expect(url.pathname).toBe("/dashboard");
  });

  test("protocol-relative ?next= destination falls back to dashboard", async ({
    page,
    request,
  }) => {
    const email = uniqueEmail();
    await apiRegister(request, email);

    await page.goto("/login?next=%2F%2Fevil.example.com");
    await submitLoginForm(page, email, "E2eTestPass123!");
    await page.waitForURL("**/dashboard");
    expect(new URL(page.url()).pathname).toBe("/dashboard");
  });

  test("authenticated user visiting a guest-only route is redirected to dashboard", async ({
    page,
  }) => {
    await registerViaUi(page);
    await page.goto("/login");
    await expect(page).toHaveURL(/\/dashboard/);
  });

  test("public support portal is accessible without authentication", async ({ page }) => {
    await page.goto("/support/demo-business");
    await expect(page.getByText("Submit a support request").first()).toBeVisible();
  });

  test("public ticket submit and tracking routes remain accessible", async ({ page }) => {
    await page.goto("/support/demo-business/submit");
    await expect(
      page.getByRole("heading", { name: "Submit a support request" })
    ).toBeVisible();

    await page.goto("/support/ticket/RX-TEST-001");
    await expect(page.getByRole("heading").first()).toBeVisible();
  });

  test("unknown path renders the not-found screen", async ({ page }) => {
    await page.goto("/definitely-not-a-route");
    await expect(page.getByText("Page not found")).toBeVisible();
  });

  test("browser back and forward navigation work", async ({ page, request }) => {
    const email = uniqueEmail();
    await apiRegister(request, email);
    await loginViaUi(page, { email });

    await page.goto("/tickets");
    await expect(page).toHaveURL(/\/tickets/);
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard/);
    await page.goForward();
    await expect(page).toHaveURL(/\/tickets/);
  });
});
