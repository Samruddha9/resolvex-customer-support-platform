import { test as base, expect } from "@playwright/test";
import { uniqueClientIp } from "./helpers";

/**
 * Each test gets a fresh browser context with a unique X-Forwarded-For
 * address. The e2e API server runs with trust proxy, so every test has an
 * isolated rate-limit bucket — same technique as server/tests/helpers.
 */
export const test = base.extend({
  context: async ({ browser }, use) => {
    const context = await browser.newContext({
      extraHTTPHeaders: { "X-Forwarded-For": uniqueClientIp() },
    });
    await use(context);
    await context.close();
  },
});

export { expect };
