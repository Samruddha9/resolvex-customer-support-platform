/**
 * Stage 6D.3 — provider-neutral storage types (contract §7.2, §7.3).
 * COMPLETE normative context definitions. No optional authority fields.
 *
 * Paths handled by the provider/service are ROOT-RELATIVE, `/`-separated:
 *   staging/<businessId>/<storageKey>.<attemptId>[.part-<uuid>]
 *   quarantine/<businessId>/<storageKey>
 *   clean/<businessId>/<storageKey>
 *   tmp/<businessId>/<storageKey>.tomb-<tag>-<ownerId>-<uuid>
 */

import type { Readable } from "node:stream";

// ---------------------------------------------------------------------------
// Identity and fencing primitives (§7.2)
// ---------------------------------------------------------------------------

export interface StorageIdentity {
  /** REQUIRED — tenant scope; MUST equal durable row's businessId. */
  businessId: string;
  /** REQUIRED — MUST equal durable row's storageKey AND path component. */
  storageKey: string;
}

export interface FencedContext extends StorageIdentity {
  /** REQUIRED — live leaseToken | scanLeaseToken | claimToken value. */
  fencingToken: string;
}

// ---------------------------------------------------------------------------
// Concrete context types — complete normative definitions (§7.2)
// ---------------------------------------------------------------------------

/** Upload-attempt authority — R1 putStaging, R2 publishIfAbsent. */
export interface AttemptContext extends FencedContext {
  authority: "upload-attempt";
  attemptId: string;
}

/** Scan-lease authority — R5 promote, R6 installTombstone, R4 (live). */
export interface ScanContext extends FencedContext {
  authority: "scan-lease";
  attachmentId: string;
}

/** Cleanup-claim authority — R7 installTombstone, R8 deleteStagingPrefix, R4 (dead), R9 tmp. */
export interface ClaimContext extends FencedContext {
  authority: "cleanup-claim";
  cleanupRecordId: string;
}

/**
 * Terminal-owner sweep authority — R9 tmp/ residue ONLY.
 * Tokenless BY DESIGN; accepted ONLY for §8.0 T1/T2 tmp paths and only
 * when the §7.2 B2 five-case owner-absence model permits (evaluated by
 * StorageService before any FS mutation).
 */
export interface TerminalSweepContext extends StorageIdentity {
  authority: "terminal-owner";
  ownerKind: "attachment" | "cleanup";
  ownerId: string;
}

/** The ONLY mutation-context union. */
export type MutationContext =
  | AttemptContext
  | ScanContext
  | ClaimContext
  | TerminalSweepContext;

// ---------------------------------------------------------------------------
// Results and stat union (§7.2)
// ---------------------------------------------------------------------------

export type PublishResult =
  | "published"
  | "exists-payload"
  | "exists-tombstone"
  | "exists-invalid-marker";

export type PromoteResult =
  | "promoted"
  | "exists-payload"
  | "exists-tombstone"
  | "exists-invalid-marker"
  | "missing-source";

/** Inspection result — "absent" is a kind, never null. */
export type StorageStat =
  | { kind: "absent" }
  | { kind: "payload"; bytes: number }
  | { kind: "tombstone"; version: "v1" | "unknown" }
  | { kind: "invalid-marker" };

// ---------------------------------------------------------------------------
// Provider interface (§7.2)
// ---------------------------------------------------------------------------

export interface StorageProvider {
  readonly providerId: string;
  /**
   * OBSERVATION/SCHEDULING parameter only — NOT a proven maximum operation
   * lifetime, NOT a cancellation bound (§13.1, OI-19-D4 Option B).
   * Paces reconciliation sweeps. Window expiry is never termination proof.
   */
  readonly opObservationIntervalMs: number;

  putStaging(
    stagingPath: string,
    src: Readable,
    expectedBytes: number,
    ctx: AttemptContext
  ): Promise<void>;

  publishIfAbsent(
    srcPath: string,
    canonicalPath: string,
    ctx: AttemptContext
  ): Promise<PublishResult>;

  promote(
    srcPath: string,
    canonicalPath: string,
    ctx: ScanContext
  ): Promise<PromoteResult>;

  installTombstone(
    canonicalPath: string,
    ctx: ScanContext | ClaimContext
  ): Promise<void>;

  /**
   * §8.1.2 attempt-scoped boundary ONLY — fenced contexts; TerminalSweepContext
   * is NOT accepted here by design.
   */
  deleteStagingPrefix(prefix: string, ctx: ScanContext | ClaimContext): Promise<number>;

  deleteObject(
    path: string,
    ctx: AttemptContext | ScanContext | ClaimContext | TerminalSweepContext
  ): Promise<void>;

  exists(path: string): Promise<boolean>;
  stat(path: string): Promise<StorageStat>;
  readStream(path: string): Promise<Readable>;
}

// ---------------------------------------------------------------------------
// Optional enumeration capability (contract v1.5 §7.5 — OD-7)
// ---------------------------------------------------------------------------

/** Namespaces listable via StorageLister — the §8.1 namespace set. */
export type ListableNamespace = "tmp" | "staging" | "quarantine" | "clean";

/** lstat-derived entry kind — links are NEVER followed. */
export type StorageListingKind = "file" | "symlink" | "other";

/**
 * Minimal listing metadata ONLY (OD-7/Q2): raw final path component,
 * lstat kind, and §8.1 grammar validity. No size/mtime/hash.
 * `grammarValid:false` entries are anomaly-flag output — NEVER mutation
 * candidates under any authority.
 */
export interface StorageListingEntry {
  name: string;
  kind: StorageListingKind;
  grammarValid: boolean;
}

export interface StorageListPage {
  entries: StorageListingEntry[];
  /** Opaque continuation; null = enumeration exhausted. */
  nextCursor: string | null;
}

/**
 * OPTIONAL capability — NOT a mandatory StorageProvider member (OD-7/Q1,
 * parallel to optional capacity()). Providers without it remain admissible;
 * consumers MUST feature-detect (`"list" in provider`).
 *
 * Strictly read-only inspection — same authority class as exists/stat/
 * readStream: NO MutationContext, NO durable-row authority, creates no
 * R-number, confers NO mutation/deletion authority (§7.5 rule 2).
 * businessId === null is the privileged all-businesses mode — the
 * authorization + fail-closed audit gate lives at the StorageService
 * boundary (§7.5 rule 9); the provider cannot distinguish callers.
 */
export interface StorageLister {
  list(
    namespace: ListableNamespace,
    businessId: string | null,
    opts?: { cursor?: string; limit?: number }
  ): Promise<StorageListPage>;
}

/** Feature detection for the optional capability. */
export function isStorageLister(p: StorageProvider): p is StorageProvider & StorageLister {
  return typeof (p as Partial<StorageLister>).list === "function";
}

// ---------------------------------------------------------------------------
// Type guards
// ---------------------------------------------------------------------------

export function isAttemptContext(ctx: MutationContext): ctx is AttemptContext {
  return ctx.authority === "upload-attempt";
}
export function isScanContext(ctx: MutationContext): ctx is ScanContext {
  return ctx.authority === "scan-lease";
}
export function isClaimContext(ctx: MutationContext): ctx is ClaimContext {
  return ctx.authority === "cleanup-claim";
}
export function isTerminalSweepContext(ctx: MutationContext): ctx is TerminalSweepContext {
  return ctx.authority === "terminal-owner";
}
