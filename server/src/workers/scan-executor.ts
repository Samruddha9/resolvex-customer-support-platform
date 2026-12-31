/**
 * Stage 6D.5-D — per-claim scan and SC7 recovery execution
 * (contract v0.2 §6.4, §7, §7.1–7.3, §6.8/§6.9).
 *
 * Implements the accepted Stage C session lifecycle:
 *   openSession() → SC1 claim → readStream → session.scan() → SC2 renewals
 *   → verdict routing (SC0/SC4/SC5/SC6) → guaranteed session.close().
 *
 * The scanner.scan() convenience facade is NEVER used. The F1 boundary is
 * preserved by trusting outcome.consumesAttempt: false ⇒ SC0, true ⇒ SC6.
 * Post-F1 failures never route through SC0.
 */
import { prisma } from "../lib/prisma";
import type { Readable } from "node:stream";
import {
  sc0Release,
  sc2Renew,
  sc4PhaseA,
  sc4PhaseC,
  sc5Infected,
  sc6Error,
  sc7ReconciliationRequired,
  type ScanClaim,
  type ScanClaimCandidate,
  type Sc7Candidate,
  type Sc7Claim,
  type ScanErrorClass,
} from "../modules/attachments/scan-protocols";
import { cleanPath, quarantinePath } from "../integrations/storage/keys";
import type { StorageService, ScanContext } from "../integrations/storage";
import type {
  AttachmentScannerSession,
  ScanOutcome,
} from "../integrations/scanner/types";
import type { AnomalyLogger } from "./scan-runtime";

// ---------------------------------------------------------------------------
// Shared operation dependencies (wired by scan-runtime)
// ---------------------------------------------------------------------------

export interface ScanOpDeps {
  scanner: {
    openSession(): Promise<AttachmentScannerSession>;
  };
  getStorage(): Promise<StorageService>;
  workerId: string;
  /** SCAN_HEARTBEAT_MS — SC2 renewal cadence. */
  scanHeartbeatMs: number;
  /**
   * Claim dispatch under the short advisory-lock transaction (§6.3).
   * For scans this runs AFTER openSession(); SC7 needs no session.
   */
  claimScan(cand: ScanClaimCandidate): Promise<ScanClaim | null>;
  claimSc7(cand: Sc7Candidate): Promise<Sc7Claim | null>;
  /** True only after the drain deadline — post-deadline outcomes discard (F4). */
  isDiscarding(): boolean;
  onSessionOpened?(session: AttachmentScannerSession): void;
  onSessionClosed?(session: AttachmentScannerSession): void;
  /** Session establishment succeeded — resets the connect-failure counter. */
  onSessionEstablished(): void;
  /** Pre-SC1 session-establishment failure — increments the counter. */
  onSessionConnectFailed(): void;
  anomaly: AnomalyLogger;
}

// ---------------------------------------------------------------------------
// SC2 lease renewal — runs for the whole operation; fail closed (§7.3, F3)
// ---------------------------------------------------------------------------

interface LeaseRenewal {
  stop(): void;
  readonly lost: boolean;
}

function startLeaseRenewal(p: {
  aid: string;
  tok: string;
  intervalMs: number;
  onLost(): void;
}): LeaseRenewal {
  let lost = false;
  let inFlight = false;
  let stopped = false;

  const lose = () => {
    if (lost || stopped) return;
    lost = true;
    p.onLost();
  };

  const timer = setInterval(() => {
    if (inFlight || stopped) return;
    inFlight = true;
    void (async () => {
      try {
        // rc=false ⇒ lease lost; throw ⇒ fail closed (F3). Both abort.
        const ok = await sc2Renew(prisma, { aid: p.aid, tok: p.tok });
        if (!ok) lose();
      } catch {
        lose();
      } finally {
        inFlight = false;
      }
    })();
  }, p.intervalMs);

  return {
    get lost() {
      return lost;
    },
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}

function scanContext(biz: string, claim: { attachmentId: string; scanLeaseToken: string; storageKey: string }): ScanContext {
  return {
    authority: "scan-lease",
    attachmentId: claim.attachmentId,
    fencingToken: claim.scanLeaseToken,
    businessId: biz,
    storageKey: claim.storageKey,
  };
}

// ---------------------------------------------------------------------------
// SC1 scan operation
// ---------------------------------------------------------------------------

export async function runScanOperation(
  cand: ScanClaimCandidate,
  deps: ScanOpDeps
): Promise<void> {
  const biz = cand.businessId;
  const aid = cand.id;
  let session: AttachmentScannerSession | undefined;

  try {
    // 1. openSession() BEFORE SC1 (§7). Connect failure ⇒ counter++, no claim.
    try {
      session = await deps.scanner.openSession();
    } catch {
      deps.onSessionConnectFailed();
      deps.anomaly("connect_failed", { workerId: deps.workerId, attachmentId: aid });
      return;
    }
    deps.onSessionEstablished();
    deps.onSessionOpened?.(session);

    try {
      // 2. SC1 claim — short advisory-lock tx; predicates are final authority.
      const claim = await deps.claimScan(cand);
      if (!claim) {
        deps.anomaly("claim_lost", { workerId: deps.workerId, attachmentId: aid });
        return;
      }

      // 3. Quarantine stream — read failure BEFORE the F1 boundary ⇒ SC0 (§7.1).
      let source: Readable;
      try {
        const storage = await deps.getStorage();
        source = await storage.readStream(quarantinePath(biz, claim.storageKey));
      } catch {
        deps.anomaly("stream_open_failed", { workerId: deps.workerId, attachmentId: aid });
        const ok = await sc0Release(prisma, { aid, tok: claim.scanLeaseToken }).catch(() => false);
        if (!ok) deps.anomaly("sc0_fence_lost", { workerId: deps.workerId, attachmentId: aid });
        return;
      }

      // 4. session.scan() with SC2 renewal; lease loss aborts + discards (§7.3).
      let leaseLost = false;
      const renewal = startLeaseRenewal({
        aid,
        tok: claim.scanLeaseToken,
        intervalMs: deps.scanHeartbeatMs,
        onLost: () => {
          leaseLost = true;
          // Fail closed: abort the in-flight scan and close the session.
          void session?.close().catch(() => undefined);
        },
      });

      let outcome: ScanOutcome;
      try {
        outcome = await session.scan({ source, sizeBytes: claim.sizeBytes });
      } catch {
        // Defensive: the session contract returns outcomes, never throws.
        outcome = { kind: "error", errorClass: "INTERNAL", consumesAttempt: true };
      } finally {
        renewal.stop();
      }

      // Lease loss or post-drain-deadline ⇒ discard, no verdict mutation (§6.9/F4).
      if (leaseLost || deps.isDiscarding()) {
        deps.anomaly("outcome_discarded", {
          workerId: deps.workerId,
          attachmentId: aid,
          reason: leaseLost ? "LEASE_LOST" : "DRAIN_DEADLINE",
        });
        return;
      }

      // 5. Verdict routing (§7.2).
      await routeScanOutcome(outcome, claim, biz, deps);
    } finally {
      // SC1 was attempted; session close is guaranteed on every path (§7).
      await session.close().catch(() => undefined);
      deps.onSessionClosed?.(session);
      session = undefined;
    }
  } catch (err) {
    deps.anomaly("operation_error", {
      workerId: deps.workerId,
      attachmentId: aid,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

async function routeScanOutcome(
  outcome: ScanOutcome,
  claim: ScanClaim,
  biz: string,
  deps: ScanOpDeps
): Promise<void> {
  const aid = claim.attachmentId;
  const tok = claim.scanLeaseToken;

  if (outcome.kind === "clean") {
    await commitClean(biz, claim, deps);
    return;
  }
  if (outcome.kind === "infected") {
    const ok = await prisma.$transaction((tx) =>
      sc5Infected(tx, { biz, aid, tok, workerId: deps.workerId })
    );
    if (!ok) deps.anomaly("stale_verdict_discarded", { workerId: deps.workerId, attachmentId: aid, verdict: "INFECTED" });
    return;
  }
  // error outcome — F1 boundary decides SC0 vs SC6 (§7.1).
  if (!outcome.consumesAttempt) {
    const ok = await sc0Release(prisma, { aid, tok }).catch(() => false);
    if (!ok) deps.anomaly("sc0_fence_lost", { workerId: deps.workerId, attachmentId: aid });
    return;
  }
  const ok = await prisma.$transaction((tx) =>
    sc6Error(tx, {
      biz,
      aid,
      tok,
      errorClass: outcome.errorClass as ScanErrorClass,
      workerId: deps.workerId,
    })
  );
  if (!ok)
    deps.anomaly("stale_verdict_discarded", {
      workerId: deps.workerId,
      attachmentId: aid,
      verdict: "ERROR",
      errorClass: outcome.errorClass,
    });
}

/** §6.4/§7.2 — CLEAN: Phase A → promote under ScanContext → Phase C. */
async function commitClean(
  biz: string,
  claim: ScanClaim,
  deps: ScanOpDeps
): Promise<void> {
  const aid = claim.attachmentId;
  const tok = claim.scanLeaseToken;

  const ok = await prisma.$transaction((tx) =>
    sc4PhaseA(tx, { biz, aid, tok, workerId: deps.workerId })
  );
  if (!ok) {
    deps.anomaly("stale_verdict_discarded", { workerId: deps.workerId, attachmentId: aid, verdict: "CLEAN" });
    return;
  }

  let storage: StorageService;
  try {
    storage = await deps.getStorage();
  } catch {
    deps.anomaly("promote_storage_unavailable", { workerId: deps.workerId, attachmentId: aid });
    return; // residue → SC7
  }

  const qPath = quarantinePath(biz, claim.storageKey);
  const cPath = cleanPath(biz, claim.storageKey);
  const ctx = scanContext(biz, claim);

  let promoteResult: string;
  try {
    promoteResult = await storage.promote(qPath, cPath, ctx);
  } catch (err) {
    deps.anomaly("promote_error", {
      workerId: deps.workerId,
      attachmentId: aid,
      error: err instanceof Error ? err.message : String(err),
    });
    return; // residue → SC7
  }

  if (promoteResult === "promoted") {
    await finishPhaseC(aid, tok, deps);
    return;
  }
  if (promoteResult === "exists-payload") {
    // Verify byte-equality before completing (§6.4). I/O error ⇒ defer to SC7.
    const equal = await storage.verifyObjectsEqual(qPath, cPath).catch(() => null);
    if (equal === true) {
      await finishPhaseC(aid, tok, deps);
      return;
    }
    if (equal === false) {
      deps.anomaly("promote_payload_mismatch", { workerId: deps.workerId, attachmentId: aid });
    }
    // equal===null (I/O error) or mismatch ⇒ leave residue → SC7 (§6.8).
    return;
  }
  // exists-tombstone / exists-invalid-marker / missing-source ⇒ residue → SC7.
  deps.anomaly("promote_deferred", {
    workerId: deps.workerId,
    attachmentId: aid,
    promoteResult,
  });
}

async function finishPhaseC(aid: string, tok: string, deps: ScanOpDeps): Promise<void> {
  const ok = await sc4PhaseC(prisma, { aid, tok }).catch(() => false);
  if (!ok)
    deps.anomaly("phase_c_fence_lost", { workerId: deps.workerId, attachmentId: aid });
  // rc=0 ⇒ token rotated/row changed ⇒ residue handled by SC7 predicates.
}

// ---------------------------------------------------------------------------
// SC7 — PROMOTION_PENDING recovery (§6.8). No scanner session required.
// ---------------------------------------------------------------------------

export async function runSc7Operation(
  cand: Sc7Candidate,
  deps: ScanOpDeps
): Promise<void> {
  const aid = cand.id;
  try {
    const claim = await deps.claimSc7(cand);
    if (!claim) {
      deps.anomaly("sc7_claim_lost", { workerId: deps.workerId, attachmentId: aid });
      return;
    }
    // §6.8: claim logged as anomaly-level operational event (no ATTACHMENT_SCAN_STARTED).
    deps.anomaly("sc7_claimed", {
      workerId: deps.workerId,
      attachmentId: aid,
      recovery: "promotion",
    });

    const biz = claim.businessId;
    const key = claim.storageKey;
    const tok = claim.scanLeaseToken;

    let storage: StorageService;
    try {
      storage = await deps.getStorage();
    } catch {
      deps.anomaly("sc7_storage_unavailable", { workerId: deps.workerId, attachmentId: aid });
      return; // lease expires → next cycle re-claims
    }

    let leaseLost = false;
    const renewal = startLeaseRenewal({
      aid,
      tok,
      intervalMs: deps.scanHeartbeatMs,
      onLost: () => {
        leaseLost = true;
      },
    });

    try {
      const qPath = quarantinePath(biz, key);
      const cPath = cleanPath(biz, key);
      const qStat = await storage.stat(qPath).catch(() => null);

      if (qStat === null || qStat.kind === "tombstone" || qStat.kind === "invalid-marker") {
        // Ambiguous physical state ⇒ defer (§6.8 step 2).
        deps.anomaly("sc7_deferred", {
          workerId: deps.workerId,
          attachmentId: aid,
          quarantineStat: qStat === null ? "stat-error" : qStat.kind,
        });
        return;
      }

      if (qStat.kind === "payload") {
        const ctx = scanContext(biz, {
          attachmentId: aid,
          scanLeaseToken: tok,
          storageKey: key,
        });
        let promoteResult: string;
        try {
          promoteResult = await storage.promote(qPath, cPath, ctx);
        } catch {
          deps.anomaly("sc7_promote_error", { workerId: deps.workerId, attachmentId: aid });
          return; // defer — residue remains claimable next cycle
        }
        if (promoteResult === "promoted") {
          await finishPhaseC(aid, tok, deps);
          return;
        }
        if (promoteResult === "exists-payload") {
          const equal = await storage.verifyObjectsEqual(qPath, cPath).catch(() => null);
          if (equal === true) {
            await finishPhaseC(aid, tok, deps);
          } else if (equal === false) {
            await sc7Reconciliation(aid, biz, tok, deps);
          } else {
            deps.anomaly("sc7_verify_error", { workerId: deps.workerId, attachmentId: aid });
          }
          return;
        }
        // exists-tombstone / exists-invalid-marker / missing-source ⇒ defer.
        deps.anomaly("sc7_deferred", {
          workerId: deps.workerId,
          attachmentId: aid,
          promoteResult,
        });
        return;
      }

      // qStat.kind === "absent" — quarantine object gone.
      const cStat = await storage.stat(cPath).catch(() => null);
      if (cStat?.kind === "payload") {
        if (cStat.bytes === claim.sizeBytes) {
          await finishPhaseC(aid, tok, deps);
        } else {
          deps.anomaly("sc7_clean_size_mismatch", {
            workerId: deps.workerId,
            attachmentId: aid,
            cleanBytes: cStat.bytes,
            expectedBytes: claim.sizeBytes,
          });
          await sc7Reconciliation(aid, biz, tok, deps);
        }
        return;
      }
      if (cStat !== null && (cStat.kind === "absent" || cStat.kind === "tombstone")) {
        await sc7Reconciliation(aid, biz, tok, deps);
        return;
      }
      // clean invalid-marker or stat error ⇒ defer.
      deps.anomaly("sc7_deferred", {
        workerId: deps.workerId,
        attachmentId: aid,
        cleanStat: cStat === null ? "stat-error" : cStat.kind,
      });
    } finally {
      renewal.stop();
      if (leaseLost) {
        deps.anomaly("sc7_lease_lost", { workerId: deps.workerId, attachmentId: aid });
      }
    }
  } catch (err) {
    deps.anomaly("sc7_operation_error", {
      workerId: deps.workerId,
      attachmentId: aid,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

async function sc7Reconciliation(
  aid: string,
  biz: string,
  tok: string,
  deps: ScanOpDeps
): Promise<void> {
  const ok = await sc7ReconciliationRequired(prisma, { biz, aid, tok }).catch(() => false);
  if (!ok)
    deps.anomaly("sc7_reconciliation_fence_lost", { workerId: deps.workerId, attachmentId: aid });
}
