/**
 * Stage 6D.3 — LocalFsProvider (contract §7.2, §8, §11, §12).
 *
 * Provider-enforceable duties (defense in depth — service ALSO validates):
 *  - path grammar + namespace binding via keys.assertCtxPathBinding
 *  - D64 transition whitelist via keys.assertTransition
 *  - §8.1.2 R8 boundary (parse-and-compare, never glob)
 *  - canonical deletion prohibition (§12.5)
 *  - §8.0 tmp grammar + ownerKind↔tag binding for tmp deletes
 *  - atomic primitives: link(2) create-if-absent, rename(2) replace,
 *    file fsync before rename, dir fsync after (§8.2)
 *  - containment + symlink-component refusal + same-volume (§8.3/§8.4)
 *
 * Durable-row authority (tokens/status/leases/B2 five-case) is the
 * StorageService's job — the provider is DB-free by design.
 */

import { createReadStream } from "node:fs";
import type { Readable } from "node:stream";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  StorageError,
  mapFsError,
  isStorageError,
} from "../errors";
import {
  assertCtxPathBinding,
  assertTransition,
  cleanPath,
  isR8BoundaryName,
  ownerKindToTag,
  parseR8BoundaryPrefix,
  parseStoragePath,
  parseStagingName,
  quarantinePath,
  stagingObjectPath,
  stagingPartTempPath,
  tombstoneTempPath,
} from "../keys";
import { classifyTombstoneBytes, statFromClassification, TOMBSTONE_V1_BYTES } from "../tombstone";
import { decodeListCursor, encodeListCursor } from "../list-cursor";
import {
  CUID_RE,
  NAMESPACES,
  isCanonicalObjectName,
  parseTmpTombstoneName,
} from "../keys";
import type {
  AttemptContext,
  ClaimContext,
  ListableNamespace,
  MutationContext,
  PromoteResult,
  PublishResult,
  ScanContext,
  StorageListPage,
  StorageListingEntry,
  StorageProvider,
  StorageStat,
  TerminalSweepContext,
} from "../types";
import {
  assertNoSymlinkComponents,
  assertSameVolume,
  bootstrapStorageRoot,
  ensureDir,
  fsyncDir,
  linkNoOverwrite,
  lstatIfExists,
  readHead,
  renameReplace,
  resolveContained,
  streamToTempThenRename,
  unlinkIfExists,
} from "./fs-ops";

const TOMBSTONE_HEAD_BYTES = 52;

/** §7.5 — listing page bounds (contract-fixed). */
const LIST_DEFAULT_LIMIT = 500;
const LIST_MAX_LIMIT = 1000;

/** §8.1 per-namespace name grammar — used for entry grammarValid flagging. */
function isGrammarValidName(namespace: ListableNamespace, name: string): boolean {
  switch (namespace) {
    case "staging":
      return parseStagingName(name) !== null;
    case "tmp":
      return parseTmpTombstoneName(name) !== null;
    case "quarantine":
    case "clean":
      return isCanonicalObjectName(name);
  }
}

export interface LocalProviderOptions {
  /** §13.1 — scheduling/observation interval only; NOT an op-lifetime bound. */
  opObservationIntervalMs: number;
}

export class LocalFsProvider implements StorageProvider {
  readonly providerId = "local";
  readonly opObservationIntervalMs: number;
  /** REALPATH'd root — set by createLocalProvider. */
  private realRoot = "";

  constructor(opts: LocalProviderOptions) {
    this.opObservationIntervalMs = opts.opObservationIntervalMs;
  }

  /** Bootstrap: validate root, create namespace dirs, probes (§19). */
  static async create(rootInput: string, opts: LocalProviderOptions): Promise<LocalFsProvider> {
    const p = new LocalFsProvider(opts);
    p.realRoot = await bootstrapStorageRoot(rootInput);
    return p;
  }

  private requireRoot(): string {
    if (!this.realRoot) {
      throw new StorageError("INTERNAL", "provider not bootstrapped");
    }
    return this.realRoot;
  }

  /** Grammar-validate + resolve a root-relative path under the real root. */
  private async resolve(relPath: string): Promise<{ abs: string; parsed: ReturnType<typeof parseStoragePath> }> {
    const parsed = parseStoragePath(relPath); // throws CONTEXT_MISMATCH pre-FS
    const abs = await resolveContained(this.requireRoot(), relPath);
    return { abs, parsed };
  }

  // -------------------------------------------------------------------------
  // R1 putStaging — staging only, AttemptContext
  // -------------------------------------------------------------------------
  async putStaging(
    stagingPath: string,
    src: Readable,
    expectedBytes: number,
    ctx: AttemptContext
  ): Promise<void> {
    assertCtxPathBinding("putStaging", ctx, stagingPath);
    const { parsed } = await this.resolve(stagingPath);
    const n = parseStagingName(parsed.name);
    if (!n || n.partUuid !== null) {
      throw new StorageError("CONTEXT_MISMATCH", "putStaging target must be the §8.1 object name");
    }
    const dstAbs = await resolveContained(this.requireRoot(), stagingPath);
    await ensureDir(path.dirname(dstAbs));
    await assertSameVolume(this.requireRoot(), dstAbs);
    // §8.0 T3 temp: <key>.<attemptId>.part-<uuid> — canonical UUID grammar.
    const tmpRel = stagingPartTempPath(parsed.businessId, n.storageKey, n.attemptId);
    const tmpAbs = await resolveContained(this.requireRoot(), tmpRel);
    await streamToTempThenRename(tmpAbs, dstAbs, src, expectedBytes);
  }

  // -------------------------------------------------------------------------
  // R2 publishIfAbsent — staging→quarantine, AttemptContext
  // -------------------------------------------------------------------------
  async publishIfAbsent(
    srcPath: string,
    canonicalPath: string,
    ctx: AttemptContext
  ): Promise<PublishResult> {
    assertCtxPathBinding("putStaging", ctx, srcPath); // src must be attempt-bound staging object
    assertCtxPathBinding("publishIfAbsent", ctx, canonicalPath);
    assertTransition("publishIfAbsent", srcPath, canonicalPath);
    const { abs: srcAbs } = await this.resolve(srcPath);
    const { abs: dstAbs } = await this.resolve(canonicalPath);
    await ensureDir(path.dirname(dstAbs));
    await assertSameVolume(this.requireRoot(), dstAbs);
    // src must exist — durable source required (§16.8/§10.3)
    const srcStat = await lstatIfExists(srcAbs);
    if (!srcStat || !srcStat.isFile()) {
      throw new StorageError("NOT_FOUND", "publish source absent");
    }
    try {
      await linkNoOverwrite(srcAbs, dstAbs);
      await fsyncDir(path.dirname(dstAbs));
      return "published";
    } catch (err) {
      if (isStorageError(err) && err.code === "EXISTS") {
        return this.classifyExisting(dstAbs);
      }
      throw err;
    }
  }

  // -------------------------------------------------------------------------
  // R5 promote — quarantine→clean, ScanContext
  // -------------------------------------------------------------------------
  async promote(
    srcPath: string,
    canonicalPath: string,
    ctx: ScanContext
  ): Promise<PromoteResult> {
    // src binding: quarantine/<biz>/<key> matching ctx identity
    const srcParsed = parseStoragePath(srcPath);
    if (srcParsed.namespace !== "quarantine" || srcParsed.businessId !== ctx.businessId) {
      throw new StorageError("CONTEXT_MISMATCH", "promote src must be quarantine/<ctx.biz>/<key>");
    }
    if (srcParsed.name !== ctx.storageKey) {
      throw new StorageError("CONTEXT_MISMATCH", "promote src key ≠ ctx.storageKey");
    }
    assertCtxPathBinding("promote", ctx, canonicalPath);
    assertTransition("promote", srcPath, canonicalPath);
    const { abs: srcAbs } = await this.resolve(srcPath);
    const { abs: dstAbs } = await this.resolve(canonicalPath);
    await ensureDir(path.dirname(dstAbs));
    await assertSameVolume(this.requireRoot(), dstAbs);
    const srcStat = await lstatIfExists(srcAbs);
    if (!srcStat || !srcStat.isFile()) {
      return "missing-source"; // quarantine src absent — §7.2 mapping
    }
    try {
      await linkNoOverwrite(srcAbs, dstAbs);
      await fsyncDir(path.dirname(dstAbs));
      return "promoted";
    } catch (err) {
      if (isStorageError(err) && err.code === "EXISTS") {
        const cls = await this.classifyExisting(dstAbs);
        return cls === "exists-payload"
          ? "exists-payload"
          : cls === "exists-tombstone"
            ? "exists-tombstone"
            : "exists-invalid-marker";
      }
      throw err;
    }
  }

  // -------------------------------------------------------------------------
  // R6/R7 installTombstone — canonical payload→tombstone (atomic replace)
  // -------------------------------------------------------------------------
  async installTombstone(
    canonicalPath: string,
    ctx: ScanContext | ClaimContext
  ): Promise<void> {
    assertCtxPathBinding("installTombstone", ctx, canonicalPath);
    assertTransition("installTombstone", null, canonicalPath);
    const parsed = parseStoragePath(canonicalPath);
    const { abs: dstAbs } = await this.resolve(canonicalPath);
    await ensureDir(path.dirname(dstAbs));
    await assertSameVolume(this.requireRoot(), dstAbs);

    // §8.0 canonical temp name derived from ctx owner identity.
    const tag = ownerKindToTag(ctx.authority === "scan-lease" ? "attachment" : "cleanup");
    const ownerId =
      ctx.authority === "scan-lease"
        ? (ctx as ScanContext).attachmentId
        : (ctx as ClaimContext).cleanupRecordId;
    const tmpRel = tombstoneTempPath(parsed.businessId, ctx.storageKey, tag, ownerId);
    const tmpAbs = await resolveContained(this.requireRoot(), tmpRel);
    await ensureDir(path.dirname(tmpAbs));

    // Write canonical v1 bytes to the §8.0 temp, fsync, atomic rename over
    // the canonical path, fsync dir. Idempotent; never delete-then-create.
    const fh = await fs.open(tmpAbs, "w");
    try {
      await fh.writeFile(TOMBSTONE_V1_BYTES);
      await fh.sync();
    } finally {
      await fh.close();
    }
    try {
      await renameReplace(tmpAbs, dstAbs);
    } catch (err) {
      await fs.unlink(tmpAbs).catch(() => undefined);
      throw err;
    }
    await fsyncDir(path.dirname(dstAbs));
    await fsyncDir(path.dirname(tmpAbs));
  }

  // -------------------------------------------------------------------------
  // R8 deleteStagingPrefix — §8.1.2 boundary, fenced ctx only
  // -------------------------------------------------------------------------
  async deleteStagingPrefix(prefix: string, ctx: ScanContext | ClaimContext): Promise<number> {
    // binding validates: fenced-only, staging ns, §8.1.2 boundary root,
    // businessId+storageKey match. (ClaimContext→record.attemptId equality
    // is additionally enforced by StorageService via the authority row.)
    assertCtxPathBinding("deleteStagingPrefix", ctx, prefix);
    const boundary = parseR8BoundaryPrefix(prefix);
    const bizDirRel = `staging/${boundary.businessId}`;
    const bizDirAbs = await resolveContained(this.requireRoot(), bizDirRel);
    await assertNoSymlinkComponents(this.requireRoot(), bizDirAbs);
    let entries: string[];
    try {
      entries = await fs.readdir(bizDirAbs);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return 0;
      throw mapFsError(err);
    }
    let deleted = 0;
    for (const name of entries) {
      // parse-and-compare — NOT glob (§8.1.2)
      if (!isR8BoundaryName(name, boundary.storageKey, boundary.attemptId)) continue;
      const abs = path.join(bizDirAbs, name);
      const st = await lstatIfExists(abs);
      if (st && st.isFile()) {
        await unlinkIfExists(abs);
        deleted++;
      }
    }
    if (deleted > 0) await fsyncDir(bizDirAbs);
    return deleted;
  }

  // -------------------------------------------------------------------------
  // deleteObject — per §7.4 matrix; canonical ALWAYS rejected (§12.5)
  // -------------------------------------------------------------------------
  async deleteObject(
    targetPath: string,
    ctx: AttemptContext | ScanContext | ClaimContext | TerminalSweepContext
  ): Promise<void> {
    assertCtxPathBinding("deleteObject", ctx, targetPath);
    const { abs } = await this.resolve(targetPath);
    await assertNoSymlinkComponents(this.requireRoot(), abs);
    await unlinkIfExists(abs);
    await fsyncDir(path.dirname(abs));
  }

  // -------------------------------------------------------------------------
  // Read-only ops — no mutation context (§7.2)
  // -------------------------------------------------------------------------
  async exists(targetPath: string): Promise<boolean> {
    const { abs } = await this.resolve(targetPath);
    const st = await lstatIfExists(abs);
    return st !== null;
  }

  async stat(targetPath: string): Promise<StorageStat> {
    const { abs } = await this.resolve(targetPath);
    const st = await lstatIfExists(abs);
    if (!st) return { kind: "absent" };
    if (!st.isFile()) return { kind: "invalid-marker" }; // dir/other = anomaly
    const size = st.size;
    const head = await readHead(abs, Math.min(size, TOMBSTONE_HEAD_BYTES));
    return statFromClassification(classifyTombstoneBytes(head, size), size);
  }

  async readStream(targetPath: string): Promise<Readable> {
    const { abs } = await this.resolve(targetPath);
    const st = await lstatIfExists(abs);
    if (!st) throw new StorageError("NOT_FOUND", "path absent");
    if (!st.isFile()) throw new StorageError("INTERNAL", "not a regular file");
    return createReadStream(abs);
  }

  // -------------------------------------------------------------------------
  // StorageLister — OPTIONAL capability (contract v1.5 §7.5, OD-7)
  //
  // Strictly read-only inspection: NO MutationContext, no durable-row
  // authority, no R-number, NO mutation/deletion authority. Directory-major
  // deterministic ordering; bounded cursor pagination; lstat-only entry
  // inspection — links are reported, never followed; grammar-invalid names
  // are returned flagged, never filtered. Non-snapshot: every entry is a
  // point-in-time hint requiring stat() re-verification before use.
  // -------------------------------------------------------------------------

  /** §7.5 rule 4 — pre-FS validation of namespace/businessId/limit/cursor. */
  private validateListArgs(
    namespace: ListableNamespace,
    businessId: string | null,
    opts?: { cursor?: string; limit?: number }
  ): { limit: number; cursor: ReturnType<typeof decodeListCursor> | null } {
    if (typeof namespace !== "string" || !(NAMESPACES as readonly string[]).includes(namespace)) {
      throw new StorageError("CONTEXT_MISMATCH", "list: unknown namespace");
    }
    if (businessId !== null && (typeof businessId !== "string" || !CUID_RE.test(businessId))) {
      throw new StorageError("CONTEXT_MISMATCH", "list: businessId fails cuid grammar");
    }
    const limit = opts?.limit ?? LIST_DEFAULT_LIMIT;
    if (!Number.isInteger(limit) || limit < 1 || limit > LIST_MAX_LIMIT) {
      throw new StorageError("CONTEXT_MISMATCH", `list: limit must be 1..${LIST_MAX_LIMIT}`);
    }
    const cursor =
      opts?.cursor === undefined ? null : decodeListCursor(opts.cursor, namespace, businessId);
    return { limit, cursor };
  }

  /**
   * Enumerate `<ns>/<biz>/` (or every cuid business dir when biz === null).
   * Ordering: business directories sorted ascending; entries name-sorted
   * within each directory (directory-major). Cursor resumes at
   * (dir, last) — names sort strictly greater than `last`.
   */
  async list(
    namespace: ListableNamespace,
    businessId: string | null,
    opts?: { cursor?: string; limit?: number }
  ): Promise<StorageListPage> {
    const { limit, cursor } = this.validateListArgs(namespace, businessId, opts);
    const root = this.requireRoot();

    // Containment + symlink-component protection on the namespace dir.
    const nsRel = namespace;
    const nsAbs = await resolveContained(root, nsRel);
    await assertNoSymlinkComponents(root, nsAbs);

    // Business directory set: scoped = [biz]; all-businesses = sorted cuid dirs.
    let dirs: string[];
    if (businessId !== null) {
      dirs = [businessId];
    } else {
      let nsEntries: string[];
      try {
        nsEntries = await fs.readdir(nsAbs);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOENT") return { entries: [], nextCursor: null };
        throw mapFsError(err);
      }
      // Only cuid-named dirs are contract business directories; anything
      // else cannot contain §8.1-grammar objects and is not enumerated.
      dirs = nsEntries.filter((d) => CUID_RE.test(d)).sort();
    }

    // Resume position (directory-major ordering, §7.5 rule 3/6):
    //  - cursor.dir present → resume inside it, names > cursor.last
    //  - cursor.dir vanished between pages → resume at the first directory
    //    sorting AFTER it (never restart — that would duplicate entries)
    //  - cursor.dir sorts past all remaining dirs → nothing left
    let startIdx = 0;
    let resumeDir: string | null = null;
    let resumeLast = "";
    if (cursor) {
      const idx = dirs.indexOf(cursor.dir);
      if (idx >= 0) {
        startIdx = idx;
        resumeDir = cursor.dir;
        resumeLast = cursor.last;
      } else {
        const next = dirs.findIndex((d) => d > cursor.dir);
        startIdx = next >= 0 ? next : dirs.length;
      }
    }
    const effectiveDirs = dirs.slice(startIdx);

    const entries: StorageListingEntry[] = [];
    let lastDir = "";
    let lastName = "";
    let exhausted = true;

    outer: for (const dir of effectiveDirs) {
      const dirAbs = await resolveContained(root, `${namespace}/${dir}`);
      await assertNoSymlinkComponents(root, dirAbs);
      let names: string[];
      try {
        names = await fs.readdir(dirAbs);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOENT") continue; // §7.5 rule 8 — ENOENT = empty dir
        throw mapFsError(err);
      }
      names.sort();
      const floor = dir === resumeDir ? resumeLast : "";
      for (const name of names) {
        if (name <= floor) continue; // strictly-greater resume anchor
        const st = await lstatIfExists(path.join(dirAbs, name));
        if (!st) continue; // vanished mid-enumeration — non-snapshot, skip
        const kind: StorageListingEntry["kind"] = st.isFile()
          ? "file"
          : st.isSymbolicLink()
            ? "symlink"
            : "other";
        entries.push({ name, kind, grammarValid: isGrammarValidName(namespace, name) });
        lastDir = dir;
        lastName = name;
        if (entries.length >= limit) {
          exhausted = false;
          break outer;
        }
      }
    }

    if (entries.length === 0) {
      return { entries: [], nextCursor: null };
    }
    if (exhausted) {
      return { entries, nextCursor: null };
    }
    // Page full — continuation resumes strictly after (lastDir, lastName).
    return {
      entries,
      nextCursor: encodeListCursor({
        namespace,
        businessId,
        dir: lastDir,
        last: lastName,
      }),
    };
  }

  // -------------------------------------------------------------------------
  // internals
  // -------------------------------------------------------------------------

  /** Map an occupied canonical destination to a PublishResult/PromoteResult class. */
  private async classifyExisting(abs: string): Promise<
    "exists-payload" | "exists-tombstone" | "exists-invalid-marker"
  > {
    const st = await lstatIfExists(abs);
    if (!st || !st.isFile()) return "exists-invalid-marker";
    const head = await readHead(abs, Math.min(st.size, TOMBSTONE_HEAD_BYTES));
    const cls = classifyTombstoneBytes(head, st.size);
    if (cls === "payload") return "exists-payload";
    if (cls === "invalid-marker") return "exists-invalid-marker";
    return "exists-tombstone";
  }
}

// Re-export path helpers used by callers/tests through the provider module.
export {
  cleanPath,
  quarantinePath,
  stagingObjectPath,
  tombstoneTempPath,
};
export type { MutationContext };
