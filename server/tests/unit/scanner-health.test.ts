import { describe, it, expect, afterEach } from "vitest";
import { checkScannerHealth } from "../../src/integrations/scanner/health-client";
import { fixture, startStubHealth, TEST_IDENTITIES, validHealthBody } from "../helpers/scanner-tls-stub";
import type { StubHealth } from "../helpers/scanner-tls-stub";

let stub: StubHealth | null = null;

afterEach(async () => {
  if (stub) {
    await stub.close();
    stub = null;
  }
});

const CA = fixture("ca.crt").toString("utf8");
const check = (overrides: Partial<Parameters<typeof checkScannerHealth>[0]> = {}) =>
  checkScannerHealth({
    url: overrides.url ?? stub?.url ?? "https://127.0.0.1:1/health",
    token: TEST_IDENTITIES.healthToken,
    expectedIdentity: TEST_IDENTITIES.scannerId,
    ca: CA,
    ...overrides,
  });

describe("6D.5-C health endpoint client (§8, C3, OI-13)", () => {
  it("C-T13/C-T15/C-T16/C-T17: valid response ⇒ healthy observation", async () => {
    stub = await startStubHealth(({ authorization }) => {
      expect(authorization).toBe(`Bearer ${TEST_IDENTITIES.healthToken}`);
      return { body: validHealthBody() };
    });
    const r = await check();
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.observation.scannerIdentity).toBe(TEST_IDENTITIES.scannerId);
      expect(r.observation.healthTimestamp).toBeInstanceOf(Date);
    }
    expect(stub.requests.length).toBe(1);
  });

  it("C-T13: wrong/missing Bearer token ⇒ unhealthy (401)", async () => {
    stub = await startStubHealth(() => ({ status: 401, body: { error: "unauthorized" } }));
    const r = await check();
    expect(r).toEqual({ ok: false, failure: "HEALTH_ENDPOINT_UNAVAILABLE" });
  });

  it("C-T14: plaintext http:// URL is rejected without any request", async () => {
    stub = await startStubHealth(() => ({ body: validHealthBody() }));
    const r = await check({ url: stub.url.replace("https://", "http://") });
    expect(r.ok).toBe(false);
    expect(stub.requests.length).toBe(0);
  });

  it("C-T14: self-signed/unknown-CA certificate ⇒ unhealthy", async () => {
    stub = await startStubHealth(() => ({ body: validHealthBody() }));
    const r = await check({ ca: fixture("ca-other.crt").toString("utf8") });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.failure).toBe("HEALTH_ENDPOINT_UNAVAILABLE");
  });

  it("C-T14: redirect (302) is not followed and is unhealthy", async () => {
    stub = await startStubHealth(() => ({ status: 302 }));
    const r = await check();
    expect(r).toEqual({ ok: false, failure: "HEALTH_ENDPOINT_UNAVAILABLE" });
  });

  it("C-T15: malformed JSON, wrong schemaVersion, bad status, missing/extra fields", async () => {
    const cases: Array<() => { status?: number; body?: unknown; raw?: string }> = [
      () => ({ raw: "not json{{{" }),
      () => ({ body: validHealthBody({ schemaVersion: 2 }) }),
      () => ({ body: validHealthBody({ status: "degraded" }) }),
      () => {
        const b = validHealthBody() as Record<string, unknown>;
        delete b.timestamp;
        return { body: b };
      },
      () => ({ body: validHealthBody({ unexpected: "field" }) }),
      () => ({ status: 500, body: { error: "boom" } }),
    ];
    for (const make of cases) {
      stub = await startStubHealth(make);
      const r = await check();
      expect(r.ok).toBe(false);
      await stub.close();
      stub = null;
    }
  });

  it("C-T16: strict UTC timestamp — offsets, local time, invalid dates rejected", async () => {
    const bad = [
      "2026-12-31T12:00:00+00:00",
      "2026-12-31T12:00:00",
      "2026-12-31 12:00:00Z",
      "2026-02-30T12:00:00Z",
      "garbage",
    ];
    for (const ts of bad) {
      stub = await startStubHealth(() => ({ body: validHealthBody({ timestamp: ts }) }));
      const r = await check();
      expect(r).toEqual({ ok: false, failure: "HEALTH_TIMESTAMP_INVALID" });
      await stub.close();
      stub = null;
    }
  });

  it("C-T16: future and stale (>90 s) timestamps rejected; 89 s accepted", async () => {
    const now = Date.now();
    stub = await startStubHealth(() => ({
      body: validHealthBody({ timestamp: new Date(now + 5_000).toISOString() }),
    }));
    expect(await check({ now: () => now })).toEqual({
      ok: false, failure: "HEALTH_TIMESTAMP_INVALID",
    });
    await stub.close();

    stub = await startStubHealth(() => ({
      body: validHealthBody({ timestamp: new Date(now - 91_000).toISOString() }),
    }));
    expect(await check({ now: () => now })).toEqual({
      ok: false, failure: "HEALTH_TIMESTAMP_STALE",
    });
    await stub.close();

    stub = await startStubHealth(() => ({
      body: validHealthBody({ timestamp: new Date(now - 89_000).toISOString() }),
    }));
    expect((await check({ now: () => now })).ok).toBe(true);
  });

  it("C-T17: scanner identity mismatch rejected", async () => {
    stub = await startStubHealth(() => ({
      body: validHealthBody({ scannerIdentity: "other-scanner" }),
    }));
    const r = await check();
    expect(r).toEqual({ ok: false, failure: "SCANNER_IDENTITY_MISMATCH" });
  });

  it("C-T19: oversized body (>16 KiB) rejected", async () => {
    stub = await startStubHealth(() => ({ raw: " ".repeat(20 * 1024) }));
    const r = await check();
    expect(r).toEqual({ ok: false, failure: "HEALTH_RESPONSE_INVALID" });
  });

  it("C-T19: endpoint timeout ⇒ unavailable", async () => {
    stub = await startStubHealth(() => ({ body: validHealthBody(), delayMs: 2_000 }));
    const r = await check({ timeoutMs: 200 });
    expect(r).toEqual({ ok: false, failure: "HEALTH_ENDPOINT_UNAVAILABLE" });
  });

  it("C-T19: unreachable endpoint ⇒ unavailable", async () => {
    const r = await check({ url: "https://127.0.0.1:1/health", timeoutMs: 1_000 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.failure).toBe("HEALTH_ENDPOINT_UNAVAILABLE");
  });
});
