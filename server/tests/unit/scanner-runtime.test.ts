import { describe, it, expect, afterEach } from "vitest";
import { resolveScannerEnv, createScannerFromEnv } from "../../src/integrations/scanner/runtime";
import { ClamavScanner, DisabledScanner } from "../../src/integrations/scanner/scanner";
import { ScannerUnavailableError } from "../../src/integrations/scanner/types";
import { fixture, TEST_IDENTITIES } from "../helpers/scanner-tls-stub";

const FULL_VARS = {
  CLAMAV_ENABLED: "true",
  CLAMAV_HOST: "clamav.internal",
  CLAMAV_PORT: "3310",
  CLAMAV_TLS_CA_FILE: "/etc/clamav/ca.pem",
  CLAMAV_TLS_CERT_FILE: "/etc/clamav/client.pem",
  CLAMAV_TLS_KEY_FILE: "/etc/clamav/client.key",
  CLAMAV_TLS_SERVER_NAME: "clamav.internal",
  CLAMAV_SCANNER_ID: TEST_IDENTITIES.scannerId,
  CLAMAV_SCAN_TIMEOUT_MS: "120000",
  CLAMAV_CONNECT_TIMEOUT_MS: "5000",
  CLAMAV_HEALTH_URL: "https://clamav.internal:8443/health",
  CLAMAV_HEALTH_TOKEN: "secret-token",
  CLAMAV_SIGNATURE_META_FILE: "/var/lib/clamav/meta.json",
} as const;

describe("6D.5-C scanner env resolution (§10, fail-closed)", () => {
  it("disabled outside production ⇒ {enabled:false}", () => {
    expect(resolveScannerEnv({}, false)).toEqual({ enabled: false });
    expect(resolveScannerEnv({ CLAMAV_ENABLED: "false" }, false)).toEqual({ enabled: false });
  });

  it("production refuses disabled/missing CLAMAV_ENABLED", () => {
    expect(() => resolveScannerEnv({}, true)).toThrow(/CLAMAV_ENABLED/);
    expect(() => resolveScannerEnv({ CLAMAV_ENABLED: "false" }, true)).toThrow(/CLAMAV_ENABLED/);
  });

  it("malformed CLAMAV_ENABLED rejected", () => {
    expect(() => resolveScannerEnv({ CLAMAV_ENABLED: "yes" }, false)).toThrow(/CLAMAV_ENABLED/);
  });

  it("enabled with complete valid config ⇒ resolved paths config", () => {
    const r = resolveScannerEnv(FULL_VARS, false);
    expect(r.enabled).toBe(true);
    if (r.enabled) {
      expect(r.config.host).toBe("clamav.internal");
      expect(r.config.port).toBe(3310);
      expect(r.config.scanTimeoutMs).toBe(120_000);
      expect(r.config.connectTimeoutMs).toBe(5_000);
    }
  });

  it("defaults: timeouts fall back to 120000/5000 when unset", () => {
    const vars = { ...FULL_VARS } as Record<string, string>;
    delete vars.CLAMAV_SCAN_TIMEOUT_MS;
    delete vars.CLAMAV_CONNECT_TIMEOUT_MS;
    const r = resolveScannerEnv(vars, false);
    expect(r.enabled && r.config.scanTimeoutMs).toBe(120_000);
    expect(r.enabled && r.config.connectTimeoutMs).toBe(5_000);
  });

  it("each required variable is enforced when enabled", () => {
    for (const key of Object.keys(FULL_VARS) as Array<keyof typeof FULL_VARS>) {
      // CLAMAV_ENABLED gates the whole block; the two timeouts are optional
      // with contract defaults (empty ⇒ fallback, not an error).
      if (key === "CLAMAV_ENABLED" || key === "CLAMAV_SCAN_TIMEOUT_MS" || key === "CLAMAV_CONNECT_TIMEOUT_MS") continue;
      const vars = { ...FULL_VARS, [key]: "" } as Record<string, string>;
      expect(() => resolveScannerEnv(vars, false), key).toThrow();
    }
  });

  it("invalid port and non-HTTPS health URL rejected", () => {
    expect(() =>
      resolveScannerEnv({ ...FULL_VARS, CLAMAV_PORT: "99999" }, false)
    ).toThrow(/CLAMAV_PORT/);
    expect(() =>
      resolveScannerEnv({ ...FULL_VARS, CLAMAV_PORT: "abc" }, false)
    ).toThrow(/CLAMAV_PORT/);
    expect(() =>
      resolveScannerEnv({ ...FULL_VARS, CLAMAV_HEALTH_URL: "http://x/health" }, false)
    ).toThrow(/https/);
  });

  it("malformed timeout values rejected", () => {
    expect(() =>
      resolveScannerEnv({ ...FULL_VARS, CLAMAV_SCAN_TIMEOUT_MS: "abc" }, false)
    ).toThrow(/CLAMAV_SCAN_TIMEOUT_MS/);
    expect(() =>
      resolveScannerEnv({ ...FULL_VARS, CLAMAV_CONNECT_TIMEOUT_MS: "0" }, false)
    ).toThrow(/CLAMAV_CONNECT_TIMEOUT_MS/);
  });
});

describe("6D.5-C scanner facade + disabled mode (§5.4, §9.3, §10.4)", () => {
  const savedEnv = { ...process.env };
  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it("DisabledScanner reports unhealthy and refuses sessions", async () => {
    const d = new DisabledScanner();
    const h = await d.health();
    expect(h).toEqual({
      healthy: false,
      checkedAt: expect.any(Date),
      failureReason: "SCANNER_DISABLED",
    });
    await expect(d.openSession()).rejects.toBeInstanceOf(ScannerUnavailableError);
    await expect(d.scan({ source: null as never, sizeBytes: 0 })).rejects.toBeInstanceOf(
      ScannerUnavailableError
    );
    await d.close(); // idempotent
  });

  it("ClamavScanner.health() requires BOTH endpoint and metadata valid", async () => {
    const cfg = {
      host: "h", port: 1, ca: "", cert: "", key: "", servername: "s",
      connectTimeoutMs: 1, scanTimeoutMs: 1,
      scannerId: TEST_IDENTITIES.scannerId,
      healthUrl: "https://h/health", healthToken: "t",
      signatureMetaFile: "/nonexistent",
    };
    // Endpoint ok + meta missing ⇒ unhealthy SIGNATURE_METADATA_UNAVAILABLE.
    const s1 = new ClamavScanner(cfg, {
      checkHealth: async () => ({
        ok: true,
        observation: { healthTimestamp: new Date(), scannerIdentity: cfg.scannerId },
      }),
      loadMeta: async () => ({ ok: false, failure: "SIGNATURE_METADATA_UNAVAILABLE" }),
    });
    const h1 = await s1.health();
    expect(h1).toEqual({
      healthy: false,
      checkedAt: expect.any(Date),
      failureReason: "SIGNATURE_METADATA_UNAVAILABLE",
    });

    // Both valid ⇒ healthy with combined fields.
    const s2 = new ClamavScanner(cfg, {
      checkHealth: async () => ({
        ok: true,
        observation: { healthTimestamp: new Date("2026-12-31T12:00:00Z"), scannerIdentity: cfg.scannerId },
      }),
      loadMeta: async () => ({
        ok: true,
        meta: { signatureVersion: "v1", signatureUpdatedAt: new Date("2026-12-31T11:00:00Z") },
      }),
    });
    const h2 = await s2.health();
    expect(h2.healthy).toBe(true);
    if (h2.healthy) {
      expect(h2.signatureVersion).toBe("v1");
      expect(h2.healthTimestamp).toEqual(new Date("2026-12-31T12:00:00Z"));
    }

    // Endpoint failure short-circuits (meta not consulted).
    let metaCalled = false;
    const s3 = new ClamavScanner(cfg, {
      checkHealth: async () => ({ ok: false, failure: "HEALTH_TIMESTAMP_STALE" }),
      loadMeta: async () => {
        metaCalled = true;
        return { ok: true, meta: { signatureVersion: "v", signatureUpdatedAt: new Date() } };
      },
    });
    const h3 = await s3.health();
    expect(h3).toEqual({
      healthy: false,
      checkedAt: expect.any(Date),
      failureReason: "HEALTH_TIMESTAMP_STALE",
    });
    expect(metaCalled).toBe(false);
  });

  it("createScannerFromEnv: disabled in test env ⇒ DisabledScanner", async () => {
    delete process.env.CLAMAV_ENABLED;
    const s = await createScannerFromEnv();
    expect(s).toBeInstanceOf(DisabledScanner);
  });

  it("createScannerFromEnv: enabled with fixture TLS material ⇒ ClamavScanner", async () => {
    const dir = "tests/fixtures/scanner-tls";
    process.env.CLAMAV_ENABLED = "true";
    process.env.CLAMAV_HOST = "127.0.0.1";
    process.env.CLAMAV_PORT = "3310";
    process.env.CLAMAV_TLS_CA_FILE = `${dir}/ca.crt`;
    process.env.CLAMAV_TLS_CERT_FILE = `${dir}/client.crt`;
    process.env.CLAMAV_TLS_KEY_FILE = `${dir}/client.key`;
    process.env.CLAMAV_TLS_SERVER_NAME = "clamav.test";
    process.env.CLAMAV_SCANNER_ID = TEST_IDENTITIES.scannerId;
    process.env.CLAMAV_HEALTH_URL = "https://127.0.0.1:1/health";
    process.env.CLAMAV_HEALTH_TOKEN = "t";
    process.env.CLAMAV_SIGNATURE_META_FILE = `${dir}/ca.crt`; // any readable file
    const s = await createScannerFromEnv();
    expect(s).toBeInstanceOf(ClamavScanner);
    await s.close();
    void fixture; // fixture paths used above are relative to server cwd
  });
});
