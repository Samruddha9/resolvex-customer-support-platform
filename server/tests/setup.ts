import { config as loadEnvFile } from "dotenv";
import { fileURLToPath } from "node:url";

/**
 * Test environment bootstrap — runs before any application module
 * (env config, Prisma client, Express app) is imported by a test file.
 *
 * - Loads ONLY server/.env.test (never .env).
 * - Forces NODE_ENV=test.
 * - Validates DATABASE_URL targets the dedicated resolvex_test database
 *   before Prisma can initialize. Fails fast otherwise.
 */

const envTestPath = fileURLToPath(new URL("../.env.test", import.meta.url));

const loaded = loadEnvFile({ path: envTestPath });
if (loaded.error) {
  throw new Error(
    `[test-setup] Failed to load .env.test (${envTestPath}): ${loaded.error.message}`
  );
}

process.env.NODE_ENV = "test";

const EXPECTED = {
  protocol: "postgresql:",
  hostname: ["localhost", "127.0.0.1"],
  port: "5432",
  username: "resolvex_user",
  database: "resolvex_test",
} as const;

function assertTestDatabase(): void {
  const raw = process.env.DATABASE_URL;
  if (!raw) {
    throw new Error("[test-setup] DATABASE_URL is not set in .env.test.");
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("[test-setup] DATABASE_URL in .env.test is not a valid URL.");
  }

  const problems: string[] = [];
  if (url.protocol !== EXPECTED.protocol) problems.push("protocol");
  if (!EXPECTED.hostname.includes(url.hostname)) problems.push("host");
  if ((url.port || "5432") !== EXPECTED.port) problems.push("port");
  if (decodeURIComponent(url.username) !== EXPECTED.username) problems.push("role");
  if (url.pathname !== `/${EXPECTED.database}`) problems.push("database name");

  if (problems.length > 0) {
    // Never include credentials or the raw connection string in the error.
    throw new Error(
      `[test-setup] Refusing to run tests: DATABASE_URL does not target the ` +
        `approved test database (resolvex_test @ localhost:5432 as resolvex_user). ` +
        `Mismatched: ${problems.join(", ")}. ` +
        `Check server/.env.test — automated tests must never use the development database.`
    );
  }
}

assertTestDatabase();
