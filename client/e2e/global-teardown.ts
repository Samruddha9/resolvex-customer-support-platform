import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/**
 * Runs the scoped e2e cleanup against resolvex_test after every suite run
 * (pass or fail). Deletes only records in the e2e-* namespace by exact ID.
 */
export default async function globalTeardown(): Promise<void> {
  const serverDir = fileURLToPath(new URL("../../server", import.meta.url));
  try {
    execSync("npx tsx tests/e2e-cleanup.ts", {
      cwd: serverDir,
      stdio: "inherit",
    });
  } catch (err) {
    console.error("[e2e teardown] cleanup script failed:", err);
  }
}
