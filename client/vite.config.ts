import { defineConfig, defaultExclude } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: "./src/test/setup.ts",
    // Playwright specs live in e2e/ and run under `npm run test:e2e`, not Vitest.
    exclude: [...defaultExclude, "e2e/**"],
  },
});
