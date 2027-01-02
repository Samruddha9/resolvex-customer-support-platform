import { describe, it, expect, afterEach } from "vitest";
import { randomBytes } from "node:crypto";
import {
  resolveEmailWorkerDeps,
  resolveEmailWorkerConfig,
} from "../../src/workers/email-runtime";

/**
 * Phase 7A S3b — worker startup gate tests (S3a audit O2).
 * resolveEmailWorkerDeps must FAIL CLOSED: disabled provider, missing
 * or malformed keyrings are all fatal before any polling begins.
 * process.env is mutated per-test and restored.
 */

const SECRET_KEY = randomBytes(32).toString("base64");
const HASH_KEY = randomBytes(32).toString("base64");

const ENV_KEYS = [
  "EMAIL_PROVIDER",
  "RESEND_API_KEY",
  "EMAIL_FROM",
  "EMAIL_SEND_TIMEOUT_MS",
  "EMAIL_SECRET_KEYS",
  "EMAIL_SECRET_KEY_CURRENT",
  "EMAIL_HASH_KEYS",
  "EMAIL_HASH_KEY_CURRENT",
  "EMAIL_WORKER_ID",
] as const;

const saved = new Map<string, string | undefined>();

function setEnv(vars: Record<string, string | undefined>): void {
  for (const k of ENV_KEYS) {
    if (!saved.has(k)) saved.set(k, process.env[k]);
  }
  for (const k of ENV_KEYS) {
    const v = vars[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

afterEach(() => {
  for (const [k, v] of saved) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  saved.clear();
});

const FAKE_ENABLED = {
  EMAIL_PROVIDER: "fake",
  EMAIL_FROM: "ResolveX Test <test@example.com>",
  EMAIL_SECRET_KEYS: `v1=${SECRET_KEY}`,
  EMAIL_SECRET_KEY_CURRENT: "v1",
  EMAIL_HASH_KEYS: `h1=${HASH_KEY}`,
  EMAIL_HASH_KEY_CURRENT: "h1",
};

describe("S3b email worker startup gate", () => {
  it("refuses to start when the provider is disabled (O2)", () => {
    setEnv({ EMAIL_PROVIDER: "" });
    expect(() => resolveEmailWorkerDeps()).toThrow(/disabled/);
  });

  it("refuses when provider unset entirely", () => {
    setEnv({});
    expect(() => resolveEmailWorkerDeps()).toThrow(/disabled/);
  });

  it("requires the secret keyring even with a provider enabled", () => {
    setEnv({ ...FAKE_ENABLED, EMAIL_SECRET_KEYS: "" });
    expect(() => resolveEmailWorkerDeps()).toThrow(/EMAIL_SECRET_KEYS/);
  });

  it("requires the hash keyring even with a provider enabled", () => {
    setEnv({ ...FAKE_ENABLED, EMAIL_HASH_KEYS: "" });
    expect(() => resolveEmailWorkerDeps()).toThrow(/EMAIL_HASH_KEYS/);
  });

  it("rejects a malformed hash keyring", () => {
    setEnv({ ...FAKE_ENABLED, EMAIL_HASH_KEYS: "garbage" });
    expect(() => resolveEmailWorkerDeps()).toThrow();
  });

  it("resolves provider + processing deps with fake provider (non-prod)", () => {
    setEnv(FAKE_ENABLED);
    const deps = resolveEmailWorkerDeps();
    expect(deps.provider.name).toBe("fake");
    expect(deps.processingDeps.secretKeyring).not.toBeNull();
    expect(deps.processingDeps.hashKeyring).not.toBeNull();
  });

  it("worker config uses env tuning with hostname fallback", () => {
    setEnv(FAKE_ENABLED);
    const c = resolveEmailWorkerConfig();
    expect(c.pollIntervalMs).toBeGreaterThan(0);
    expect(c.claimBatch).toBeGreaterThan(0);
    expect(c.maxConcurrent).toBeGreaterThan(0);
    expect(c.drainTimeoutMs).toBeGreaterThan(0);
    expect(c.workerId).toMatch(/^email-.+-\d+$/);
  });
});
