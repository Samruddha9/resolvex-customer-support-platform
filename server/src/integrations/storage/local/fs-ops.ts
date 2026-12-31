/**
 * Stage 6D.3 — local filesystem primitives (contract §8.2/§8.3/§8.4/§19).
 *
 * - Atomic create-if-absent via hard link(2) — EEXIST classified by caller.
 * - Atomic replace via rename(2) within the same directory.
 * - File fsync before rename-into-place; dir fsync after namespace mutations
 *   (dir fsync is best-effort on Windows — see fsyncDir notes).
 * - Per-component lstat symlink walk (symlinks only; junctions/mount-points
 *   are the documented NR-2/ST-17 residual — NOT portable-Node-detectable).
 * - Same-volume enforcement via stat.dev comparison.
 */

import { execFileSync } from "node:child_process";
import { createWriteStream } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { StorageError, mapFsError } from "../errors";

// ---------------------------------------------------------------------------
// Bootstrap (§19): root validation + namespace layout
// ---------------------------------------------------------------------------

const NAMESPACE_DIRS = ["tmp", "staging", "quarantine", "clean"] as const;

function isUncOrDevicePath(p: string): boolean {
  return p.startsWith("\\\\") || p.startsWith("//") || /^[A-Za-z]:[\\/]{2}/.test(p);
}

/**
 * Validate + create the storage root. Returns the REALPATH'd root.
 * Rejects: relative paths, UNC/device paths, drive-relative paths.
 * Creates the four namespace dirs with 0700 and write-probes the root.
 */
export async function bootstrapStorageRoot(rootInput: string): Promise<string> {
  if (!path.isAbsolute(rootInput)) {
    throw new StorageError("PERMISSION", "STORAGE_LOCAL_ROOT must be absolute");
  }
  if (isUncOrDevicePath(rootInput)) {
    throw new StorageError("PERMISSION", "UNC/device paths are not permitted");
  }
  const resolved = path.resolve(rootInput);
  await fs.mkdir(resolved, { recursive: true, mode: 0o700 });
  const realRoot = await fs.realpath(resolved);
  for (const ns of NAMESPACE_DIRS) {
    const dir = path.join(realRoot, ns);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await assertNoSymlinkComponents(realRoot, dir);
  }
  // Write probe — create+fsync+remove a probe file in the root.
  const probe = path.join(realRoot, `.probe-${process.pid}-${Date.now()}`);
  const fh = await fs.open(probe, "w");
  try {
    await fh.writeFile("probe");
    await fh.sync();
  } finally {
    await fh.close();
  }
  await fs.unlink(probe);
  await fsyncDir(realRoot);
  if (process.platform === "win32") {
    await assertWindowsNtfs(realRoot);
  }
  return realRoot;
}

/**
 * Windows NTFS check (§8.4/§19). Best-effort via PowerShell Get-Volume —
 * fsutil requires elevation. Undetectable ⇒ fail closed (PERMISSION) on
 * win32 because OI-19-D5 restricts Windows support to verified NTFS.
 * POSIX filesystems are governed by the separate platform conformance class.
 */
async function assertWindowsNtfs(realRoot: string): Promise<void> {
  const parsed = path.parse(realRoot);
  const drive = (parsed.root.match(/^([A-Za-z]:)/) ?? [])[1];
  if (!drive) {
    throw new StorageError("PERMISSION", "cannot determine volume for NTFS check");
  }
  let fsType = "";
  try {
    const out = execFileSync(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `(Get-Volume -DriveLetter ${drive[0]!.toUpperCase()}).FileSystemType`,
      ],
      { encoding: "utf8", timeout: 20000, stdio: ["ignore", "pipe", "ignore"] }
    );
    fsType = out.trim();
  } catch {
    fsType = "";
  }
  if (fsType.toUpperCase() !== "NTFS") {
    throw new StorageError(
      "PROVIDER_UNSUPPORTED",
      `Windows storage requires verified NTFS (detected: ${fsType || "unknown"})`
    );
  }
}

// ---------------------------------------------------------------------------
// Containment + symlink walk (§8.3/§8.4)
// ---------------------------------------------------------------------------

/**
 * Resolve a root-relative contract path to an absolute path INSIDE realRoot.
 * - grammar already validated by keys.ts (callers MUST parse first)
 * - every existing path component from realRoot down is lstat'd;
 *   any symlink ⇒ PERMISSION (symlink detection only — NR-2 residual)
 * - resolved path must remain strictly inside realRoot
 */
export async function resolveContained(
  realRoot: string,
  relPath: string
): Promise<string> {
  const abs = path.resolve(realRoot, ...relPath.split("/"));
  const rootWithSep = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
  if (abs !== realRoot && !abs.startsWith(rootWithSep)) {
    throw new StorageError("PERMISSION", "path escapes storage root");
  }
  await assertNoSymlinkComponents(realRoot, abs);
  return abs;
}

/**
 * lstat every EXISTING component between realRoot and target (inclusive of
 * target's parent chain). Refuse on any symbolic link. Non-existent tail
 * components are permitted (they will be created).
 */
export async function assertNoSymlinkComponents(
  realRoot: string,
  absPath: string
): Promise<void> {
  const rel = path.relative(realRoot, absPath);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new StorageError("PERMISSION", "path escapes storage root");
  }
  const segs = rel.split(path.sep).filter((s) => s.length > 0);
  let cur = realRoot;
  for (const seg of segs) {
    cur = path.join(cur, seg);
    let st;
    try {
      st = await fs.lstat(cur);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return; // tail doesn't exist yet — stop walking
      throw mapFsError(err);
    }
    if (st.isSymbolicLink()) {
      throw new StorageError("PERMISSION", "symlink component refused");
    }
  }
}

// ---------------------------------------------------------------------------
// Same-volume enforcement (§8.2)
// ---------------------------------------------------------------------------

/** stat.dev must match the root's — hardlinks/renames are same-fs only. */
export async function assertSameVolume(realRoot: string, absPath: string): Promise<void> {
  const parent = path.dirname(absPath);
  let rootDev: number;
  let parentDev: number;
  try {
    rootDev = (await fs.stat(realRoot)).dev;
    parentDev = (await fs.stat(parent)).dev;
  } catch (err) {
    throw mapFsError(err);
  }
  if (rootDev !== parentDev) {
    throw new StorageError("VOLUME", "cross-volume operation rejected (EXDEV policy)");
  }
}

// ---------------------------------------------------------------------------
// Atomic primitives (§8.2)
// ---------------------------------------------------------------------------

/** fsync a file handle's contents. */
export async function fsyncFileHandle(handle: fs.FileHandle): Promise<void> {
  await handle.sync();
}

/**
 * fsync a directory after namespace mutations.
 * Windows does not support directory fsync through libuv — best-effort:
 * attempt, ignore EINVAL/ENOTSUP/EACCES on win32, propagate elsewhere.
 * (Honest platform note: ST-17 PLATFORM gate covers Windows durability.)
 */
export async function fsyncDir(dir: string): Promise<void> {
  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(dir, "r");
    await handle.sync();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (process.platform === "win32" && (code === "EINVAL" || code === "ENOTSUP" || code === "EACCES" || code === "EPERM" || code === "UNKNOWN")) {
      return; // best-effort on Windows
    }
    if (code === "EINVAL" || code === "ENOTSUP") return; // fs doesn't support dir fsync
    throw mapFsError(err);
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/**
 * Atomic create-if-absent: hard link src→dst.
 * Returns "linked" on success; throws StorageError("EXISTS") on EEXIST —
 * the caller classifies the occupant via stat (§7.2 per-state behavior).
 * src is NEVER unlinked by this primitive.
 */
export async function linkNoOverwrite(srcAbs: string, dstAbs: string): Promise<"linked"> {
  try {
    await fs.link(srcAbs, dstAbs);
    return "linked";
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EEXIST") {
      throw new StorageError("EXISTS", "destination already exists");
    }
    if (code === "EXDEV") {
      throw new StorageError("VOLUME", "cross-volume link rejected");
    }
    throw mapFsError(err);
  }
}

/**
 * Atomic same-directory rename (replace semantics for tombstone install).
 * Windows can transiently return EPERM/EACCES/EBUSY when AV/indexer briefly
 * holds a handle on src or dst — bounded retry preserves atomicity (each
 * attempt is still a single atomic rename; we never fall back to
 * delete-then-create).
 */
export async function renameReplace(tmpAbs: string, dstAbs: string): Promise<void> {
  const maxAttempts = 5;
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(tmpAbs, dstAbs);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "EXDEV") {
        throw new StorageError("VOLUME", "cross-volume rename rejected");
      }
      const transient =
        code === "EPERM" || code === "EACCES" || code === "EBUSY";
      if (transient && attempt < maxAttempts - 1) {
        await new Promise((r) => setTimeout(r, 25 * (attempt + 1)));
        continue;
      }
      throw mapFsError(err);
    }
  }
}

/**
 * Stream `src` (Readable) to `tmpAbs`, enforcing expectedBytes as a hard
 * cap, fsync, then atomic rename `tmpAbs → dstAbs` (same directory).
 * On any failure `tmpAbs` is removed — no partial visible object exists
 * at either path. `tmpAbs` MUST already conform to the contract temp
 * grammar for the operation (e.g., §8.0 T3 `.part-<uuid>`).
 * Returns bytes written.
 */
export async function streamToTempThenRename(
  tmpAbs: string,
  dstAbs: string,
  src: NodeJS.ReadableStream,
  expectedBytes: number
): Promise<number> {
  let written = 0;
  const out = createWriteStream(tmpAbs, { flags: "wx" });
  try {
    for await (const chunk of src as AsyncIterable<Buffer>) {
      written += chunk.length;
      if (written > expectedBytes) {
        (src as NodeJS.ReadableStream & { destroy?: () => void }).destroy?.();
        out.destroy();
        throw new StorageError("INTERNAL", `stream exceeded expectedBytes (${expectedBytes})`);
      }
      if (!out.write(chunk)) {
        await new Promise<void>((resolve) => out.once("drain", resolve));
      }
    }
    await new Promise<void>((resolve, reject) => {
      out.end((err?: Error | null) => (err ? reject(err) : resolve()));
    });
    const fh = await fs.open(tmpAbs, "r+");
    try {
      await fh.sync();
    } finally {
      await fh.close();
    }
    await fs.rename(tmpAbs, dstAbs);
    await fsyncDir(path.dirname(dstAbs));
    return written;
  } catch (err) {
    if (err instanceof StorageError) throw err;
    throw mapFsError(err);
  } finally {
    // Close the writer BEFORE unlinking — on Windows an open handle makes
    // unlink fail, which would leave .part- residue after a failed write.
    await new Promise<void>((resolve) => out.close(() => resolve()));
    await fs.unlink(tmpAbs).catch(() => undefined);
  }
}

/** Write a Buffer to `dstAbs` via fsync'd temp + atomic rename. */
export async function writeFileAtomic(dstAbs: string, data: Buffer): Promise<void> {
  const dir = path.dirname(dstAbs);
  const tmpAbs = path.join(dir, `.${path.basename(dstAbs)}.tmp-${process.pid}-${Date.now()}`);
  const fh = await fs.open(tmpAbs, "w");
  try {
    await fh.writeFile(data);
    await fh.sync();
  } finally {
    await fh.close();
  }
  await renameReplace(tmpAbs, dstAbs);
  await fsyncDir(dir);
}

/** Unlink if present; ENOENT is success (idempotent delete). */
export async function unlinkIfExists(abs: string): Promise<void> {
  try {
    await fs.unlink(abs);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return;
    throw mapFsError(err);
  }
}

/** Stat → lstat-based kind probe used by the classifier. */
export async function lstatIfExists(abs: string) {
  try {
    return await fs.lstat(abs);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    throw mapFsError(err);
  }
}

/** Read up to `n` leading bytes of a file. */
export async function readHead(abs: string, n: number): Promise<Buffer> {
  const fh = await fs.open(abs, "r");
  try {
    const buf = Buffer.alloc(n);
    const { bytesRead } = await fh.read(buf, 0, n, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

/** Ensure a directory exists (for staging/tmp parents created lazily). */
export async function ensureDir(abs: string): Promise<void> {
  await fs.mkdir(abs, { recursive: true, mode: 0o700 });
}
