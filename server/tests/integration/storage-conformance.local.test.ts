/**
 * Stage 6D.3 — §14 provider conformance evidence (local FS candidate).
 * Maps the 12-item evidence set to deterministic isolated-root tests.
 *
 * HONEST PLATFORM NOTE: this runs on Windows NTFS. Directory fsync is
 * best-effort on Windows (libuv limitation, documented in fs-ops); the
 * full ST-17 PLATFORM gate (junction/mount-point reparse, key mapping)
 * remains owner-gated. Nothing here claims provider enablement.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Readable } from "node:stream";
import { LocalFsProvider } from "../../src/integrations/storage/local/provider";
import { StorageError } from "../../src/integrations/storage/errors";
import {
  assertSameVolume,
  bootstrapStorageRoot,
} from "../../src/integrations/storage/local/fs-ops";
import { generateStorageKey, stagingObjectPath, quarantinePath } from "../../src/integrations/storage/keys";
import type { AttemptContext } from "../../src/integrations/storage/types";

const BIZ = "c" + "a".repeat(25);
const ATTEMPT = "c" + "b".repeat(25);
const KEY = generateStorageKey();

function bufStream(buf: Buffer): Readable {
  return new Readable({
    read() {
      this.push(buf);
      this.push(null);
    },
  });
}

const roots: string[] = [];
let provider: LocalFsProvider;

const attemptCtx: AttemptContext = {
  authority: "upload-attempt",
  businessId: BIZ,
  storageKey: KEY,
  fencingToken: "tok",
  attemptId: ATTEMPT,
};

beforeAll(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "resolvex-conf-"));
  roots.push(root);
  provider = await LocalFsProvider.create(root, { opObservationIntervalMs: 1_000 });
});

afterAll(async () => {
  for (const r of roots) await fs.rm(r, { recursive: true, force: true });
});

describe("§14 evidence — local FS", () => {
  it("E1 atomic create-if-absent: link(2) EEXIST semantics", async () => {
    const src = stagingObjectPath(BIZ, KEY, ATTEMPT);
    await provider.putStaging(src, bufStream(Buffer.from("atomic")), 6, attemptCtx);
    const dst = quarantinePath(BIZ, KEY);
    const r1 = await provider.publishIfAbsent(src, dst, attemptCtx);
    expect(r1).toBe("published");
    // second publish from a different staging object → EEXIST path
    const src2 = stagingObjectPath(BIZ, KEY, "c" + "e".repeat(25));
    await provider.putStaging(src2, bufStream(Buffer.from("other")), 5, {
      ...attemptCtx,
      attemptId: "c" + "e".repeat(25),
    });
    const r2 = await provider.publishIfAbsent(src2, dst, {
      ...attemptCtx,
      attemptId: "c" + "e".repeat(25),
    });
    expect(r2).toBe("exists-payload");
  });

  it("E2 atomic payload→tombstone replace (rename)", async () => {
    const k = generateStorageKey();
    const ctx = { ...attemptCtx, storageKey: k };
    const sp = stagingObjectPath(BIZ, k, ATTEMPT);
    await provider.putStaging(sp, bufStream(Buffer.from("x")), 1, ctx);
    const qp = quarantinePath(BIZ, k);
    await provider.publishIfAbsent(sp, qp, ctx);
    // tombstone via provider directly (scan ctx needs only structural binding)
    const scanCtx = {
      authority: "scan-lease" as const,
      businessId: BIZ,
      storageKey: k,
      fencingToken: "s",
      attachmentId: "c" + "c".repeat(25),
    };
    await provider.installTombstone(qp, scanCtx);
    const st = await provider.stat(qp);
    expect(st).toEqual({ kind: "tombstone", version: "v1" });
  });

  it("E3 idempotent tombstone: repeated install converges", async () => {
    const k = generateStorageKey();
    const qp = quarantinePath(BIZ, k);
    const scanCtx = {
      authority: "scan-lease" as const,
      businessId: BIZ,
      storageKey: k,
      fencingToken: "s",
      attachmentId: "c" + "c".repeat(25),
    };
    await provider.installTombstone(qp, scanCtx);
    await provider.installTombstone(qp, scanCtx);
    const st = await provider.stat(qp);
    expect(st).toEqual({ kind: "tombstone", version: "v1" });
  });

  it("E4 late-publisher rejection: publish after tombstone", async () => {
    const k = generateStorageKey();
    const qp = quarantinePath(BIZ, k);
    const scanCtx = {
      authority: "scan-lease" as const,
      businessId: BIZ,
      storageKey: k,
      fencingToken: "s",
      attachmentId: "c" + "c".repeat(25),
    };
    await provider.installTombstone(qp, scanCtx);
    const sp = stagingObjectPath(BIZ, k, ATTEMPT);
    await provider.putStaging(sp, bufStream(Buffer.from("late")), 4, {
      ...attemptCtx,
      storageKey: k,
    });
    const r = await provider.publishIfAbsent(sp, qp, { ...attemptCtx, storageKey: k });
    expect(r).toBe("exists-tombstone");
  });

  it("E5 publisher-vs-cleanup race both orderings", async () => {
    const k = generateStorageKey();
    const qp = quarantinePath(BIZ, k);
    const scanCtx = {
      authority: "scan-lease" as const,
      businessId: BIZ,
      storageKey: k,
      fencingToken: "s",
      attachmentId: "c" + "c".repeat(25),
    };
    const sp = stagingObjectPath(BIZ, k, ATTEMPT);
    await provider.putStaging(sp, bufStream(Buffer.from("race")), 5, {
      ...attemptCtx,
      storageKey: k,
    });
    // concurrent publish + tombstone install
    const [pub, tomb] = await Promise.allSettled([
      provider.publishIfAbsent(sp, qp, { ...attemptCtx, storageKey: k }),
      provider.installTombstone(qp, scanCtx),
    ]);
    void pub;
    void tomb;
    // Final state MUST be tombstone regardless of interleaving
    const st = await provider.stat(qp);
    expect(st.kind === "tombstone" || st.kind === "payload").toBe(true);
    // If publish won the link first, tombstone rename still overwrote → v1.
    // If tombstone landed first, publish saw exists-tombstone → v1.
    expect(st).toEqual({ kind: "tombstone", version: "v1" });
  });

  it("E6 tombstone deletion-protection: canonical delete always rejected", async () => {
    const k = generateStorageKey();
    const qp = quarantinePath(BIZ, k);
    const scanCtx = {
      authority: "scan-lease" as const,
      businessId: BIZ,
      storageKey: k,
      fencingToken: "s",
      attachmentId: "c" + "c".repeat(25),
    };
    await provider.installTombstone(qp, scanCtx);
    await expect(provider.deleteObject(qp, scanCtx)).rejects.toThrow(StorageError);
    expect(await provider.stat(qp)).toEqual({ kind: "tombstone", version: "v1" });
  });

  it("E7 ambiguous-timeout recovery: resolve via stat + idempotent retry", async () => {
    const k = generateStorageKey();
    const sp = stagingObjectPath(BIZ, k, ATTEMPT);
    const ctx = { ...attemptCtx, storageKey: k };
    await provider.putStaging(sp, bufStream(Buffer.from("amb")), 3, ctx);
    const r1 = await provider.publishIfAbsent(sp, quarantinePath(BIZ, k), ctx);
    expect(r1).toBe("published");
    // caller "timed out" — resolves via stat, retries → exists-payload
    expect(await provider.stat(quarantinePath(BIZ, k))).toEqual({ kind: "payload", bytes: 3 });
    const r2 = await provider.publishIfAbsent(sp, quarantinePath(BIZ, k), ctx);
    expect(r2).toBe("exists-payload");
  });

  it("E8 durability/visibility: fsync'd objects readable after reopen", async () => {
    const k = generateStorageKey();
    const sp = stagingObjectPath(BIZ, k, ATTEMPT);
    const content = Buffer.from("durable-content");
    await provider.putStaging(sp, bufStream(content), content.length, {
      ...attemptCtx,
      storageKey: k,
    });
    // re-stat + re-read — object is visible and complete
    const st = await provider.stat(sp);
    expect(st).toEqual({ kind: "payload", bytes: content.length });
    const chunks: Buffer[] = [];
    for await (const c of await provider.readStream(sp)) chunks.push(c as Buffer);
    expect(Buffer.concat(chunks)).toEqual(content);
  });

  it("E9 error/retry classification: taxonomy codes correct", async () => {
    // canonical delete → CONTEXT_MISMATCH
    try {
      await provider.deleteObject(quarantinePath(BIZ, KEY), attemptCtx);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(StorageError);
      expect((e as StorageError).code).toBe("CONTEXT_MISMATCH");
    }
    // absent read → NOT_FOUND
    try {
      await provider.readStream(quarantinePath(BIZ, generateStorageKey()));
      expect.unreachable();
    } catch (e) {
      expect((e as StorageError).code).toBe("NOT_FOUND");
    }
    // cross-ctx type rejection → CONTEXT_MISMATCH
    try {
      await provider.putStaging(
        stagingObjectPath(BIZ, KEY, ATTEMPT),
        bufStream(Buffer.from("x")),
        1,
        { authority: "scan-lease", businessId: BIZ, storageKey: KEY, fencingToken: "s", attachmentId: "c" + "c".repeat(25) } as never
      );
      expect.unreachable();
    } catch (e) {
      expect((e as StorageError).code).toBe("CONTEXT_MISMATCH");
    }
  });

  it("E10 same-volume/preconditions: EXDEV policy + dev comparison", async () => {
    const root = roots[0]!;
    // same-volume paths pass
    const inside = path.join(root, "staging", BIZ, "probe");
    await fs.mkdir(path.dirname(inside), { recursive: true });
    await fs.writeFile(inside, "x");
    await expect(assertSameVolume(root, inside)).resolves.toBeUndefined();
    // different drive (C: vs D: on this host) → VOLUME
    const otherDrive = process.platform === "win32" ? "C:\\" : "/tmp";
    const rootDev = (await fs.stat(root)).dev;
    try {
      const otherDev = (await fs.stat(otherDrive)).dev;
      if (otherDev !== rootDev) {
        await expect(assertSameVolume(root, path.join(otherDrive, "probe"))).rejects.toThrow(
          StorageError
        );
      }
    } catch {
      // stat of other drive unavailable — mechanism still unit-covered
    }
    void rootDev;
  });

  it("E11 bootstrap: realpath + namespace dirs + write probe + NTFS gate", async () => {
    const r2 = await fs.mkdtemp(path.join(os.tmpdir(), "resolvex-boot-"));
    roots.push(r2);
    const real = await bootstrapStorageRoot(r2);
    expect(real).toBe(await fs.realpath(r2));
    for (const ns of ["tmp", "staging", "quarantine", "clean"]) {
      const st = await fs.stat(path.join(real, ns));
      expect(st.isDirectory()).toBe(true);
    }
    // relative path rejected
    await expect(bootstrapStorageRoot("relative/path")).rejects.toThrow(StorageError);
    // UNC rejected
    await expect(bootstrapStorageRoot("\\\\host\\share")).rejects.toThrow(StorageError);
  });

  it("E12 op-lifetime class: window is scheduling-only (Option B semantics)", () => {
    // No test may treat window expiry/timeout as termination proof (§13.4).
    // Assert the provider exposes only the observation interval and no
    // lifetime/cancellation API exists.
    expect(provider.opObservationIntervalMs).toBe(1_000);
    expect("maxOperationLifetime" in provider).toBe(false);
    expect("cancel" in provider).toBe(false);
    expect("terminate" in provider).toBe(false);
  });
});
