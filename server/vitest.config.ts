import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // Integration tests share resolvex_test; run files serially to avoid
    // cross-file cleanup races.
    fileParallelism: false,
    setupFiles: ["./tests/setup.ts"],
  },
});
