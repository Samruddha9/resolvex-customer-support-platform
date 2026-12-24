import { test, expect } from "./fixtures";
import { registerViaUi } from "./helpers";

test.describe("Logout", () => {
  test("successful logout clears auth state and blocks protected routes", async ({ page }) => {
    await registerViaUi(page);
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();

    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login/);

    // Session is gone server-side: protected route redirects again.
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/login/);
  });

  test("failed logout shows an error, stays signed in, and retry succeeds", async ({
    page,
  }) => {
    await registerViaUi(page);

    await page.route("**/api/v1/auth/logout", (route) =>
      route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "X", message: "x" } }),
      })
    );

    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(
      page.getByRole("alert").filter({ hasText: "Couldn't sign out" })
    ).toBeVisible();
    await expect(page).toHaveURL(/\/dashboard/);
    // Still authenticated: protected content remains.
    await expect(page.getByText("Business Dashboard").first()).toBeVisible();

    // Retry after the failure resolves → real logout succeeds.
    await page.unroute("**/api/v1/auth/logout");
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login/);
  });

  test("repeated clicks during an active logout trigger only one request", async ({
    page,
  }) => {
    await registerViaUi(page);

    let logoutRequests = 0;
    await page.route("**/api/v1/auth/logout", async (route) => {
      logoutRequests += 1;
      await new Promise((r) => setTimeout(r, 500));
      await route.continue();
    });

    const signOut = page.getByRole("button", { name: "Sign out" });
    await signOut.click();
    // Extra activation attempts while pending must not fire another request.
    await signOut.dispatchEvent("click");
    await signOut.dispatchEvent("click");

    await expect(page).toHaveURL(/\/login/, { timeout: 15_000 });
    expect(logoutRequests).toBe(1);
  });
});
