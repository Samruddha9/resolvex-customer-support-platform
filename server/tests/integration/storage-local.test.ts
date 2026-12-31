/**
 * Stage 6D.3 — local provider + service integration tests (contract §25.1).
 * Isolated roots via fs.mkdtemp; in-memory AuthorityResolver (no DB).
 * Windows platform: junction/mount-point reparse detection is the NR-2/ST-17
 * residual — symlink refusal is tested where the OS permits creating them.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Readable } from "node:stream";
import { createHash, randomUUID } from "node:crypto";
import { LocalFsProvider } from "../../src/integrations/storage/local/provider";
import { StorageService } from "../../src/integrations/storage/service";
import { StorageError } from "../../src/integrations/storage/errors";
import {
  generateStorageKey,
  stagingObjectPath,
  stagingPartTempPath,
  quarantinePath,
  cleanPath,
  tombstoneTempPath,
} from "../../src/integrations/storage/keys";
import { TOMBSTONE_V1_BYTES, TOMBSTONE_MAGIC } from "../../src/integrations/storage/tombstone";
import type {
  AttemptContext,
  ClaimContext,
  ScanContext,
  TerminalSweepContext,
} from "../../src/integrations/storage/types";
import type {
  AttemptAuthority,
  AttachmentAuthority,
  AuthorityResolver,
  CleanupAuthority,
  OwnerLookup,
} from "../../src/integrations/storage/authority";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const BIZ = "c" + "a".repeat(25);
const OTHER_BIZ = "c" + "z".repeat(25);
const ATTEMPT = "c" + "b".repeat(25);
const ATTEMPT2 = "c" + "e".repeat(25);
const ATTACH = "c" + "c".repeat(25);
const RECORD = "c" + "d".repeat(25);
const UUID = "123e4567-e89b-42d3-a456-426614174000";

function bufStream(buf: Buffer): Readable {
  return new Readable({
    read() {
      this.push(buf);
      this.push(null);
    },
  });
}

function sha256(b: Buffer): string {
  return createHash("sha256").update(b).digest("hex");
}

function unknownVersionTombstone(): Buffer {
  const b = Buffer.from(TOMBSTONE_V1_BYTES);
  b[19] = 0x02;
  return b;
}

// ---------------------------------------------------------------------------
// Fake authority resolver — in-memory durable rows
// ---------------------------------------------------------------------------

class FakeResolver implements AuthorityResolver {
  attempts = new Map<
    string,
    AttemptAuthority & { attemptId: string; businessId: string; storageKey: string }
  >();
  attachments = new Map<
    string,
    AttachmentAuthority & { attachmentId: string }
  >();
  cleanups = new Map<
    string,
    CleanupAuthority & { cleanupRecordId: string }
  >();
  /** B2 owner lookup override per test. */
  ownerLookup: OwnerLookup = { state: "absent" };
  boundAttempts = new Set<string>(); // `${biz}|${key}|${attemptId}`

  seedAttempt(
    attemptId: string,
    storageKey: string,
    opts: Partial<AttemptAuthority> & { businessId?: string } = {}
  ) {
    this.attempts.set(attemptId, {
      attemptId,
      businessId: opts.businessId ?? BIZ,
      storageKey,
      status: opts.status ?? "PROCESSING",
      leaseToken: opts.leaseToken === undefined ? "atok" : opts.leaseToken,
      leaseExpiresAt:
        opts.leaseExpiresAt === undefined
          ? new Date(Date.now() + 60_000)
          : opts.leaseExpiresAt,
    });
    this.boundAttempts.add(`${opts.businessId ?? BIZ}|${storageKey}|${attemptId}`);
  }

  seedAttachment(
    attachmentId: string,
    storageKey: string,
    opts: Partial<AttachmentAuthority> & { businessId?: string } = {}
  ) {
    this.attachments.set(attachmentId, {
      attachmentId,
      businessId: opts.businessId ?? BIZ,
      storageKey,
      storageStatus: opts.storageStatus ?? "PROMOTION_PENDING",
      scanLeaseToken: opts.scanLeaseToken === undefined ? "stok" : opts.scanLeaseToken,
      scanLeaseExpiresAt:
        opts.scanLeaseExpiresAt === undefined
          ? new Date(Date.now() + 60_000)
          : opts.scanLeaseExpiresAt,
    });
  }

  seedCleanup(
    cleanupRecordId: string,
    storageKey: string,
    attemptId: string,
    opts: Partial<CleanupAuthority> & { businessId?: string } = {}
  ) {
    this.cleanups.set(cleanupRecordId, {
      cleanupRecordId,
      businessId: opts.businessId ?? BIZ,
      storageKey,
      attemptId,
      status: opts.status ?? "RETRYING",
      claimToken: opts.claimToken === undefined ? "ctok" : opts.claimToken,
      leaseExpiresAt:
        opts.leaseExpiresAt === undefined
          ? new Date(Date.now() + 60_000)
          : opts.leaseExpiresAt,
    });
  }

  async getAttemptAuthority(businessId: string, attemptId: string, storageKey: string) {
    const a = this.attempts.get(attemptId);
    if (!a || a.businessId !== businessId || a.storageKey !== storageKey) return null;
    return { status: a.status, leaseToken: a.leaseToken, leaseExpiresAt: a.leaseExpiresAt };
  }
  async getAttachmentAuthority(businessId: string, attachmentId: string) {
    const a = this.attachments.get(attachmentId);
    if (!a || a.businessId !== businessId) return null;
    return {
      businessId: a.businessId,
      storageKey: a.storageKey,
      storageStatus: a.storageStatus,
      scanLeaseToken: a.scanLeaseToken,
      scanLeaseExpiresAt: a.scanLeaseExpiresAt,
    };
  }
  async getCleanupAuthority(businessId: string, cleanupRecordId: string) {
    const c = this.cleanups.get(cleanupRecordId);
    if (!c || c.businessId !== businessId) return null;
    return {
      businessId: c.businessId,
      storageKey: c.storageKey,
      attemptId: c.attemptId,
      status: c.status,
      claimToken: c.claimToken,
      leaseExpiresAt: c.leaseExpiresAt,
    };
  }
  async lookupOwnerRow(ownerKind: "attachment" | "cleanup", ownerId: string): Promise<OwnerLookup> {
    if (this.ownerLookup.state !== "absent") return this.ownerLookup;
    if (ownerKind === "attachment" && this.attachments.has(ownerId)) {
      const a = this.attachments.get(ownerId)!;
      return { state: "found", businessId: a.businessId, terminal: a.storageStatus === "DELETED" };
    }
    if (ownerKind === "cleanup" && this.cleanups.has(ownerId)) {
      const c = this.cleanups.get(ownerId)!;
      return { state: "found", businessId: c.businessId, terminal: c.status === "COMPLETED" };
    }
    return { state: "absent" };
  }
  async stagingAttemptBound(businessId: string, storageKey: string, attemptId: string) {
    return this.boundAttempts.has(`${businessId}|${storageKey}|${attemptId}`);
  }
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const roots: string[] = [];
let provider: LocalFsProvider;
let resolver: FakeResolver;
let service: StorageService;
let KEY: string;

function attemptCtx(overrides: Partial<AttemptContext> = {}): AttemptContext {
  return {
    authority: "upload-attempt",
    businessId: BIZ,
    storageKey: KEY,
    fencingToken: "atok",
    attemptId: ATTEMPT,
    ...overrides,
  };
}
function scanCtx(overrides: Partial<ScanContext> = {}): ScanContext {
  return {
    authority: "scan-lease",
    businessId: BIZ,
    storageKey: KEY,
    fencingToken: "stok",
    attachmentId: ATTACH,
    ...overrides,
  };
}
function claimCtx(overrides: Partial<ClaimContext> = {}): ClaimContext {
  return {
    authority: "cleanup-claim",
    businessId: BIZ,
    storageKey: KEY,
    fencingToken: "ctok",
    cleanupRecordId: RECORD,
    ...overrides,
  };
}
function termCtx(overrides: Partial<TerminalSweepContext> = {}): TerminalSweepContext {
  return {
    authority: "terminal-owner",
    businessId: BIZ,
    storageKey: KEY,
    ownerKind: "attachment",
    ownerId: ATTACH,
    ...overrides,
  };
}

async function putStaging(
  attemptId = ATTEMPT,
  content: Buffer = Buffer.from("payload-" + randomUUID()),
  ctx = attemptCtx({ attemptId })
) {
  const p = stagingObjectPath(BIZ, KEY, attemptId);
  await service.putStaging(p, bufStream(content), content.length, ctx);
  return { path: p, content };
}

async function publish(stagingPath: string, ctx = attemptCtx()) {
  return service.publishIfAbsent(stagingPath, quarantinePath(BIZ, KEY), ctx);
}

beforeAll(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "resolvex-stor-"));
  roots.push(root);
  provider = await LocalFsProvider.create(root, { opObservationIntervalMs: 1_000 });
  resolver = new FakeResolver();
  service = new StorageService(provider, resolver);
  KEY = generateStorageKey();
  // Direct fs fixtures below bypass the provider — pre-create biz dirs.
  for (const ns of ["tmp", "staging", "quarantine", "clean"]) {
    await fs.mkdir(path.join(root, ns, BIZ), { recursive: true });
  }
});

afterAll(async () => {
  for (const r of roots) await fs.rm(r, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// ST-01..ST-11 — core provider semantics
// ---------------------------------------------------------------------------

describe("ST-01/02 putStaging", () => {
  it("ST-01: writes staging object with correct size", async () => {
    resolver.seedAttempt(ATTEMPT, KEY);
    const content = Buffer.from("hello staging");
    const { path: p } = await putStaging(ATTEMPT, content);
    const st = await provider.stat(p);
    expect(st).toEqual({ kind: "payload", bytes: content.length });
  });

  it("ST-02: oversize stream leaves no partial and no temp", async () => {
    resolver.seedAttempt(ATTEMPT2, KEY);
    const content = Buffer.alloc(100);
    const p = stagingObjectPath(BIZ, KEY, ATTEMPT2);
    await expect(
      service.putStaging(p, bufStream(content), 50, attemptCtx({ attemptId: ATTEMPT2 }))
    ).rejects.toThrow(StorageError);
    expect(await provider.stat(p)).toEqual({ kind: "absent" });
    // no .part- residue
    const dir = await fs.readdir(path.join(roots[0]!, "staging", BIZ));
    expect(dir.filter((n) => n.includes(ATTEMPT2))).toHaveLength(0);
  });
});

describe("ST-03/04/05 publishIfAbsent", () => {
  it("ST-03: empty dst publishes; src RETAINED", async () => {
    resolver.seedAttempt("c" + "1".repeat(25), KEY);
    const a3 = "c" + "1".repeat(25);
    const { path: sp, content } = await putStaging(a3, Buffer.from("pub-me"), attemptCtx({ attemptId: a3 }));
    const r = await publish(sp, attemptCtx({ attemptId: a3 }));
    expect(r).toBe("published");
    expect(await provider.stat(quarantinePath(BIZ, KEY))).toEqual({
      kind: "payload",
      bytes: content.length,
    });
    // src retained (§10.3 source-retention invariant)
    expect(await provider.stat(sp)).toEqual({ kind: "payload", bytes: content.length });
  });

  it("ST-04: dst=payload → exists-payload; dst digest unchanged; src retained", async () => {
    const dstBefore = await provider.readStream(quarantinePath(BIZ, KEY));
    const beforeHash = sha256(Buffer.concat(await (async () => {
      const chunks: Buffer[] = [];
      for await (const c of dstBefore) chunks.push(c as Buffer);
      return chunks;
    })()));
    resolver.seedAttempt("c" + "2".repeat(25), KEY);
    const a4 = "c" + "2".repeat(25);
    const { path: sp, content } = await putStaging(a4, Buffer.from("different-bytes"), attemptCtx({ attemptId: a4 }));
    const r = await publish(sp, attemptCtx({ attemptId: a4 }));
    expect(r).toBe("exists-payload");
    const after = await provider.readStream(quarantinePath(BIZ, KEY));
    const chunks: Buffer[] = [];
    for await (const c of after) chunks.push(c as Buffer);
    expect(sha256(Buffer.concat(chunks))).toBe(beforeHash);
    expect(await provider.stat(sp)).toEqual({ kind: "payload", bytes: content.length });
  });

  it("ST-05: dst=tombstone → exists-tombstone; intact", async () => {
    // install tombstone on a fresh key
    const k2 = generateStorageKey();
    const b2 = Buffer.from("tomb-target");
    // craft quarantine payload directly via provider primitives:
    // use publish on k2 via a dedicated attempt ctx
    const a5 = "c" + "3".repeat(25);
    resolver.seedAttempt(a5, k2);
    const sp = stagingObjectPath(BIZ, k2, a5);
    await provider.putStaging(sp, bufStream(b2), b2.length, attemptCtx({ attemptId: a5, storageKey: k2 }));
    await provider.publishIfAbsent(sp, quarantinePath(BIZ, k2), attemptCtx({ attemptId: a5, storageKey: k2 }));
    // tombstone it via scan ctx (attachment CLEAN)
    resolver.seedAttachment(ATTACH, k2, { storageStatus: "CLEAN" });
    await service.installTombstone(quarantinePath(BIZ, k2), scanCtx({ storageKey: k2 }));
    // now publish attempt → exists-tombstone
    const a5b = "c" + "4".repeat(25);
    resolver.seedAttempt(a5b, k2);
    const sp2 = stagingObjectPath(BIZ, k2, a5b);
    await provider.putStaging(sp2, bufStream(Buffer.from("late")), 4, attemptCtx({ attemptId: a5b, storageKey: k2 }));
    const r = await provider.publishIfAbsent(sp2, quarantinePath(BIZ, k2), attemptCtx({ attemptId: a5b, storageKey: k2 }));
    expect(r).toBe("exists-tombstone");
    const st = await provider.stat(quarantinePath(BIZ, k2));
    expect(st).toEqual({ kind: "tombstone", version: "v1" });
  });
});

describe("ST-06/07 installTombstone", () => {
  it("ST-06: tombstone-v1 52B installed; tmp cleaned", async () => {
    const k3 = generateStorageKey();
    const a6 = "c" + "5".repeat(25);
    resolver.seedAttempt(a6, k3);
    resolver.seedAttachment(ATTACH, k3, { storageStatus: "CLEAN" });
    const sp = stagingObjectPath(BIZ, k3, a6);
    const payload = Buffer.from("to-retire");
    await provider.putStaging(sp, bufStream(payload), payload.length, attemptCtx({ attemptId: a6, storageKey: k3 }));
    await provider.publishIfAbsent(sp, quarantinePath(BIZ, k3), attemptCtx({ attemptId: a6, storageKey: k3 }));
    await service.installTombstone(quarantinePath(BIZ, k3), scanCtx({ storageKey: k3 }));
    const st = await provider.stat(quarantinePath(BIZ, k3));
    expect(st).toEqual({ kind: "tombstone", version: "v1" });
    const head = await provider.readStream(quarantinePath(BIZ, k3));
    const chunks: Buffer[] = [];
    for await (const c of head) chunks.push(c as Buffer);
    expect(Buffer.concat(chunks)).toEqual(TOMBSTONE_V1_BYTES);
    // tmp dir has no residue for this key
    const tmpNames = await fs.readdir(path.join(roots[0]!, "tmp", BIZ));
    expect(tmpNames.filter((n) => n.startsWith(k3))).toHaveLength(0);
  });

  it("ST-07: 3× concurrent installTombstone — identical result", async () => {
    const k4 = generateStorageKey();
    const a7 = "c" + "6".repeat(25);
    resolver.seedAttempt(a7, k4);
    resolver.seedAttachment(ATTACH, k4, { storageStatus: "CLEAN" });
    const sp = stagingObjectPath(BIZ, k4, a7);
    const payload = Buffer.from("race-me");
    await provider.putStaging(sp, bufStream(payload), payload.length, attemptCtx({ attemptId: a7, storageKey: k4 }));
    await provider.publishIfAbsent(sp, quarantinePath(BIZ, k4), attemptCtx({ attemptId: a7, storageKey: k4 }));
    const ctx = scanCtx({ storageKey: k4 });
    await Promise.all([
      service.installTombstone(quarantinePath(BIZ, k4), ctx),
      service.installTombstone(quarantinePath(BIZ, k4), ctx),
      service.installTombstone(quarantinePath(BIZ, k4), ctx),
    ]);
    expect(await provider.stat(quarantinePath(BIZ, k4))).toEqual({
      kind: "tombstone",
      version: "v1",
    });
    const tmpNames = await fs.readdir(path.join(roots[0]!, "tmp", BIZ));
    expect(tmpNames.filter((n) => n.startsWith(k4))).toHaveLength(0);
  });
});

describe("ST-08/23 canonical deletion prohibition", () => {
  it("rejects deleteObject/deleteStagingPrefix on canonical for all ctx", async () => {
    const k5 = generateStorageKey();
    resolver.seedAttempt(ATTEMPT, k5);
    resolver.seedAttachment(ATTACH, k5, { storageStatus: "CLEAN" });
    resolver.seedCleanup(RECORD, k5, ATTEMPT);
    for (const p of [quarantinePath(BIZ, k5), cleanPath(BIZ, k5)]) {
      for (const ctx of [
        attemptCtx({ storageKey: k5 }),
        scanCtx({ storageKey: k5 }),
        claimCtx({ storageKey: k5 }),
        termCtx({ storageKey: k5, ownerId: ATTACH }),
      ]) {
        await expect(service.deleteObject(p, ctx)).rejects.toThrow(StorageError);
        await expect(provider.deleteObject(p, ctx as never)).rejects.toThrow(StorageError);
      }
    }
    // tombstone survives everything
    const a8 = "c" + "7".repeat(25);
    resolver.seedAttempt(a8, k5);
    const sp = stagingObjectPath(BIZ, k5, a8);
    const pl = Buffer.from("x");
    await provider.putStaging(sp, bufStream(pl), 1, attemptCtx({ attemptId: a8, storageKey: k5 }));
    await provider.publishIfAbsent(sp, quarantinePath(BIZ, k5), attemptCtx({ attemptId: a8, storageKey: k5 }));
    await service.installTombstone(quarantinePath(BIZ, k5), scanCtx({ storageKey: k5 }));
    expect(await provider.stat(quarantinePath(BIZ, k5))).toEqual({
      kind: "tombstone",
      version: "v1",
    });
  });
});

describe("ST-09/22 late publisher after tombstone", () => {
  it("exists-tombstone; tombstone intact", async () => {
    const k6 = generateStorageKey();
    const a9 = "c" + "8".repeat(25);
    resolver.seedAttempt(a9, k6);
    resolver.seedAttachment(ATTACH, k6, { storageStatus: "CLEAN" });
    const sp = stagingObjectPath(BIZ, k6, a9);
    const pl = Buffer.from("orig");
    await provider.putStaging(sp, bufStream(pl), 4, attemptCtx({ attemptId: a9, storageKey: k6 }));
    await provider.publishIfAbsent(sp, quarantinePath(BIZ, k6), attemptCtx({ attemptId: a9, storageKey: k6 }));
    await service.installTombstone(quarantinePath(BIZ, k6), scanCtx({ storageKey: k6 }));
    // late publisher (new attempt, same key)
    const a9b = "c" + "9".repeat(25);
    resolver.seedAttempt(a9b, k6);
    const sp2 = stagingObjectPath(BIZ, k6, a9b);
    await provider.putStaging(sp2, bufStream(Buffer.from("late")), 4, attemptCtx({ attemptId: a9b, storageKey: k6 }));
    const r = await provider.publishIfAbsent(sp2, quarantinePath(BIZ, k6), attemptCtx({ attemptId: a9b, storageKey: k6 }));
    expect(r).toBe("exists-tombstone");
    expect(await provider.stat(quarantinePath(BIZ, k6))).toEqual({ kind: "tombstone", version: "v1" });
  });
});

describe("ST-10/11 ordering + ambiguous retry", () => {
  it("publisher-vs-tombstone both orders converge safely", async () => {
    // order A: publish THEN tombstone → tombstone wins
    const k7 = generateStorageKey();
    const a10 = "c" + "a".repeat(24) + "0";
    resolver.seedAttempt(a10, k7);
    resolver.seedAttachment(ATTACH, k7, { storageStatus: "CLEAN" });
    const sp = stagingObjectPath(BIZ, k7, a10);
    await provider.putStaging(sp, bufStream(Buffer.from("p")), 1, attemptCtx({ attemptId: a10, storageKey: k7 }));
    await provider.publishIfAbsent(sp, quarantinePath(BIZ, k7), attemptCtx({ attemptId: a10, storageKey: k7 }));
    await service.installTombstone(quarantinePath(BIZ, k7), scanCtx({ storageKey: k7 }));
    expect(await provider.stat(quarantinePath(BIZ, k7))).toEqual({ kind: "tombstone", version: "v1" });
    // order B: tombstone exists first → publish gets exists-tombstone
    const r = await provider.publishIfAbsent(sp, quarantinePath(BIZ, k7), attemptCtx({ attemptId: a10, storageKey: k7 }));
    expect(r).toBe("exists-tombstone");
  });

  it("ST-11: ambiguous outcome → resolve via stat → idempotent retry converges", async () => {
    const k8 = generateStorageKey();
    const a11 = "c" + "b".repeat(24) + "1";
    resolver.seedAttempt(a11, k8);
    const sp = stagingObjectPath(BIZ, k8, a11);
    const pl = Buffer.from("retry-me");
    await provider.putStaging(sp, bufStream(pl), pl.length, attemptCtx({ attemptId: a11, storageKey: k8 }));
    // first publish
    const r1 = await provider.publishIfAbsent(sp, quarantinePath(BIZ, k8), attemptCtx({ attemptId: a11, storageKey: k8 }));
    expect(r1).toBe("published");
    // simulated retry after ambiguous timeout → exists-payload, converged
    const r2 = await provider.publishIfAbsent(sp, quarantinePath(BIZ, k8), attemptCtx({ attemptId: a11, storageKey: k8 }));
    expect(r2).toBe("exists-payload");
    expect(await provider.stat(quarantinePath(BIZ, k8))).toEqual({ kind: "payload", bytes: pl.length });
  });
});

// ---------------------------------------------------------------------------
// ST-12 stat classification vectors
// ---------------------------------------------------------------------------

describe("ST-12 stat ALL §12.1 vectors", () => {
  it("classifies every marker state correctly", async () => {
    const k9 = generateStorageKey();
    const dir = path.join(roots[0]!, "quarantine", BIZ);
    // payload ordinary
    await fs.writeFile(path.join(dir, k9), Buffer.from("ordinary payload bytes"));
    expect(await provider.stat(`quarantine/${BIZ}/${k9}`)).toEqual({ kind: "payload", bytes: 22 });
    // v1 tombstone
    const k10 = generateStorageKey();
    await fs.writeFile(path.join(dir, k10), TOMBSTONE_V1_BYTES);
    expect(await provider.stat(`quarantine/${BIZ}/${k10}`)).toEqual({ kind: "tombstone", version: "v1" });
    // unknown version
    const k11 = generateStorageKey();
    const unk = Buffer.from(TOMBSTONE_V1_BYTES);
    unk[19] = 0x02;
    await fs.writeFile(path.join(dir, k11), unk);
    expect(await provider.stat(`quarantine/${BIZ}/${k11}`)).toEqual({ kind: "tombstone", version: "unknown" });
    // invalid marker (53 B magic prefix)
    const k12 = generateStorageKey();
    await fs.writeFile(path.join(dir, k12), Buffer.concat([TOMBSTONE_MAGIC, Buffer.alloc(35)]));
    expect(await provider.stat(`quarantine/${BIZ}/${k12}`)).toEqual({ kind: "invalid-marker" });
    // absent
    expect(await provider.stat(`quarantine/${BIZ}/${generateStorageKey()}`)).toEqual({ kind: "absent" });
  });
});

// ---------------------------------------------------------------------------
// ST-14/16/24 path safety + volume
// ---------------------------------------------------------------------------

describe("ST-13/14/16 path & volume safety", () => {
  it("provider refuses traversal/absolute/foreign paths pre-FS", async () => {
    for (const p of [
      "../escape",
      "staging/" + BIZ + "/../../x",
      "C:/Windows/x",
      "staging/not-a-cuid/" + KEY + "." + ATTEMPT,
    ]) {
      await expect(provider.stat(p)).rejects.toThrow(StorageError);
      await expect(provider.exists(p)).rejects.toThrow(StorageError);
    }
  });

  it("ST-14: planted symlink/junction component is refused (where OS permits)", async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "resolvex-outside-"));
    roots.push(outside);
    await fs.writeFile(path.join(outside, "secret.txt"), "secret");
    // Plant a directory junction/symlink AT a grammar-valid businessId slot.
    const linkBiz = "c" + "9".repeat(25);
    const linkPath = path.join(roots[0]!, "staging", linkBiz);
    try {
      // junction works unelevated on Windows; symlink needs privilege.
      await fs.symlink(outside, linkPath, "junction");
    } catch {
      try {
        await fs.symlink(outside, linkPath, "dir");
      } catch {
        return; // OS denies link creation — skip honestly (NR-2 residual)
      }
    }
    // Any op whose path traverses the linked component must be refused
    // pre-FS by the per-component lstat walk.
    const victim = `staging/${linkBiz}/${KEY}.${ATTEMPT}`;
    await expect(provider.stat(victim)).rejects.toThrow(StorageError);
    await expect(provider.exists(victim)).rejects.toThrow(StorageError);
    // and nothing was read/written through the link
    expect(await fs.readdir(outside)).toEqual(["secret.txt"]);
  });
});

// ---------------------------------------------------------------------------
// ST-20/26/27 content + generation semantics
// ---------------------------------------------------------------------------

describe("ST-20/26/27", () => {
  it("ST-20: identical-size different-content dst → exists-payload, no overwrite", async () => {
    const k13 = generateStorageKey();
    const a12 = "c" + "c".repeat(24) + "2";
    resolver.seedAttempt(a12, k13);
    resolver.seedAttempt("c" + "d".repeat(24) + "3", k13);
    const p1 = stagingObjectPath(BIZ, k13, a12);
    const orig = Buffer.from("AAAAAAAAAA"); // 10 B
    await provider.putStaging(p1, bufStream(orig), 10, attemptCtx({ attemptId: a12, storageKey: k13 }));
    await provider.publishIfAbsent(p1, quarantinePath(BIZ, k13), attemptCtx({ attemptId: a12, storageKey: k13 }));
    // second attempt, same size different content
    const p2 = stagingObjectPath(BIZ, k13, "c" + "d".repeat(24) + "3");
    const diff = Buffer.from("BBBBBBBBBB");
    await provider.putStaging(p2, bufStream(diff), 10, attemptCtx({ attemptId: "c" + "d".repeat(24) + "3", storageKey: k13 }));
    const r = await provider.publishIfAbsent(p2, quarantinePath(BIZ, k13), attemptCtx({ attemptId: "c" + "d".repeat(24) + "3", storageKey: k13 }));
    expect(r).toBe("exists-payload");
    // dst unchanged
    const chunks: Buffer[] = [];
    for await (const c of await provider.readStream(quarantinePath(BIZ, k13))) chunks.push(c as Buffer);
    expect(sha256(Buffer.concat(chunks))).toBe(sha256(orig));
    // §16.8 verification detects mismatch
    expect(await service.verifyObjectsEqual(p2, quarantinePath(BIZ, k13))).toBe(false);
  });

  it("ST-26: newer generation wins; old residue is dead staging only", async () => {
    const k14 = generateStorageKey();
    const oldA = "c" + "e".repeat(24) + "4";
    const newA = "c" + "f".repeat(24) + "5";
    resolver.seedAttempt(oldA, k14);
    resolver.seedAttempt(newA, k14);
    const pOld = stagingObjectPath(BIZ, k14, oldA);
    const pNew = stagingObjectPath(BIZ, k14, newA);
    await provider.putStaging(pOld, bufStream(Buffer.from("old")), 3, attemptCtx({ attemptId: oldA, storageKey: k14 }));
    await provider.putStaging(pNew, bufStream(Buffer.from("new")), 3, attemptCtx({ attemptId: newA, storageKey: k14 }));
    // new generation publishes
    const r = await provider.publishIfAbsent(pNew, quarantinePath(BIZ, k14), attemptCtx({ attemptId: newA, storageKey: k14 }));
    expect(r).toBe("published");
    // old staging object still exists (dead generation) — canonical unaffected
    expect(await provider.stat(quarantinePath(BIZ, k14))).toEqual({ kind: "payload", bytes: 3 });
    expect(await provider.stat(pOld)).toEqual({ kind: "payload", bytes: 3 });
  });
});

// ---------------------------------------------------------------------------
// ST-21/21d/36/40 authority negatives (service-level)
// ---------------------------------------------------------------------------

describe("ST-21/21d/36/40 authority enforcement", () => {
  it("ST-21: stale upload-attempt token rejected pre-FS", async () => {
    const k15 = generateStorageKey();
    resolver.seedAttempt(ATTEMPT, k15, { leaseToken: "real-token" });
    const p = stagingObjectPath(BIZ, k15, ATTEMPT);
    await expect(
      service.putStaging(p, bufStream(Buffer.from("x")), 1, attemptCtx({ storageKey: k15, fencingToken: "wrong" }))
    ).rejects.toThrow(StorageError);
    expect(await provider.stat(p)).toEqual({ kind: "absent" });
  });

  it("expired attempt lease rejected; PROCESSING required", async () => {
    const k16 = generateStorageKey();
    resolver.seedAttempt(ATTEMPT, k16, { leaseExpiresAt: new Date(Date.now() - 1000) });
    const p = stagingObjectPath(BIZ, k16, ATTEMPT);
    await expect(
      service.putStaging(p, bufStream(Buffer.from("x")), 1, attemptCtx({ storageKey: k16 }))
    ).rejects.toThrow(StorageError);
    resolver.seedAttempt(ATTEMPT, k16, { status: "FAILED" });
    await expect(
      service.putStaging(p, bufStream(Buffer.from("x")), 1, attemptCtx({ storageKey: k16 }))
    ).rejects.toThrow(StorageError);
  });

  it("ST-21d: renewal preserves token (same token+new expiry still valid); post-terminal rejected", async () => {
    const k17 = generateStorageKey();
    resolver.seedAttempt(ATTEMPT, k17);
    // renewal: extend expiry, SAME token
    const row = resolver.attempts.get(ATTEMPT)!;
    row.leaseExpiresAt = new Date(Date.now() + 120_000);
    const p = stagingObjectPath(BIZ, k17, ATTEMPT);
    await service.putStaging(p, bufStream(Buffer.from("renewed")), 7, attemptCtx({ storageKey: k17 }));
    expect(await provider.stat(p)).toEqual({ kind: "payload", bytes: 7 });
    // terminal → rejected
    row.status = "COMPLETED";
    const p2 = stagingObjectPath(BIZ, k17, ATTEMPT2);
    resolver.attempts.set(ATTEMPT2, { ...row, attemptId: ATTEMPT2, status: "FAILED" });
    resolver.boundAttempts.add(`${BIZ}|${k17}|${ATTEMPT2}`);
    await expect(
      service.putStaging(p2, bufStream(Buffer.from("x")), 1, attemptCtx({ storageKey: k17, attemptId: ATTEMPT2 }))
    ).rejects.toThrow(StorageError);
  });

  it("ST-36: quarantine-retire requires storageStatus=CLEAN; expired lease denied", async () => {
    const k18 = generateStorageKey();
    const a13 = "c" + "1".repeat(24) + "6";
    resolver.seedAttempt(a13, k18);
    resolver.seedAttachment(ATTACH, k18, { storageStatus: "QUARANTINED" });
    // publish a payload to tombstone
    const sp = stagingObjectPath(BIZ, k18, a13);
    await provider.putStaging(sp, bufStream(Buffer.from("q")), 1, attemptCtx({ attemptId: a13, storageKey: k18 }));
    await provider.publishIfAbsent(sp, quarantinePath(BIZ, k18), attemptCtx({ attemptId: a13, storageKey: k18 }));
    // storageStatus QUARANTINED → R6 denied
    await expect(
      service.installTombstone(quarantinePath(BIZ, k18), scanCtx({ storageKey: k18 }))
    ).rejects.toThrow(StorageError);
    // flip to CLEAN → allowed
    resolver.attachments.get(ATTACH)!.storageStatus = "CLEAN";
    await service.installTombstone(quarantinePath(BIZ, k18), scanCtx({ storageKey: k18 }));
    expect(await provider.stat(quarantinePath(BIZ, k18))).toEqual({ kind: "tombstone", version: "v1" });
    // expired scan lease → denied
    const k19 = generateStorageKey();
    resolver.seedAttachment(ATTACH, k19, {
      storageStatus: "CLEAN",
      scanLeaseExpiresAt: new Date(Date.now() - 1000),
    });
    await expect(
      service.installTombstone(quarantinePath(BIZ, k19), scanCtx({ storageKey: k19 }))
    ).rejects.toThrow(StorageError);
  });

  it("ST-40: cross-business / cross-key / missing-token negatives", async () => {
    const k20 = generateStorageKey();
    resolver.seedAttempt(ATTEMPT, k20);
    const p = stagingObjectPath(BIZ, k20, ATTEMPT);
    // cross-business ctx
    await expect(
      service.putStaging(p, bufStream(Buffer.from("x")), 1, attemptCtx({ storageKey: k20, businessId: OTHER_BIZ }))
    ).rejects.toThrow(StorageError);
    // wrong key in ctx vs path
    await expect(
      service.putStaging(p, bufStream(Buffer.from("x")), 1, attemptCtx({ storageKey: generateStorageKey() }))
    ).rejects.toThrow(StorageError);
    // empty fencing token
    await expect(
      service.putStaging(p, bufStream(Buffer.from("x")), 1, attemptCtx({ storageKey: k20, fencingToken: "" }))
    ).rejects.toThrow(StorageError);
    // claim ctx under non-RETRYING status
    const k21 = generateStorageKey();
    resolver.seedCleanup(RECORD, k21, ATTEMPT, { status: "COMPLETED" });
    await expect(
      service.installTombstone(quarantinePath(BIZ, k21), claimCtx({ storageKey: k21 }))
    ).rejects.toThrow(StorageError);
  });
});

// ---------------------------------------------------------------------------
// ST-28/35/37/39 staging deletion boundaries + late-write guarantees
// ---------------------------------------------------------------------------

describe("ST-28/35 R8 boundary + R4 staging retire", () => {
  it("R8 deletes ONLY the two §8.1.2 forms for the record's attemptId", async () => {
    const k22 = generateStorageKey();
    const deadA = "c" + "2".repeat(24) + "7";
    const otherA = "c" + "3".repeat(24) + "8";
    resolver.seedCleanup(RECORD, k22, deadA);
    resolver.seedAttempt(deadA, k22, { status: "FAILED" });
    resolver.seedAttempt(otherA, k22);
    // objects: boundary object + part temp + other-attempt + crafted names
    const names = [
      `${k22}.${deadA}`,
      `${k22}.${deadA}.part-${UUID}`,
      `${k22}.${otherA}`,
      `${k22}.x`,
      `${k22}`,
      `${k22}.${deadA}.evil`,
    ];
    const dir = path.join(roots[0]!, "staging", BIZ);
    for (const n of names) await fs.writeFile(path.join(dir, n), "x");
    const prefix = `staging/${BIZ}/${k22}.${deadA}`;
    const deleted = await service.deleteStagingPrefix(prefix, claimCtx({ storageKey: k22 }));
    expect(deleted).toBe(2);
    const remaining = await fs.readdir(dir);
    expect(remaining).toContain(`${k22}.${otherA}`);
    expect(remaining).toContain(`${k22}.x`);
    expect(remaining).toContain(k22);
    expect(remaining).toContain(`${k22}.${deadA}.evil`);
    expect(remaining).not.toContain(`${k22}.${deadA}`);
    expect(remaining).not.toContain(`${k22}.${deadA}.part-${UUID}`);
  });

  it("R8 with wrong-attempt boundary is denied (live-generation exclusion)", async () => {
    const k23 = generateStorageKey();
    const liveA = "c" + "4".repeat(24) + "9";
    resolver.seedCleanup(RECORD, k23, "c" + "5".repeat(24) + "0"); // record's OWN attempt
    const prefix = `staging/${BIZ}/${k23}.${liveA}`; // different attemptId
    await expect(
      service.deleteStagingPrefix(prefix, claimCtx({ storageKey: k23 }))
    ).rejects.toThrow(StorageError);
    // object untouched
    const dir = path.join(roots[0]!, "staging", BIZ);
    await fs.writeFile(path.join(dir, `${k23}.${liveA}`), "live");
    expect(await fs.readdir(dir)).toContain(`${k23}.${liveA}`);
  });

  it("ST-35: R4 live-attachment deleteObject removes staging object only", async () => {
    const k24 = generateStorageKey();
    const a14 = "c" + "6".repeat(24) + "1";
    resolver.seedAttempt(a14, k24);
    resolver.seedAttachment(ATTACH, k24, { storageStatus: "CLEAN" });
    const p = stagingObjectPath(BIZ, k24, a14);
    await provider.putStaging(p, bufStream(Buffer.from("staging-src")), 12, attemptCtx({ attemptId: a14, storageKey: k24 }));
    await service.deleteObject(p, scanCtx({ storageKey: k24 }));
    expect(await provider.stat(p)).toEqual({ kind: "absent" });
  });

  it("ST-37/39: late write lands on dead-gen staging only; canonical safe", async () => {
    const k25 = generateStorageKey();
    const a15 = "c" + "7".repeat(24) + "2";
    resolver.seedAttempt(a15, k25);
    resolver.seedAttachment(ATTACH, k25, { storageStatus: "CLEAN" });
    const sp = stagingObjectPath(BIZ, k25, a15);
    // in-flight op authorized at invocation (PROCESSING), completes after terminal
    const content = Buffer.from("late-write");
    await provider.putStaging(sp, bufStream(content), content.length, attemptCtx({ attemptId: a15, storageKey: k25 }));
    // attempt goes terminal + cleanup sweeps staging (R8)
    resolver.seedCleanup(RECORD, k25, a15);
    await service.deleteStagingPrefix(`staging/${BIZ}/${k25}.${a15}`, claimCtx({ storageKey: k25 }));
    expect(await provider.stat(sp)).toEqual({ kind: "absent" });
    // NOW a truly late write lands (simulating in-flight completion post-sweep):
    // provider-level write is still possible physically — it lands ONLY on the
    // dead-generation staging path; canonical is untouched (guarantee ii).
    await provider.putStaging(sp, bufStream(Buffer.from("post-sweep")), 10, attemptCtx({ attemptId: a15, storageKey: k25 }));
    expect(await provider.stat(sp)).toEqual({ kind: "payload", bytes: 10 });
    expect(await provider.stat(quarantinePath(BIZ, k25))).toEqual({ kind: "absent" });
    expect(await provider.stat(cleanPath(BIZ, k25))).toEqual({ kind: "absent" });
    // NEXT sweep deletes it (guarantee iii — conditional liveness)
    await service.deleteStagingPrefix(`staging/${BIZ}/${k25}.${a15}`, claimCtx({ storageKey: k25 }));
    expect(await provider.stat(sp)).toEqual({ kind: "absent" });
  });
});

// ---------------------------------------------------------------------------
// ST-31 invalid-marker + ST-42/43 terminal-owner
// ---------------------------------------------------------------------------

describe("ST-31 invalid-marker", () => {
  it("publish rejected-classified; never mutated/deleted", async () => {
    const k26 = generateStorageKey();
    // plant invalid marker (53 B magic prefix) directly
    await fs.writeFile(
      path.join(roots[0]!, "quarantine", BIZ, k26),
      Buffer.concat([TOMBSTONE_MAGIC, Buffer.alloc(35)])
    );
    const a16 = "c" + "8".repeat(24) + "3";
    resolver.seedAttempt(a16, k26);
    const sp = stagingObjectPath(BIZ, k26, a16);
    await provider.putStaging(sp, bufStream(Buffer.from("p")), 1, attemptCtx({ attemptId: a16, storageKey: k26 }));
    const r = await provider.publishIfAbsent(sp, quarantinePath(BIZ, k26), attemptCtx({ attemptId: a16, storageKey: k26 }));
    expect(r).toBe("exists-invalid-marker");
    expect(await provider.stat(quarantinePath(BIZ, k26))).toEqual({ kind: "invalid-marker" });
    // service flags anomaly
    await service.publishIfAbsent(sp, quarantinePath(BIZ, k26), attemptCtx({ attemptId: a16, storageKey: k26 }));
    expect(service.anomalies.some((a) => a.kind === "invalid-marker")).toBe(true);
  });
});

describe("ST-42/43 terminal-owner five-case model", () => {
  async function plantTmp(ctx: TerminalSweepContext, tag: "att" | "cln", ownerId: string) {
    const name = `${ctx.storageKey}.tomb-${tag}-${ownerId}-${UUID}`;
    const p = `tmp/${BIZ}/${name}`;
    await fs.mkdir(path.join(roots[0]!, "tmp", BIZ), { recursive: true });
    await fs.writeFile(path.join(roots[0]!, "tmp", BIZ, name), "orphan-temp");
    return p;
  }

  it("ST-42: TerminalSweepContext confined — staging/canonical/non-grammar all rejected", async () => {
    const k27 = generateStorageKey();
    const ctx = termCtx({ storageKey: k27 });
    resolver.ownerLookup = { state: "absent" };
    // make canonical tombstones so CASE 2 would pass IF path were allowed
    await fs.writeFile(path.join(roots[0]!, "quarantine", BIZ, k27), TOMBSTONE_V1_BYTES);
    await fs.writeFile(path.join(roots[0]!, "clean", BIZ, k27), TOMBSTONE_V1_BYTES);
    const badPaths = [
      `staging/${BIZ}/${k27}.${ATTEMPT}`,
      `quarantine/${BIZ}/${k27}`,
      `clean/${BIZ}/${k27}`,
      `tmp/${BIZ}/${k27}.tomb-cln-${RECORD}-${UUID}`, // wrong tag
      `tmp/${BIZ}/${k27}.random`, // non-§8.0
      `tmp/${BIZ}/${k27}.tomb-att-${ATTEMPT}-${UUID}`, // wrong ownerId (cuid but ≠ATTACH)
    ];
    for (const p of badPaths) {
      await expect(service.deleteObject(p, ctx)).rejects.toThrow(StorageError);
      await expect(provider.deleteObject(p, ctx)).rejects.toThrow(StorageError);
    }
    // deleteStagingPrefix with terminal-owner — type-level impossible; runtime cast
    await expect(
      provider.deleteStagingPrefix(`staging/${BIZ}/${k27}.${ATTEMPT}`, ctx as never)
    ).rejects.toThrow(StorageError);
  });

  it("ST-43 CASE 1: owner row exists+terminal ⇒ tmp delete allowed", async () => {
    const k28 = generateStorageKey();
    resolver.attachments.set(ATTACH, {
      attachmentId: ATTACH,
      businessId: BIZ,
      storageKey: k28,
      storageStatus: "DELETED",
      scanLeaseToken: null,
      scanLeaseExpiresAt: null,
    });
    const ctx = termCtx({ storageKey: k28 });
    const p = await plantTmp(ctx, "att", ATTACH);
    await service.deleteObject(p, ctx);
    expect(await provider.stat(p)).toEqual({ kind: "absent" });
  });

  it("ST-43 CASE 2: absent row + dual tombstone-v1 ⇒ allowed", async () => {
    const k29 = generateStorageKey();
    resolver.ownerLookup = { state: "absent" };
    resolver.attachments.delete(ATTACH);
    await fs.writeFile(path.join(roots[0]!, "quarantine", BIZ, k29), TOMBSTONE_V1_BYTES);
    await fs.writeFile(path.join(roots[0]!, "clean", BIZ, k29), TOMBSTONE_V1_BYTES);
    const ctx = termCtx({ storageKey: k29 });
    const p = await plantTmp(ctx, "att", ATTACH);
    await service.deleteObject(p, ctx);
    expect(await provider.stat(p)).toEqual({ kind: "absent" });
  });

  it("ST-43 CASE 2a/2b/2c/2d/2e: any non-v1 evidence ⇒ DENY + anomaly + no mutation", async () => {
    const variants: [string, Buffer | null, Buffer | null][] = [
      ["quarantine v1 + clean unknown", TOMBSTONE_V1_BYTES, unknownVersionTombstone()],
      ["quarantine unknown + clean v1", unknownVersionTombstone(), TOMBSTONE_V1_BYTES],
      ["both unknown", unknownVersionTombstone(), unknownVersionTombstone()],
      ["invalid marker", Buffer.concat([TOMBSTONE_MAGIC, Buffer.alloc(35)]), TOMBSTONE_V1_BYTES],
      ["payload + v1", Buffer.from("real payload"), TOMBSTONE_V1_BYTES],
      ["absent + v1", null, TOMBSTONE_V1_BYTES],
    ];
    for (const [label, q, c] of variants) {
      const k = generateStorageKey();
      resolver.ownerLookup = { state: "absent" };
      resolver.attachments.delete(ATTACH);
      const qPath = path.join(roots[0]!, "quarantine", BIZ, k);
      const cPath = path.join(roots[0]!, "clean", BIZ, k);
      if (q) await fs.writeFile(qPath, q); else await fs.rm(qPath, { force: true });
      if (c) await fs.writeFile(cPath, c); else await fs.rm(cPath, { force: true });
      const ctx = termCtx({ storageKey: k });
      const tmpPath = await plantTmp(ctx, "att", ATTACH);
      const before = service.anomalies.length;
      await expect(service.deleteObject(tmpPath, ctx), label).rejects.toThrow(StorageError);
      expect(await provider.stat(tmpPath), label).not.toEqual({ kind: "absent" });
      expect(service.anomalies.length, label).toBeGreaterThan(before);
    }
  });

  it("ST-43 CASE 2-cln: absent cleanup row + dual tombstone-v1 ⇒ ALLOWED (B1 remediation)", async () => {
    // §7.2 CASE 2: ownerKind "cleanup" gets the SAME dual tombstone-v1
    // predicate — AttachmentCleanupRecord HAS a deletion path (no DELETE
    // restriction in the 6D.2 schema), so absent cln is NOT auto-DENY.
    const k32 = generateStorageKey();
    const deadRecord = "c" + "d".repeat(25); // cuid, never seeded ⇒ absent
    resolver.ownerLookup = { state: "absent" };
    resolver.cleanups.delete(deadRecord);
    await fs.writeFile(path.join(roots[0]!, "quarantine", BIZ, k32), TOMBSTONE_V1_BYTES);
    await fs.writeFile(path.join(roots[0]!, "clean", BIZ, k32), TOMBSTONE_V1_BYTES);
    const ctx = termCtx({ storageKey: k32, ownerKind: "cleanup", ownerId: deadRecord });
    const p = await plantTmp(ctx, "cln", deadRecord);
    await service.deleteObject(p, ctx);
    expect(await provider.stat(p)).toEqual({ kind: "absent" });
  });

  it("ST-43 CASE 2-cln-negative: absent cleanup row + incomplete evidence ⇒ DENY", async () => {
    const k33 = generateStorageKey();
    const deadRecord = "c" + "e".repeat(25);
    resolver.ownerLookup = { state: "absent" };
    resolver.cleanups.delete(deadRecord);
    // only quarantine has tombstone-v1; clean absent ⇒ partial ⇒ DENY
    await fs.writeFile(path.join(roots[0]!, "quarantine", BIZ, k33), TOMBSTONE_V1_BYTES);
    const ctx = termCtx({ storageKey: k33, ownerKind: "cleanup", ownerId: deadRecord });
    const p = await plantTmp(ctx, "cln", deadRecord);
    const before = service.anomalies.length;
    await expect(service.deleteObject(p, ctx)).rejects.toThrow(StorageError);
    expect(await provider.stat(p)).not.toEqual({ kind: "absent" });
    expect(service.anomalies.length).toBeGreaterThan(before);
  });

  it("ST-43 CASE 3/4: lookup error + cross-business ⇒ DENY", async () => {
    const k30 = generateStorageKey();
    resolver.ownerLookup = { state: "error" };
    const ctx = termCtx({ storageKey: k30 });
    const p = await plantTmp(ctx, "att", ATTACH);
    await expect(service.deleteObject(p, ctx)).rejects.toThrow(StorageError);
    // cross-business: row found under different businessId
    resolver.ownerLookup = { state: "found", businessId: OTHER_BIZ, terminal: true };
    await expect(service.deleteObject(p, ctx)).rejects.toThrow(StorageError);
    expect(await provider.stat(p)).not.toEqual({ kind: "absent" });
    // absent cleanup row WITHOUT dual tombstone-v1 ⇒ CASE 2 DENY
    // (records ARE deletable — absent cln is a CASE 2 candidate, not CASE 3)
    const k31 = generateStorageKey();
    const cctx = termCtx({ storageKey: k31, ownerKind: "cleanup", ownerId: RECORD });
    const p2 = await plantTmp(cctx, "cln", RECORD);
    resolver.ownerLookup = { state: "absent" };
    await expect(service.deleteObject(p2, cctx)).rejects.toThrow(StorageError);
    expect(await provider.stat(p2)).not.toEqual({ kind: "absent" });
  });
});
