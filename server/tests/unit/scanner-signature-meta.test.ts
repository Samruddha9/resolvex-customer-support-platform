import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSignatureMetadata } from "../../src/integrations/scanner/signature-meta";
import { TEST_IDENTITIES } from "../helpers/scanner-tls-stub";

const ID = TEST_IDENTITIES.scannerId;

async function withMetaFile(
  content: string | null,
  fn: (path: string) => Promise<void>
) {
  const dir = await mkdtemp(join(tmpdir(), "scanner-meta-"));
  try {
    const path = join(dir, "signature-meta.json");
    if (content !== null) await writeFile(path, content, "utf8");
    await fn(path);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const validMeta = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    schemaVersion: 1,
    scannerIdentity: ID,
    signatureVersion: "daily-20261231",
    signatureUpdatedAt: new Date().toISOString(),
    ...overrides,
  });

describe("6D.5-C signature metadata (§9, C5, OI-10)", () => {
  it("C-T18: valid versioned metadata ⇒ ok", async () => {
    await withMetaFile(validMeta(), async (path) => {
      const r = await loadSignatureMetadata(path, ID);
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.meta.signatureVersion).toBe("daily-20261231");
        expect(r.meta.signatureUpdatedAt).toBeInstanceOf(Date);
      }
    });
  });

  it("C-T19: missing/unreadable file ⇒ SIGNATURE_METADATA_UNAVAILABLE", async () => {
    await withMetaFile(null, async (path) => {
      const r = await loadSignatureMetadata(path, ID);
      expect(r).toEqual({ ok: false, failure: "SIGNATURE_METADATA_UNAVAILABLE" });
    });
  });

  it("C-T18: malformed JSON, wrong schemaVersion, extra keys ⇒ INVALID", async () => {
    for (const content of [
      "{not json",
      "[]",
      validMeta({ schemaVersion: 2 }),
      validMeta({ extra: "field" }),
      JSON.stringify({ schemaVersion: 1, scannerIdentity: ID, signatureVersion: "v" }), // missing timestamp
    ]) {
      await withMetaFile(content, async (path) => {
        const r = await loadSignatureMetadata(path, ID);
        expect(r).toEqual({ ok: false, failure: "SIGNATURE_METADATA_INVALID" });
      });
    }
  });

  it("C-T17/C-T18: identity mismatch ⇒ SIGNATURE_IDENTITY_MISMATCH", async () => {
    await withMetaFile(validMeta({ scannerIdentity: "other" }), async (path) => {
      const r = await loadSignatureMetadata(path, ID);
      expect(r).toEqual({ ok: false, failure: "SIGNATURE_IDENTITY_MISMATCH" });
    });
  });

  it("empty/oversized signatureVersion ⇒ INVALID", async () => {
    for (const v of ["", "   ", "x".repeat(600)]) {
      await withMetaFile(validMeta({ signatureVersion: v }), async (path) => {
        const r = await loadSignatureMetadata(path, ID);
        expect(r).toEqual({ ok: false, failure: "SIGNATURE_METADATA_INVALID" });
      });
    }
  });

  it("C-T18: non-UTC/future/malformed timestamps ⇒ INVALID", async () => {
    const now = Date.now();
    for (const ts of [
      "2026-12-31T12:00:00+00:00",
      "2026-12-31T12:00:00",
      "garbage",
      new Date(now + 60_000).toISOString(), // future
    ]) {
      await withMetaFile(validMeta({ signatureUpdatedAt: ts }), async (path) => {
        const r = await loadSignatureMetadata(path, ID, () => now);
        expect(r).toEqual({ ok: false, failure: "SIGNATURE_METADATA_INVALID" });
      });
    }
  });

  it("C-T18: signature age >24 h ⇒ SIGNATURE_METADATA_STALE; 23 h accepted", async () => {
    const now = Date.now();
    await withMetaFile(
      validMeta({ signatureUpdatedAt: new Date(now - 25 * 60 * 60 * 1000).toISOString() }),
      async (path) => {
        const r = await loadSignatureMetadata(path, ID, () => now);
        expect(r).toEqual({ ok: false, failure: "SIGNATURE_METADATA_STALE" });
      }
    );
    await withMetaFile(
      validMeta({ signatureUpdatedAt: new Date(now - 23 * 60 * 60 * 1000).toISOString() }),
      async (path) => {
        const r = await loadSignatureMetadata(path, ID, () => now);
        expect(r.ok).toBe(true);
      }
    );
  });
});
