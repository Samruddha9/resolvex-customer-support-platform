/**
 * Stage 6D.3 v1.5 §7.5 — StorageLister cursor grammar.
 *
 * Opaque to callers; structured internally. Encodes the directory-major
 * continuation position: { ns, biz, dir, last } where
 *   ns   — namespace the page belongs to (scope binding)
 *   biz  — requested businessId scope (null = all-businesses mode)
 *   dir  — the business directory the cursor resumes inside
 *          (== biz for scoped mode; a cuid dir name for all-businesses)
 *   last — last returned name inside dir; "" = start of dir
 *
 * A cursor is FOREIGN (rejected) when its embedded scope does not exactly
 * match the request's (namespace, businessId) — cross-scope replay is
 * impossible. Malformed input ⇒ CONTEXT_MISMATCH before any FS access.
 */

import { StorageError } from "./errors";
import { CUID_RE, NAMESPACES } from "./keys";
import type { ListableNamespace } from "./types";

const CURSOR_PREFIX = "rxsl1.";
const CURSOR_VERSION = 1;
/** §7.5 rule 3 — last is "" (dir start) or a single path-component name. */
const MAX_LAST_LEN = 255;

export interface ParsedListCursor {
  namespace: ListableNamespace;
  /** Requested scope: null = all-businesses. */
  businessId: string | null;
  /** Directory (businessId value) the cursor resumes inside. */
  dir: string;
  /** Last returned name in dir; "" = first entry of dir. */
  last: string;
}

function reject(reason: string): never {
  throw new StorageError("CONTEXT_MISMATCH", `invalid list cursor: ${reason}`);
}

/** Encode a continuation position. Internal use — provider only. */
export function encodeListCursor(c: ParsedListCursor): string {
  const payload = JSON.stringify({
    v: CURSOR_VERSION,
    ns: c.namespace,
    biz: c.businessId,
    dir: c.dir,
    last: c.last,
  });
  return CURSOR_PREFIX + Buffer.from(payload, "utf8").toString("base64url");
}

/**
 * Decode + validate a cursor against the request scope.
 * `businessId` is the REQUEST's businessId (null for all-businesses).
 * Throws CONTEXT_MISMATCH on malformed input or scope mismatch.
 */
export function decodeListCursor(
  cursor: string,
  namespace: ListableNamespace,
  businessId: string | null
): ParsedListCursor {
  if (typeof cursor !== "string" || !cursor.startsWith(CURSOR_PREFIX)) {
    reject("bad prefix");
  }
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(cursor.slice(CURSOR_PREFIX.length), "base64url").toString("utf8"));
  } catch {
    reject("undecodable payload");
  }
  const o = raw as Record<string, unknown>;
  if (o.v !== CURSOR_VERSION) reject("unsupported version");
  if (typeof o.ns !== "string" || !(NAMESPACES as readonly string[]).includes(o.ns)) {
    reject("unknown namespace");
  }
  if (o.ns !== namespace) reject("namespace scope mismatch");
  // Scope binding: cursor's biz must equal the request's businessId exactly
  // (null ↔ null; string ↔ identical string). Foreign-scope replay denied.
  if (o.biz !== businessId) reject("business scope mismatch");
  if (typeof o.dir !== "string" || !CUID_RE.test(o.dir)) reject("bad directory");
  if (businessId !== null && o.dir !== businessId) reject("directory scope mismatch");
  if (typeof o.last !== "string" || o.last.length > MAX_LAST_LEN || o.last.includes("/")) {
    reject("bad last-name anchor");
  }
  return {
    namespace,
    businessId,
    dir: o.dir,
    last: o.last,
  };
}
