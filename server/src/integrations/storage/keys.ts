/**
 * Stage 6D.3 — storage keys, canonical path grammar, namespace policy.
 * Contract §8.0/§8.1/§8.1.2/§8.3/§9/§10.4.
 *
 * ALL paths here are ROOT-RELATIVE, `/`-separated. The provider resolves
 * them under the bootstrapped root after containment checks.
 */

import { randomBytes, randomUUID } from "node:crypto";
import { StorageError } from "./errors";
import type { MutationContext } from "./types";

// ---------------------------------------------------------------------------
// Component grammars (§8.1) — all enforced pre-FS
// ---------------------------------------------------------------------------

/** Prisma cuid — verified shape. */
export const CUID_RE = /^c[a-z0-9]{20,32}$/;
/** §9 — lowercase hex, case-alias impossible on NTFS. */
export const STORAGE_KEY_RE = /^[0-9a-f]{48}$/;
/** Canonical UUID (§8.0). */
export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const NAMESPACES = ["tmp", "staging", "quarantine", "clean"] as const;
export type StorageNamespace = (typeof NAMESPACES)[number];

const TOMBSTONE_TAGS = ["att", "cln"] as const;
export type TombstoneTag = (typeof TOMBSTONE_TAGS)[number];

// ---------------------------------------------------------------------------
// §9 key generation
// ---------------------------------------------------------------------------

/** crypto.randomBytes(24).hex = exactly 48 lowercase hex chars (192-bit). */
export function generateStorageKey(): string {
  return randomBytes(24).toString("hex");
}

// ---------------------------------------------------------------------------
// Path builders (canonical forms — the ONLY way contract code creates paths)
// ---------------------------------------------------------------------------

export function stagingObjectPath(
  businessId: string,
  storageKey: string,
  attemptId: string
): string {
  return `staging/${businessId}/${storageKey}.${attemptId}`;
}

export function stagingPartTempPath(
  businessId: string,
  storageKey: string,
  attemptId: string
): string {
  return `${stagingObjectPath(businessId, storageKey, attemptId)}.part-${randomUUID()}`;
}

export function quarantinePath(businessId: string, storageKey: string): string {
  return `quarantine/${businessId}/${storageKey}`;
}

export function cleanPath(businessId: string, storageKey: string): string {
  return `clean/${businessId}/${storageKey}`;
}

/** §8.0 canonical tmp tombstone-temp form — tag att|cln, ownerId cuid. */
export function tombstoneTempPath(
  businessId: string,
  storageKey: string,
  tag: TombstoneTag,
  ownerId: string
): string {
  return `tmp/${businessId}/${storageKey}.tomb-${tag}-${ownerId}-${randomUUID()}`;
}

// ---------------------------------------------------------------------------
// Path parsing / validation
// ---------------------------------------------------------------------------

export interface ParsedStoragePath {
  namespace: StorageNamespace;
  businessId: string;
  /** Final path component, verbatim. */
  name: string;
}

function rejectPath(reason: string): never {
  throw new StorageError("CONTEXT_MISMATCH", `invalid storage path: ${reason}`);
}

function assertComponent(name: string, re: RegExp, what: string): void {
  if (!re.test(name)) rejectPath(`${what} fails grammar`);
}

/**
 * Parse + validate a root-relative storage path. Rejects traversal,
 * separators-in-components, non-grammar components, and non-contract
 * namespaces BEFORE any filesystem access.
 */
export function parseStoragePath(input: string): ParsedStoragePath {
  if (typeof input !== "string" || input.length === 0) rejectPath("empty");
  if (input.includes("\\")) rejectPath("backslash separator");
  if (input.includes("%")) rejectPath("percent encoding");
  if (input.includes(":")) rejectPath("colon/ADS/drive");
  if (input.startsWith("/") || /^[A-Za-z]:/.test(input)) rejectPath("absolute path");
  const segs = input.split("/");
  if (segs.length !== 3) rejectPath("must be <ns>/<businessId>/<name>");
  if (segs.some((s) => s === "" || s === "." || s === "..")) rejectPath("dot/empty segment");
  const [ns, businessId, name] = segs as [string, string, string];
  if (!(NAMESPACES as readonly string[]).includes(ns)) rejectPath("unknown namespace");
  assertComponent(businessId, CUID_RE, "businessId");
  if (name.includes("/")) rejectPath("nested name");
  // §8.1 per-namespace name grammar — enforced at parse time so no caller
  // can smuggle a non-grammar final component to the filesystem layer.
  const n = ns as StorageNamespace;
  const nameOk =
    n === "staging"
      ? parseStagingName(name) !== null
      : n === "tmp"
        ? parseTmpTombstoneName(name) !== null
        : isCanonicalObjectName(name);
  if (!nameOk) rejectPath("name fails §8.1 grammar");
  return { namespace: n, businessId, name };
}

// -- per-namespace name grammars ------------------------------------------------

const STAGING_NAME_RE =
  /^([0-9a-f]{48})\.(c[a-z0-9]{20,32})(\.part-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))?$/;
const CANONICAL_NAME_RE = /^[0-9a-f]{48}$/;
const TMP_TOMBSTONE_RE =
  /^([0-9a-f]{48})\.tomb-(att|cln)-(c[a-z0-9]{20,32})-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export interface ParsedStagingName {
  storageKey: string;
  attemptId: string;
  partUuid: string | null; // non-null ⇒ .part-<uuid> temp (T3)
}

export function parseStagingName(name: string): ParsedStagingName | null {
  const m = STAGING_NAME_RE.exec(name);
  if (!m) return null;
  return { storageKey: m[1]!, attemptId: m[2]!, partUuid: m[4] ?? null };
}

export interface ParsedTmpTombstoneName {
  storageKey: string;
  tag: TombstoneTag;
  ownerId: string;
  uuid: string;
}

export function parseTmpTombstoneName(name: string): ParsedTmpTombstoneName | null {
  const m = TMP_TOMBSTONE_RE.exec(name);
  if (!m) return null;
  return {
    storageKey: m[1]!,
    tag: m[2] as TombstoneTag,
    ownerId: m[3]!,
    uuid: m[4]!,
  };
}

/** Validate a canonical quarantine/clean object name. */
export function isCanonicalObjectName(name: string): boolean {
  return CANONICAL_NAME_RE.test(name);
}

// ---------------------------------------------------------------------------
// §8.0 ownerKind ↔ path-tag mapping (both directions, normative)
// ---------------------------------------------------------------------------

export function ownerKindToTag(ownerKind: "attachment" | "cleanup"): TombstoneTag {
  return ownerKind === "attachment" ? "att" : "cln";
}

export function tagToOwnerKind(tag: TombstoneTag): "attachment" | "cleanup" {
  return tag === "att" ? "attachment" : "cleanup";
}

// ---------------------------------------------------------------------------
// §8.1.2 R8 attempt-scoped deletion boundary (normative)
// ---------------------------------------------------------------------------

/**
 * The ONLY names R8 may delete under `staging/<biz>/<key>.<attemptId>`:
 *   1. `<key>.<attemptId>`               (completed staging object)
 *   2. `<key>.<attemptId>.part-<uuid>`   (in-flight write temps)
 * Implemented as parse-and-compare of the final component — NOT globbing.
 */
export function isR8BoundaryName(
  name: string,
  storageKey: string,
  attemptId: string
): boolean {
  const parsed = parseStagingName(name);
  if (!parsed) return false;
  if (parsed.storageKey !== storageKey || parsed.attemptId !== attemptId) return false;
  // Both forms permitted: exact object (partUuid null) and .part- temps.
  return true;
}

/**
 * Validate that `prefix` resolves to the §8.1.2 boundary root
 * `staging/<biz>/<key>.<attemptId>` and return its components.
 * Rejects broader/narrower/foreign prefixes pre-FS.
 */
export function parseR8BoundaryPrefix(prefix: string): {
  businessId: string;
  storageKey: string;
  attemptId: string;
} {
  const p = parseStoragePath(prefix);
  if (p.namespace !== "staging") {
    throw new StorageError("CONTEXT_MISMATCH", "R8 prefix must be staging namespace");
  }
  const parsed = parseStagingName(p.name);
  if (!parsed || parsed.partUuid !== null) {
    throw new StorageError(
      "CONTEXT_MISMATCH",
      "R8 prefix must be staging/<biz>/<key>.<attemptId> boundary root"
    );
  }
  return { businessId: p.businessId, storageKey: parsed.storageKey, attemptId: parsed.attemptId };
}

// ---------------------------------------------------------------------------
// §10.4 D64 namespace transition whitelist
// ---------------------------------------------------------------------------

export type TransitionOp = "publishIfAbsent" | "promote" | "installTombstone";

/**
 * Enforce the D64 transition whitelist at path level.
 * ALLOWED: staging→quarantine (R2), quarantine→clean (R5), *→canonical
 * tombstone (R6/R7 — canonicalPath may be quarantine OR clean),
 * staging/tmp→absent (deletes handled separately).
 */
export function assertTransition(
  op: TransitionOp,
  srcPath: string | null,
  dstPath: string
): void {
  const dst = parseStoragePath(dstPath);
  if (op === "publishIfAbsent") {
    const src = parseStoragePath(srcPath!);
    if (src.namespace !== "staging" || dst.namespace !== "quarantine") {
      throw new StorageError("CONTEXT_MISMATCH", "publishIfAbsent: staging→quarantine only");
    }
    if (src.businessId !== dst.businessId || src.name.split(".")[0] !== dst.name) {
      throw new StorageError("CONTEXT_MISMATCH", "publish src/dst key mismatch");
    }
    if (!isCanonicalObjectName(dst.name)) rejectPath("quarantine name not canonical key");
    return;
  }
  if (op === "promote") {
    const src = parseStoragePath(srcPath!);
    if (src.namespace !== "quarantine" || dst.namespace !== "clean") {
      throw new StorageError("CONTEXT_MISMATCH", "promote: quarantine→clean only");
    }
    if (!isCanonicalObjectName(src.name) || !isCanonicalObjectName(dst.name)) {
      rejectPath("canonical name not canonical key");
    }
    if (src.name !== dst.name || src.businessId !== dst.businessId) {
      throw new StorageError("CONTEXT_MISMATCH", "promote src/dst key mismatch");
    }
    return;
  }
  // installTombstone — dst is canonical (quarantine or clean), same key.
  if (dst.namespace !== "quarantine" && dst.namespace !== "clean") {
    throw new StorageError("CONTEXT_MISMATCH", "installTombstone: canonical dst only");
  }
  if (!isCanonicalObjectName(dst.name)) rejectPath("tombstone target name not canonical key");
}

// ---------------------------------------------------------------------------
// §7.2/§7.4 context ↔ path binding (structural — provider-enforceable)
// ---------------------------------------------------------------------------

function ctxMismatch(reason: string): never {
  throw new StorageError("CONTEXT_MISMATCH", reason);
}

/**
 * Structural context↔path binding enforced by BOTH service and provider.
 * Durable-row authority (tokens, status, leases, B2 five-case) is the
 * service's job via AuthorityResolver — this function only binds the
 * context's declared identity fields to the path grammar.
 */
export function assertCtxPathBinding(
  op:
    | "putStaging"
    | "publishIfAbsent"
    | "promote"
    | "installTombstone"
    | "deleteStagingPrefix"
    | "deleteObject",
  ctx: MutationContext,
  path: string
): void {
  const p = parseStoragePath(path);
  if (ctx.businessId !== p.businessId) ctxMismatch("businessId mismatch");

  switch (op) {
    case "putStaging": {
      if (ctx.authority !== "upload-attempt") ctxMismatch("putStaging requires AttemptContext");
      if (p.namespace !== "staging") ctxMismatch("putStaging target must be staging/");
      const n = parseStagingName(p.name);
      if (!n) ctxMismatch("staging name fails §8.1 grammar");
      if (n!.attemptId !== (ctx as { attemptId: string }).attemptId)
        ctxMismatch("attemptId not bound to path");
      if (n!.storageKey !== ctx.storageKey) ctxMismatch("storageKey not bound to path");
      if (n!.partUuid !== null)
        ctxMismatch("putStaging final path must not be a .part- temp");
      return;
    }
    case "publishIfAbsent": {
      if (ctx.authority !== "upload-attempt")
        ctxMismatch("publishIfAbsent requires AttemptContext");
      if (p.namespace !== "quarantine") ctxMismatch("publish dst must be quarantine/");
      if (p.name !== ctx.storageKey) ctxMismatch("canonical name must equal storageKey");
      return;
    }
    case "promote": {
      if (ctx.authority !== "scan-lease") ctxMismatch("promote requires ScanContext");
      if (p.namespace !== "clean") ctxMismatch("promote dst must be clean/");
      if (p.name !== ctx.storageKey) ctxMismatch("canonical name must equal storageKey");
      return;
    }
    case "installTombstone": {
      if (ctx.authority !== "scan-lease" && ctx.authority !== "cleanup-claim")
        ctxMismatch("installTombstone requires ScanContext|ClaimContext");
      if (p.namespace !== "quarantine" && p.namespace !== "clean")
        ctxMismatch("installTombstone target must be canonical");
      if (p.name !== ctx.storageKey) ctxMismatch("tombstone target must equal storageKey");
      return;
    }
    case "deleteStagingPrefix": {
      // TerminalSweepContext NEVER accepted (§7.2/§8.1.2).
      if (ctx.authority === "terminal-owner")
        ctxMismatch("TerminalSweepContext cannot delete staging prefix");
      if (ctx.authority !== "scan-lease" && ctx.authority !== "cleanup-claim")
        ctxMismatch("deleteStagingPrefix requires ScanContext|ClaimContext");
      if (p.namespace !== "staging") ctxMismatch("deleteStagingPrefix must be staging/");
      const b = parseR8BoundaryPrefix(path);
      if (b.businessId !== ctx.businessId) ctxMismatch("prefix businessId mismatch");
      if (b.storageKey !== ctx.storageKey) ctxMismatch("prefix storageKey mismatch");
      return;
    }
    case "deleteObject": {
      if (p.namespace === "quarantine" || p.namespace === "clean")
        ctxMismatch("canonical paths are never deletable (§12.5)");
      if (ctx.authority === "terminal-owner") {
        // §8.0 T1/T2 tmp grammar + ownerKind↔tag + ownerId binding (B3).
        if (p.namespace !== "tmp") ctxMismatch("terminal-owner may only delete tmp/ objects");
        const t = parseTmpTombstoneName(p.name);
        if (!t) ctxMismatch("tmp object does not match §8.0 tomb-temp grammar");
        const c = ctx as { ownerKind: "attachment" | "cleanup"; ownerId: string };
        if (ownerKindToTag(c.ownerKind) !== t!.tag)
          ctxMismatch("ownerKind↔path-tag mismatch");
        if (t!.ownerId !== c.ownerId) ctxMismatch("embedded ownerId ≠ ctx.ownerId");
        if (t!.storageKey !== ctx.storageKey) ctxMismatch("tmp storageKey mismatch");
        return;
      }
      if (p.namespace === "tmp") {
        const t = parseTmpTombstoneName(p.name);
        if (!t) ctxMismatch("tmp object does not match §8.0 tomb-temp grammar");
        if (t!.storageKey !== ctx.storageKey) ctxMismatch("tmp storageKey mismatch");
        // Fenced ctx must own the temp: att↔ScanContext.attachmentId,
        // cln↔ClaimContext.cleanupRecordId.
        if (t!.tag === "att") {
          if (ctx.authority !== "scan-lease") ctxMismatch("att temp requires ScanContext");
          if ((ctx as { attachmentId: string }).attachmentId !== t!.ownerId)
            ctxMismatch("att temp ownerId ≠ attachmentId");
        } else {
          if (ctx.authority !== "cleanup-claim") ctxMismatch("cln temp requires ClaimContext");
          if ((ctx as { cleanupRecordId: string }).cleanupRecordId !== t!.ownerId)
            ctxMismatch("cln temp ownerId ≠ cleanupRecordId");
        }
        return;
      }
      // staging/
      if (p.namespace !== "staging") ctxMismatch("deleteObject: staging or tmp only");
      const n = parseStagingName(p.name);
      if (!n) ctxMismatch("staging name fails §8.1 grammar");
      if (n!.storageKey !== ctx.storageKey) ctxMismatch("staging storageKey mismatch");
      if (ctx.authority === "upload-attempt") {
        if (n!.attemptId !== (ctx as { attemptId: string }).attemptId)
          ctxMismatch("attemptId not bound to staging path");
      }
      // Scan/Claim staging deletes: service binds attemptId to authority row.
      return;
    }
  }
}
