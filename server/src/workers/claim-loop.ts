/**
 * Stage 6D.5-D — claim polling loop (contract v0.2 §6).
 *
 * Each poll cycle:
 *  1. Gate: skip while DEGRADED, shutting down, or discarding (F4).
 *  2. Select SC1 + SC7 candidates inside ONE short advisory-lock transaction
 *     (transaction-bound Db per §2.1; lock released before any I/O).
 *  3. Dispatch SC7 recovery first, then SC1, bounded by SCAN_MAX_CONCURRENT
 *     minus already in-flight operations. DEGRADED/shutdown is re-checked
 *     immediately before EVERY dispatch (NBO-D1).
 *
 * Anti-starvation (§6.5): when SC1 candidates exist, SC7 dispatch per cycle
 * is capped at maxConcurrent-1 (max>1) so fresh claims always get capacity;
 * when maxConcurrent===1, dispatch priority alternates by cycle parity.
 */
import type { WorkerConfig, AnomalyLogger } from "./scan-runtime";
import type { ScanHealthMonitor } from "./health-monitor";
import type {
  ScanClaimCandidate,
  Sc7Candidate,
} from "../modules/attachments/scan-protocols";

export interface SelectedCandidates {
  sc1: ScanClaimCandidate[];
  sc7: Sc7Candidate[];
}

export interface ClaimLoopDeps {
  config: WorkerConfig;
  monitor: Pick<ScanHealthMonitor, "isDegraded">;
  /** Locked candidate selection; null ⇒ advisory lock not acquired. */
  selectCandidates(): Promise<SelectedCandidates | null>;
  isShuttingDown(): boolean;
  isDiscarding(): boolean;
  runScanOperation(cand: ScanClaimCandidate): Promise<void>;
  runSc7Operation(cand: Sc7Candidate): Promise<void>;
  anomaly: AnomalyLogger;
}

export class ClaimLoop {
  private readonly deps: ClaimLoopDeps;
  private readonly inFlight = new Set<Promise<void>>();
  private cycleIndex = 0;

  constructor(deps: ClaimLoopDeps) {
    this.deps = deps;
  }

  /** Operations currently occupying concurrency slots (for drain tracking). */
  *pendingOps(): Iterable<Promise<void>> {
    yield* this.inFlight;
  }

  get inFlightCount(): number {
    return this.inFlight.size;
  }

  private canDispatch(): boolean {
    return (
      !this.deps.isShuttingDown() &&
      !this.deps.isDiscarding() &&
      !this.deps.monitor.isDegraded()
    );
  }

  async pollCycle(): Promise<void> {
    if (!this.canDispatch()) return;

    let selected: SelectedCandidates | null;
    try {
      selected = await this.deps.selectCandidates();
    } catch (err) {
      this.deps.anomaly("candidate_selection_error", {
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    // null ⇒ another worker holds the advisory lock; skip this cycle.
    if (!selected) return;

    const max = this.deps.config.maxConcurrent;
    let slots = max - this.inFlight.size;
    if (slots <= 0) return;

    const { sc1, sc7 } = selected;

    // SC7-first quota (§6.5): reserve capacity for SC1 when SC1 work exists.
    let sc7Quota = max;
    if (max === 1) {
      // Single slot: alternate priority so neither path starves.
      sc7Quota = this.cycleIndex % 2 === 0 ? 1 : 0;
    } else if (sc1.length > 0) {
      sc7Quota = Math.max(1, max - 1);
    }

    let dispatchedSc7 = 0;
    for (const cand of sc7) {
      if (slots <= 0 || dispatchedSc7 >= sc7Quota || !this.canDispatch()) break;
      this.dispatch(this.deps.runSc7Operation(cand));
      slots -= 1;
      dispatchedSc7 += 1;
    }

    for (const cand of sc1) {
      if (slots <= 0 || !this.canDispatch()) break;
      this.dispatch(this.deps.runScanOperation(cand));
      slots -= 1;
    }

    this.cycleIndex += 1;
  }

  private dispatch(promise: Promise<void>): void {
    const tracked = Promise.resolve(promise)
      .catch((err) =>
        this.deps.anomaly("operation_rejected", {
          error: err instanceof Error ? err.message : String(err),
        })
      )
      .finally(() => {
        this.inFlight.delete(tracked);
      });
    this.inFlight.add(tracked);
  }
}
