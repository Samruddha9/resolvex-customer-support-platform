import { test, expect } from "./fixtures";
import {
  apiRegister,
  fillRegisterForm,
  loginViaUi,
  registerViaUi,
  submitLoginForm,
  uniqueBusinessName,
  uniqueEmail,
} from "./helpers";

test.describe("Registration & login", () => {
  test("successful registration auto-logs in and lands on dashboard", async ({ page }) => {
    await registerViaUi(page);
    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.getByText("Business Dashboard").first()).toBeVisible();
  });

  test("duplicate email shows a field-level error", async ({ page, request }) => {
    const email = uniqueEmail();
    await apiRegister(request, email);

    await page.goto("/register");
    await fillRegisterForm(page, {
      businessName: uniqueBusinessName(),
      ownerName: "E2E Owner",
      email,
      password: "E2eTestPass123!",
    });
    await page.getByRole("button", { name: "Create workspace" }).click();

    await expect(
      page.getByText("An account with this email already exists.")
    ).toBeVisible();
    await expect(page).toHaveURL(/\/register/);
  });

  test("invalid registration input shows client-side errors", async ({ page }) => {
    await page.goto("/register");
    await page.getByRole("button", { name: "Create workspace" }).click();
    await expect(page.getByText("Business name is required.")).toBeVisible();
    await expect(page.getByText("Owner full name is required.")).toBeVisible();
    await expect(page.getByText("Business email is required.")).toBeVisible();
    await expect(page.getByText("Password is required.")).toBeVisible();
  });

  test("successful login reaches the dashboard", async ({ page, request }) => {
    const email = uniqueEmail();
    await apiRegister(request, email);
    await loginViaUi(page, { email });
    await expect(page.getByText("Business Dashboard").first()).toBeVisible();
  });

  test("invalid credentials show a generic error", async ({ page }) => {
    await page.goto("/login");
    await submitLoginForm(page, "nobody@resolvex.test", "WrongPassword123!");
    await expect(page.getByRole("alert")).toHaveText("Invalid email or password.");
    await expect(page).toHaveURL(/\/login/);
  });

  test("session persists across page refresh", async ({ page, request }) => {
    const email = uniqueEmail();
    await apiRegister(request, email);
    await loginViaUi(page, { email });
    await page.reload();
    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.getByText("Business Dashboard").first()).toBeVisible();
  });
});
