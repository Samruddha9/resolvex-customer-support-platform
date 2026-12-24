import { test, expect } from "./fixtures";
import { registerViaUi } from "./helpers";

test.describe("Auth initialization & backend outage", () => {
  test("outage during /auth/me shows unavailable state; retry restores session", async ({
    page,
  }) => {
    await registerViaUi(page);
    await expect(page.getByText("Business Dashboard").first()).toBeVisible();

    // Simulate backend outage for the session-check request only.
    await page.route("**/api/v1/auth/me", (route) => route.abort());
    await page.reload();

    await expect(
      page.getByText(/couldn't reach the ResolveX service/i)
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();

    // Backend recovers → retry restores the authenticated dashboard.
    await page.unroute("**/api/v1/auth/me");
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByText("Business Dashboard").first()).toBeVisible();
  });

  test("outage for a guest shows unavailable state; retry leads to login", async ({
    page,
  }) => {
    await page.route("**/api/v1/auth/me", (route) => route.abort());
    await page.goto("/dashboard");

    await expect(
      page.getByText(/couldn't reach the ResolveX service/i)
    ).toBeVisible();

    await page.unroute("**/api/v1/auth/me");
    await page.getByRole("button", { name: "Try again" }).click();
    // 401 → guest → protected route redirects to login.
    await expect(page).toHaveURL(/\/login/);
  });
});
