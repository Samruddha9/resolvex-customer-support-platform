import type { Express } from "express";
import { createApp } from "../../src/app";

let ipCounter = 0;

/**
 * Creates an Express app instance for HTTP integration tests.
 * `trust proxy: 1` enables X-Forwarded-For handling so each test can use a
 * unique client IP and avoid sharing rate-limit buckets. Numeric hop count
 * keeps express-rate-limit validations satisfied.
 */
export function createTestApp(): Express {
  const app = createApp();
  app.set("trust proxy", 1);
  return app;
}

/** Returns a unique RFC1918 address per call for X-Forwarded-For isolation. */
export function uniqueClientIp(): string {
  ipCounter += 1;
  return `10.99.${Math.floor(ipCounter / 200)}.${ipCounter % 200}`;
}
