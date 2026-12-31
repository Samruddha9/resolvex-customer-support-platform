/**
 * Stage 6D.5-C — C-T27: environment-gated REAL ClamAV integration test
 * (contract v0.2 §13.1, OI-11).
 *
 * SKIPPED unless RESOLVEX_CLAMAV_IT=1 and the full CLAMAV_* surface is
 * configured. This is the only suite permitted to claim real-daemon
 * evidence; all other scanner tests use the TLS stub and are NOT
 * ClamAV evidence.
 *
 * Required env (in addition to the standard CLAMAV_* vars):
 *   RESOLVEX_CLAMAV_IT=1
 *   CLAMAV_HOST / CLAMAV_PORT / CLAMAV_TLS_{CA,CERT,KEY}_FILE /
 *   CLAMAV_TLS_SERVER_NAME / CLAMAV_SCANNER_ID / CLAMAV_HEALTH_URL /
 *   CLAMAV_HEALTH_TOKEN / CLAMAV_SIGNATURE_META_FILE
 * Optional:
 *   CLAMAV_EICAR_FILE — path to the EICAR test file; defaults to the
 *   canonical 68-byte string streamed inline.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { createScannerFromEnv } from "../../src/integrations/scanner/runtime";
import type { AttachmentScanner } from "../../src/integrations/scanner/types";

const ENABLED = process.env.RESOLVEX_CLAMAV_IT === "1";

// Canonical EICAR anti-malware test file (standard, harmless signature).
const EICAR =
  "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";

describe.skipIf(!ENABLED)("6D.5-C real ClamAV integration (C-T27, OI-11)", () => {
  let scanner: AttachmentScanner;

  beforeAll(async () => {
    scanner = await createScannerFromEnv();
  });

  afterAll(async () => {
    await scanner?.close();
  });

  it("health() reports a valid authenticated observation", async () => {
    const h = await scanner.health();
    expect(h.healthy).toBe(true);
    if (h.healthy) {
      expect(h.scannerIdentity).toBe(process.env.CLAMAV_SCANNER_ID);
      expect(h.signatureVersion.length).toBeGreaterThan(0);
    }
  });

  it("EICAR test file ⇒ infected over real mTLS INSTREAM", async () => {
    const eicarPath = process.env.CLAMAV_EICAR_FILE;
    const payload = eicarPath
      ? await readFile(eicarPath)
      : Buffer.from(EICAR, "ascii");
    const out = await scanner.scan({
      source: Readable.from([payload]),
      sizeBytes: payload.length,
    });
    expect(out).toEqual({ kind: "infected" });
  });

  it("benign payload ⇒ clean over real mTLS INSTREAM", async () => {
    const payload = Buffer.from("ResolveX scanner integration probe — benign.\n");
    const out = await scanner.scan({
      source: Readable.from([payload]),
      sizeBytes: payload.length,
    });
    expect(out).toEqual({ kind: "clean" });
  });
});
