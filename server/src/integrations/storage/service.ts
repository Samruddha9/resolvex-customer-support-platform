/**
 * Stage 6D.3 — StorageService (contract §7.1/§7.2/§7.4/§12.2/§13.7).
 *
 * Orchestrates durable-authority verification THEN delegates to the
 * provider. Authority checks are fail-closed BEFORE any FS mutation:
 *
 *  - AttemptContext  → AttachmentUploadAttempt PROCESSING + leaseToken +
 *                      leaseExpiresAt + StorageObjectKey binding (§7.2)
 *  - ScanContext     → Attachment scanLeaseToken/scanLeaseExpiresAt (+
 *                      storageStatus predicates per §7.4 R5/R6)
 *  - ClaimContext    → AttachmentCleanupRecord RETRYING + claimToken +
 *                      leaseExpiresAt + record.attemptId R8 binding (§7.4)
 *  - TerminalSweepContext → §7.2 B2 five-case owner-absence model:
 *                      CASE 1 terminal row | CASE 2 absent row + DUAL
 *                      independently-verified tombstone-v1 (version:"v1"
 *                      on BOTH quarantine and clean; "unknown" never
 *                      qualifies) | CASES 3–5 DENY
 *
 * Every DENY flags an anomaly for reconciliation (no FS mutation).
 */

import type { Readable } from "node:stream";
import { StorageError } from "./errors";
import {
  parseR8BoundaryPrefix,
  parseStoragePath,
  parseStagingName,
  parseTmpTombstoneName,
} from "./keys";
import { streamsEqual } from "./content-verify";
import type { AuthorityResolver, OwnerLookup } from "./authority";
import type {
  AttemptContext,
  ClaimContext,
  ListableNamespace,
  MutationContext,
  PromoteResult,
  PublishResult,
  ScanContext,
  StorageListPage,
  StorageProvider,
  StorageStat,
  TerminalSweepContext,
} from "./types";
import { isStorageLister } from "./types";

export interface StorageAnomaly {
  kind: "context-denied" | "invalid-marker" | "verify-mismatch";
  op: string;
  path: string;
  reason: string;
  at: string; // ISO timestamp
}

/**
 * §7.5 rule 9 (v1.5) — privileged all-businesses listing boundary.
 * The service/worker layer supplies these hooks; the provider cannot
 * distinguish callers, so enforcement lives HERE. Ordering is mandatory:
 * authorize → audit → listing. Audit failure aborts — no results, no
 * anomaly-only downgrade. Business-scoped listing never touches these.
 */
export interface PrivilegedListingScope {
  namespace: ListableNamespace;
  workerId: string;
}

export interface PrivilegedListingAuditRecord extends PrivilegedListingScope {
  businessId: null; // all-businesses scope
  cursor: string | null;
  limit: number | null;
}

export interface PrivilegedListingHooks {
  /** Explicit authorization check for cross-tenant enumeration. */
  authorize: (scope: PrivilegedListingScope) => Promise<void>;
  /** Mandatory audit-record write — MUST succeed before listing runs. */
  audit: (record: PrivilegedListingAuditRecord) => Promise<void>;
}

export interface StorageServiceOptions {
  /** Called on every authority DENY / anomaly — reconciliation hook. */
  onAnomaly?: (a: StorageAnomaly) => void;
  /**
   * Required for businessId === null listing. When absent, privileged
   * all-businesses listing fails closed (CONTEXT_MISMATCH) — the
   * capability is never silently downgraded.
   */
  privilegedListing?: PrivilegedListingHooks;
}

function deny(op: string, _path: string, reason: string): never {
  void _path;
  throw new StorageError("CONTEXT_MISMATCH", `${op} denied: ${reason}`);
}

export class StorageService {
  constructor(
    private readonly provider: StorageProvider,
    private readonly resolver: AuthorityResolver,
    private readonly opts: StorageServiceOptions = {}
  ) {}

  /** Anomaly sink — also retained for inspection. */
  readonly anomalies: StorageAnomaly[] = [];

  private flagAnomaly(a: Omit<StorageAnomaly, "at">): void {
    const full: StorageAnomaly = { ...a, at: new Date().toISOString() };
    this.anomalies.push(full);
    this.opts.onAnomaly?.(full);
  }

  // =========================================================================
  // R1 putStaging
  // =========================================================================
  async putStaging(
    stagingPath: string,
    src: Readable,
    expectedBytes: number,
    ctx: AttemptContext
  ): Promise<void> {
    await this.authorizeAttempt(ctx, "putStaging", stagingPath);
    await this.provider.putStaging(stagingPath, src, expectedBytes, ctx);
  }

  // =========================================================================
  // R2 publishIfAbsent
  // =========================================================================
  async publishIfAbsent(
    srcPath: string,
    canonicalPath: string,
    ctx: AttemptContext
  ): Promise<PublishResult> {
    await this.authorizeAttempt(ctx, "publishIfAbsent", canonicalPath);
    const result = await this.provider.publishIfAbsent(srcPath, canonicalPath, ctx);
    if (result === "exists-invalid-marker") {
      this.flagAnomaly({
        kind: "invalid-marker",
        op: "publishIfAbsent",
        path: canonicalPath,
        reason: "canonical destination holds invalid marker",
      });
    }
    return result;
  }

  // =========================================================================
  // R5 promote
  // =========================================================================
  async promote(
    srcPath: string,
    canonicalPath: string,
    ctx: ScanContext
  ): Promise<PromoteResult> {
    await this.authorizeScan(ctx, "promote", canonicalPath, ["PROMOTION_PENDING"]);
    const result = await this.provider.promote(srcPath, canonicalPath, ctx);
    if (result === "exists-invalid-marker") {
      this.flagAnomaly({
        kind: "invalid-marker",
        op: "promote",
        path: canonicalPath,
        reason: "canonical destination holds invalid marker",
      });
    }
    return result;
  }

  // =========================================================================
  // R6/R7 installTombstone
  // =========================================================================
  async installTombstone(
    canonicalPath: string,
    ctx: ScanContext | ClaimContext
  ): Promise<void> {
    if (ctx.authority === "scan-lease") {
      // R6: storageStatus must be 'CLEAN' (§7.4).
      await this.authorizeScan(ctx, "installTombstone", canonicalPath, ["CLEAN"]);
    } else {
      // R7: RETRYING + live claim only (§7.4/§13.7 chain).
      await this.authorizeClaim(ctx, "installTombstone", canonicalPath);
    }
    await this.provider.installTombstone(canonicalPath, ctx);
  }

  // =========================================================================
  // R8 deleteStagingPrefix — fenced only, §8.1.2 boundary
  // =========================================================================
  async deleteStagingPrefix(prefix: string, ctx: ScanContext | ClaimContext): Promise<number> {
    if (ctx.authority === "cleanup-claim") {
      const auth = await this.authorizeClaim(ctx, "deleteStagingPrefix", prefix);
      // §8.1.2: the boundary attemptId MUST equal the record's own attemptId.
      const boundary = parseR8BoundaryPrefix(prefix);
      if (boundary.attemptId !== auth.attemptId) {
        this.flagAnomaly({
          kind: "context-denied",
          op: "deleteStagingPrefix",
          path: prefix,
          reason: "R8 boundary attemptId ≠ cleanup record attemptId",
        });
        deny("deleteStagingPrefix", prefix, "attemptId outside record scope");
      }
    } else {
      await this.authorizeScan(ctx, "deleteStagingPrefix", prefix);
      // Scan-lease staging deletes: the path's attemptId must correspond to a
      // registered StorageObjectKey binding for this key+business (§8.1.2
      // still applies — only the two permitted name forms are deleted).
      const boundary = parseR8BoundaryPrefix(prefix);
      const bound = await this.resolver.stagingAttemptBound(
        ctx.businessId,
        ctx.storageKey,
        boundary.attemptId
      );
      if (!bound) {
        this.flagAnomaly({
          kind: "context-denied",
          op: "deleteStagingPrefix",
          path: prefix,
          reason: "staging attemptId has no registry binding",
        });
        deny("deleteStagingPrefix", prefix, "unregistered attemptId");
      }
    }
    return this.provider.deleteStagingPrefix(prefix, ctx);
  }

  // =========================================================================
  // deleteObject — dispatch per authority (§7.4 matrix)
  // =========================================================================
  async deleteObject(
    targetPath: string,
    ctx: MutationContext
  ): Promise<void> {
    switch (ctx.authority) {
      case "upload-attempt":
        await this.authorizeAttempt(ctx, "deleteObject", targetPath);
        break;
      case "scan-lease":
        await this.authorizeScan(ctx, "deleteObject", targetPath);
        await this.assertStagingAttemptBinding(ctx, targetPath);
        break;
      case "cleanup-claim": {
        const auth = await this.authorizeClaim(ctx, "deleteObject", targetPath);
        const p = parseStoragePath(targetPath);
        if (p.namespace === "staging") {
          const n = parseStagingName(p.name);
          if (!n) deny("deleteObject", targetPath, "staging name fails grammar");
          if (n!.attemptId !== auth.attemptId) {
            this.flagAnomaly({
              kind: "context-denied",
              op: "deleteObject",
              path: targetPath,
              reason: "staging attemptId ≠ record attemptId",
            });
            deny("deleteObject", targetPath, "attempt outside record scope");
          }
        }
        break;
      }
      case "terminal-owner":
        await this.authorizeTerminalSweep(ctx, targetPath);
        break;
    }
    await this.provider.deleteObject(targetPath, ctx);
  }

  // =========================================================================
  // Read-only delegation (§7.2 — no mutation context)
  // =========================================================================
  exists(path: string): Promise<boolean> {
    return this.provider.exists(path);
  }
  stat(path: string): Promise<StorageStat> {
    return this.provider.stat(path);
  }
  readStream(path: string): Promise<Readable> {
    return this.provider.readStream(path);
  }

  // =========================================================================
  // StorageLister — OPTIONAL capability passthrough (contract v1.5 §7.5)
  //
  // Read-only inspection — same authority class as exists/stat/readStream.
  // Feature-detected: providers without the capability are unaffected and
  // callers receive PROVIDER_UNSUPPORTED. businessId === null is the
  // privileged all-businesses mode: authorize → audit → list, fail closed.
  // =========================================================================
  async list(
    namespace: ListableNamespace,
    businessId: string | null,
    opts?: { cursor?: string; limit?: number },
    actor?: { workerId?: string }
  ): Promise<StorageListPage> {
    if (!isStorageLister(this.provider)) {
      throw new StorageError("PROVIDER_UNSUPPORTED", "provider does not implement StorageLister");
    }
    if (businessId === null) {
      const hooks = this.opts.privilegedListing;
      const workerId = actor?.workerId;
      const authorized =
        hooks !== undefined &&
        typeof workerId === "string" &&
        workerId.length > 0;
      if (!authorized) {
        this.flagAnomaly({
          kind: "context-denied",
          op: "list",
          path: `${namespace}/<all-businesses>`,
          reason: "privileged all-businesses listing lacks authorized worker + audit hooks",
        });
        throw new StorageError(
          "CONTEXT_MISMATCH",
          "list: privileged all-businesses enumeration is not authorized"
        );
      }
      // Mandatory ordering (§7.5 rule 9): authorize → audit → execute.
      // Audit failure propagates — listing never runs, no results returned.
      await hooks!.authorize({ namespace, workerId: workerId! });
      await hooks!.audit({
        namespace,
        workerId: workerId!,
        businessId: null,
        cursor: opts?.cursor ?? null,
        limit: opts?.limit ?? null,
      });
    }
    return this.provider.list(namespace, businessId, opts);
  }

  /**
   * §16.8 content-equivalence verification between two durable objects.
   * Returns true iff byte-identical; false ⇒ caller decides
   * (CONTENT_MISMATCH → RECONCILIATION_REQUIRED per §16.8).
   */
  async verifyObjectsEqual(pathA: string, pathB: string): Promise<boolean> {
    const [sa, sb] = await Promise.all([
      this.provider.stat(pathA),
      this.provider.stat(pathB),
    ]);
    if (sa.kind === "absent" || sb.kind === "absent") {
      this.flagAnomaly({
        kind: "verify-mismatch",
        op: "verifyObjectsEqual",
        path: `${pathA} vs ${pathB}`,
        reason: "verification source absent — durable source required (§16.8)",
      });
      return false;
    }
    const [ra, rb] = await Promise.all([
      this.provider.readStream(pathA),
      this.provider.readStream(pathB),
    ]);
    return streamsEqual(ra, rb);
  }

  // =========================================================================
  // Authority verification — fail closed BEFORE FS (§7.2/§7.4)
  // =========================================================================

  private async authorizeAttempt(
    ctx: AttemptContext,
    op: string,
    path: string
  ): Promise<void> {
    const row = await this.resolver.getAttemptAuthority(
      ctx.businessId,
      ctx.attemptId,
      ctx.storageKey
    );
    const fail = (reason: string): never => {
      this.flagAnomaly({ kind: "context-denied", op, path, reason });
      deny(op, path, reason);
    };
    if (!row) fail("attempt row or key binding absent");
    if (row!.status !== "PROCESSING") fail(`attempt status ${row!.status} ≠ PROCESSING`);
    if (row!.leaseToken !== ctx.fencingToken) fail("fencingToken mismatch");
    if (!row!.leaseExpiresAt || row!.leaseExpiresAt.getTime() <= Date.now()) {
      fail("attempt lease expired");
    }
  }

  private async authorizeScan(
    ctx: ScanContext,
    op: string,
    path: string,
    requiredStorageStatus?: string[]
  ): Promise<{
    businessId: string;
    storageKey: string;
    storageStatus: string;
  }> {
    const row = await this.resolver.getAttachmentAuthority(ctx.businessId, ctx.attachmentId);
    const fail = (reason: string): never => {
      this.flagAnomaly({ kind: "context-denied", op, path, reason });
      deny(op, path, reason);
    };
    if (!row) fail("attachment row absent");
    if (row!.businessId !== ctx.businessId) fail("businessId mismatch");
    if (row!.storageKey !== ctx.storageKey) fail("storageKey mismatch");
    if (row!.scanLeaseToken !== ctx.fencingToken) fail("scanLeaseToken mismatch");
    if (!row!.scanLeaseExpiresAt || row!.scanLeaseExpiresAt.getTime() <= Date.now()) {
      fail("scan lease expired");
    }
    if (requiredStorageStatus && !requiredStorageStatus.includes(row!.storageStatus)) {
      fail(`storageStatus ${row!.storageStatus} ∉ {${requiredStorageStatus.join(",")}}`);
    }
    return row!;
  }

  private async authorizeClaim(
    ctx: ClaimContext,
    op: string,
    path: string
  ): Promise<{ businessId: string; storageKey: string; attemptId: string; status: string }> {
    const row = await this.resolver.getCleanupAuthority(ctx.businessId, ctx.cleanupRecordId);
    const fail = (reason: string): never => {
      this.flagAnomaly({ kind: "context-denied", op, path, reason });
      deny(op, path, reason);
    };
    if (!row) fail("cleanup record absent");
    if (row!.businessId !== ctx.businessId) fail("businessId mismatch");
    if (row!.storageKey !== ctx.storageKey) fail("storageKey mismatch");
    // §13.7: R7/R8 execute ONLY under RETRYING + live claimToken + unexpired
    // lease — reached via §15 requeue→PENDING→S8 claim. NEVER under
    // COMPLETED/PENDING/FAILED.
    if (row!.status !== "RETRYING") fail(`cleanup status ${row!.status} ≠ RETRYING`);
    if (row!.claimToken !== ctx.fencingToken) fail("claimToken mismatch");
    if (!row!.leaseExpiresAt || row!.leaseExpiresAt.getTime() <= Date.now()) {
      fail("claim lease expired");
    }
    return row!;
  }

  /**
   * For ScanContext/ClaimContext deletes of staging paths: the attemptId
   * embedded in the path must be bound to a registered key (Scan) or equal
   * the record's attemptId (Claim — enforced by callers).
   */
  private async assertStagingAttemptBinding(
    ctx: ScanContext | ClaimContext,
    targetPath: string
  ): Promise<void> {
    const p = parseStoragePath(targetPath);
    if (p.namespace !== "staging") return; // tmp handled by path binding
    const n = parseStagingName(p.name);
    if (!n) return; // provider binding rejects malformed names
    const bound = await this.resolver.stagingAttemptBound(
      ctx.businessId,
      ctx.storageKey,
      n.attemptId
    );
    if (!bound) {
      this.flagAnomaly({
        kind: "context-denied",
        op: "deleteObject",
        path: targetPath,
        reason: "staging attemptId has no registry binding",
      });
      deny("deleteObject", targetPath, "unregistered attemptId");
    }
  }

  // =========================================================================
  // §7.2 B2 — TerminalSweepContext five-case owner-absence model
  // =========================================================================

  private async authorizeTerminalSweep(
    ctx: TerminalSweepContext,
    targetPath: string
  ): Promise<void> {
    const op = "deleteObject";
    const fail = (reason: string): never => {
      this.flagAnomaly({ kind: "context-denied", op, path: targetPath, reason });
      deny(op, targetPath, reason);
    };

    const p = parseStoragePath(targetPath);
    if (p.namespace !== "tmp") fail("terminal-owner may only delete tmp/ objects (B3)");
    const t = parseTmpTombstoneName(p.name);
    if (!t) fail("tmp object does not match §8.0 tomb-temp grammar");
    if (t!.storageKey !== ctx.storageKey) fail("tmp storageKey mismatch");
    // ownerKind↔tag + ownerId binding (CASE 5 pre-checks; provider re-checks)
    const expectedTag = ctx.ownerKind === "attachment" ? "att" : "cln";
    if (t!.tag !== expectedTag) fail("ownerKind↔path-tag mismatch");
    if (t!.ownerId !== ctx.ownerId) fail("embedded ownerId ≠ ctx.ownerId");
    if (p.businessId !== ctx.businessId) fail("path businessId ≠ ctx.businessId");

    // ---- five-case evaluation (first match wins; CASES evaluated in order)
    const lookup: OwnerLookup = await this.resolver.lookupOwnerRow(
      ctx.ownerKind,
      ctx.ownerId
    );

    if (lookup.state === "error") {
      // CASE 3 — unverifiable ⇒ DENY
      fail("owner row lookup failed — unverifiable (CASE 3)");
    }

    if (lookup.state === "found") {
      if (lookup.businessId !== ctx.businessId) {
        // CASE 4 — cross-business authority impossible
        fail("owner belongs to another business (CASE 4)");
      }
      if (!lookup.terminal) {
        // Owner exists and is NOT terminal ⇒ a live grant may exist ⇒
        // terminal-owner authority does not apply. Fail closed.
        fail("owner row exists and is not terminal (CASE 1 not satisfied)");
      }
      return; // CASE 1 — verified terminal owner ⇒ allow
    }

    // lookup.state === "absent" — CASE 2 candidate.
    // ownerKind "cleanup" (tag cln): SAME dual tombstone-v1 predicate as
    // attachment (§7.2 CASE 2). AttachmentCleanupRecord HAS a deletion
    // path (no DELETE restriction in schema — verified against the 6D.2
    // migration), so an absent cln row is NOT automatically unverifiable;
    // it is admitted only on the same independent dual tombstone-v1
    // evidence. The "no deletion path ⇒ CASE 3" clause does not apply.

    // CASE 2 — absent owner (attachment OR cleanup): require DUAL
    // independently-verified tombstone-v1 at BOTH canonical paths.
    // version:"unknown" never qualifies; any other state ⇒ DENY.
    const [q, c] = await Promise.all([
      this.provider.stat(`quarantine/${ctx.businessId}/${ctx.storageKey}`),
      this.provider.stat(`clean/${ctx.businessId}/${ctx.storageKey}`),
    ]);
    const isV1 = (s: StorageStat) => s.kind === "tombstone" && s.version === "v1";
    if (!isV1(q) || !isV1(c)) {
      fail(
        `absent owner row without dual tombstone-v1 evidence ` +
          `(quarantine=${q.kind}${q.kind === "tombstone" ? ":" + q.version : ""}, ` +
          `clean=${c.kind}${c.kind === "tombstone" ? ":" + c.version : ""}) — CASE 2 DENY`
      );
    }
    // CASE 2 satisfied — durable deletion evidence verified.
  }
}
