/**
 * E2E-only API server entry point.
 *
 * - Loads ONLY server/.env.test (never .env).
 * - Forces NODE_ENV=test and verifies DATABASE_URL targets resolvex_test
 *   BEFORE any application module is imported.
 * - Enables trust proxy so Playwright tests can isolate rate-limit buckets
 *   via unique X-Forwarded-For addresses (same technique as tests/helpers).
 * - Production src/server.ts is untouched.
 */
import { config as loadEnvFile } from "dotenv";
import { fileURLToPath } from "node:url";

async function main(): Promise<void> {
  const envTestPath = fileURLToPath(new URL("../.env.test", import.meta.url));
  const loaded = loadEnvFile({ path: envTestPath });
  if (loaded.error) {
    throw new Error(`[e2e-server] Failed to load .env.test (${envTestPath}): ${loaded.error.message}`);
  }

  process.env.NODE_ENV = "test";

  const raw = process.env.DATABASE_URL;
  let dbName = "";
  try {
    dbName = new URL(raw ?? "").pathname;
  } catch {
    dbName = "";
  }
  if (dbName !== "/resolvex_test") {
    throw new Error(
      "[e2e-server] Refusing to start: DATABASE_URL does not target the approved test database resolvex_test."
    );
  }

  const { createApp } = await import("../src/app");
  const { env } = await import("../src/config/env");

  const app = createApp();
  app.set("trust proxy", 1);

  app.listen(env.port, () => {
    console.log(
      `[e2e-server] ResolveX test API listening on http://localhost:${env.port} (database: resolvex_test)`
    );
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
