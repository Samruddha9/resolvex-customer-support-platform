import { test, expect } from "./fixtures";
import {
  apiRegister,
  loginViaUi,
  registerViaUi,
  uniqueEmail,
} from "./helpers";

test.describe("Password recovery", () => {
  test("full reset journey: forgot → dev reset link → reset → login with new password", async ({
    page,
    request,
  }) => {
    const email = uniqueEmail();
    const newPassword = "BrandNewPass456!";
    await apiRegister(request, email);

    // Guest flow: request a reset link.
    await page.goto("/forgot-password");
    await page.getByPlaceholder("you@company.com").fill(email);
    await page.getByRole("button", { name: "Send reset link" }).click();
    await expect(page.getByText("Check your inbox")).toBeVisible();

    // Dev-only affordance exposes the reset URL (never in production).
    const resetUrlInput = page.locator('input[aria-label="Password reset link"]');
    await expect(resetUrlInput).toBeVisible();
    const resetUrl = await resetUrlInput.inputValue();
    expect(resetUrl).toContain("/reset-password?token=");

    // Open the reset link and set a new password.
    await page.goto(resetUrl);
    await page.getByPlaceholder("Minimum 8 characters").fill(newPassword);
    await page.getByPlaceholder("Re-enter new password").fill(newPassword);
    await page.getByRole("button", { name: "Update password" }).click();
    await expect(page.getByText("Password updated")).toBeVisible();

    await page.getByRole("button", { name: "Continue to sign in" }).click();
    await expect(page).toHaveURL(/\/login/);

    // Old password no longer works implicitly; new password does.
    await loginViaUi(page, { email, password: newPassword });
    await expect(page.getByText("Business Dashboard").first()).toBeVisible();
  });

  test("unknown email produces the identical enumeration-safe confirmation", async ({ page }) => {
    await page.goto("/forgot-password");
    await page.getByPlaceholder("you@company.com").fill(uniqueEmail());
    await page.getByRole("button", { name: "Send reset link" }).click();
    await expect(page.getByText("Check your inbox")).toBeVisible();
    // No resetUrl is generated for unknown accounts — dev box must not appear.
    await expect(page.locator('input[aria-label="Password reset link"]')).toHaveCount(0);
  });

  test("invalid reset token shows understandable feedback", async ({ page }) => {
    await page.goto("/reset-password?token=definitely-not-a-real-token");
    await page.getByPlaceholder("Minimum 8 characters").fill("ValidPass123!");
    await page.getByPlaceholder("Re-enter new password").fill("ValidPass123!");
    await page.getByRole("button", { name: "Update password" }).click();
    await expect(
      page.getByText("This reset link is invalid or has expired.")
    ).toBeVisible();
  });

  test("missing reset token shows the invalid-link state", async ({ page }) => {
    await page.goto("/reset-password");
    await expect(page.getByText("Invalid reset link")).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Request a new reset link" })
    ).toBeVisible();
  });

  test("client-side validation: short password and mismatched confirmation", async ({ page }) => {
    await page.goto("/reset-password?token=some-token");

    await page.getByPlaceholder("Minimum 8 characters").fill("short");
    await page.getByPlaceholder("Re-enter new password").fill("short");
    await page.getByRole("button", { name: "Update password" }).click();
    await expect(page.getByText("Password must be at least 8 characters.")).toBeVisible();

    await page.getByPlaceholder("Minimum 8 characters").fill("LongEnough123!");
    await page.getByPlaceholder("Re-enter new password").fill("Different456!");
    await page.getByRole("button", { name: "Update password" }).click();
    await expect(page.getByText("Passwords do not match.")).toBeVisible();
  });

  test("an already-consumed reset token is rejected", async ({ page, request }) => {
    const email = uniqueEmail();
    await apiRegister(request, email);

    await page.goto("/forgot-password");
    await page.getByPlaceholder("you@company.com").fill(email);
    await page.getByRole("button", { name: "Send reset link" }).click();
    const resetUrl = await page
      .locator('input[aria-label="Password reset link"]')
      .inputValue();

    // Consume the token.
    await page.goto(resetUrl);
    await page.getByPlaceholder("Minimum 8 characters").fill("FirstPass123!");
    await page.getByPlaceholder("Re-enter new password").fill("FirstPass123!");
    await page.getByRole("button", { name: "Update password" }).click();
    await expect(page.getByText("Password updated")).toBeVisible();

    // Reuse the same link — must fail.
    await page.goto(resetUrl);
    await page.getByPlaceholder("Minimum 8 characters").fill("SecondPass123!");
    await page.getByPlaceholder("Re-enter new password").fill("SecondPass123!");
    await page.getByRole("button", { name: "Update password" }).click();
    await expect(
      page.getByText("This reset link is invalid or has expired.")
    ).toBeVisible();
  });

  test("reset-password route is accessible while authenticated", async ({ page }) => {
    await registerViaUi(page);
    await page.goto("/reset-password?token=some-token");
    // Unguarded route: the form renders (no redirect to /dashboard or /login).
    await expect(page.getByText("Choose a new password")).toBeVisible();
  });
});
