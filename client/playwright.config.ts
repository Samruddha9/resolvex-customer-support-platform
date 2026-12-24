import { defineConfig } from "@playwright/test";

/**
 * ResolveX Phase 3 E2E configuration.
 *
 * Starts two real servers:
 *  - API: server/tests/e2e-server.ts → NODE_ENV=test, resolvex_test, PORT=4001,
 *    trust proxy enabled (test-only entry; production server.ts untouched).
 *  - Client: vite dev server on :5173 with VITE_API_BASE_URL pointed at :4001
 *    via process env (client/.env file is not modified).
 *
 * Stop any running dev servers on :5173 / :4001 before executing.
 */
export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  expect: { timeout: 10_000 },
  retries: 0,
  workers: 1,
  globalTeardown: "./e2e/global-teardown.ts",
  use: {
    baseURL: "http://localhost:5173",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
  webServer: [
    {
      command: "npx tsx tests/e2e-server.ts",
      cwd: "../server",
      url: "http://localhost:4001/api/v1/health",
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "npx vite --port 5173 --strictPort",
      url: "http://localhost:5173",
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        VITE_API_BASE_URL: "http://localhost:4001/api/v1",
      },
    },
  ],
});
