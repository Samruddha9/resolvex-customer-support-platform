import { describe, it, expect, afterEach, vi } from "vitest";

/**
 * OBS-5 — UPLOAD_EXPIRY_SWEEP_INTERVAL_MS startup validation.
 * env.ts is a singleton module; each case re-imports it fresh after
 * vi.resetModules() with a mutated process.env.
 */

const KEY = "UPLOAD_EXPIRY_SWEEP_INTERVAL_MS";
const saved = process.env[KEY];

async function loadEnv() {
  vi.resetModules();
  return import("../../src/config/env");
}

afterEach(() => {
  vi.resetModules();
  if (saved === undefined) delete process.env[KEY];
  else process.env[KEY] = saved;
});

describe("OBS-5 — upload expiry sweep interval config", () => {
  it("defaults to 60000 ms when unset", async () => {
    delete process.env[KEY];
    const { env } = await loadEnv();
    expect(env.uploadExpirySweepIntervalMs).toBe(60_000);
  });

  it("defaults to 60000 ms when empty", async () => {
    process.env[KEY] = "";
    const { env } = await loadEnv();
    expect(env.uploadExpirySweepIntervalMs).toBe(60_000);
  });

  it("accepts a valid positive integer", async () => {
    process.env[KEY] = "5000";
    const { env } = await loadEnv();
    expect(env.uploadExpirySweepIntervalMs).toBe(5_000);
  });

  it("accepts boundary value 1", async () => {
    process.env[KEY] = "1";
    const { env } = await loadEnv();
    expect(env.uploadExpirySweepIntervalMs).toBe(1);
  });

  it.each(["abc", "1.5", "-5", "0", "12x", "1e3", "99999999999999999999"])(
    "rejects malformed/invalid value %j at startup",
    async (v) => {
      process.env[KEY] = v;
      await expect(loadEnv()).rejects.toThrow(/UPLOAD_EXPIRY_SWEEP_INTERVAL_MS/);
    }
  );
});
