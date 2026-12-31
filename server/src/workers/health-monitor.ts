/**
 * Stage 6D.5-D — scanner health monitor and DEGRADED state machine
 * (contract v0.2 §8).
 *
 * Owns the process-local consecutive connection-failure counter and the
 * DEGRADED flag shared with the claim loop.
 *
 * Entry conditions (§8.2):
 *  - invalid health / signature metadata / unavailable storage → immediate;
 *  - three consecutive session-establishment failures → DEGRADED.
 *
 * Recovery (§8.4): on each 30 s health cycle, while DEGRADED and all
 * non-session checks pass, a bounded single-flight openSession()/close()
 * probe runs. A successful probe resets the counter and — only when health,
 * signature metadata, and storage are all valid — exits DEGRADED. Probes
 * never claim, scan, or consume attempts, and never hold advisory locks.
 */
import type { AttachmentScannerSession } from "../integrations/scanner/types";
import type { AnomalyLogger } from "./scan-runtime";

export const CONNECT_FAILURE_DEGRADED_THRESHOLD = 3;

export interface HealthEvaluation {
  ok: boolean;
  reason?: string;
}

export interface HealthMonitorDeps {
  /** Scanner health() mapped to ok/reason (includes signature metadata). */
  evaluateHealth(): Promise<HealthEvaluation>;
  /** Construction-level storage availability (NBO-D3). */
  storageAvailable(): Promise<boolean>;
  /** Recovery probe: openSession() only — caller closes via session.close(). */
  openProbeSession(): Promise<AttachmentScannerSession>;
  onTransition?(degraded: boolean, reason?: string): void;
  anomaly?: AnomalyLogger;
}

export class ScanHealthMonitor {
  degraded = false;
  degradedReason: string | undefined;

  private connFailures = 0;
  private probeInFlight = false;
  private readonly deps: HealthMonitorDeps;

  constructor(deps: HealthMonitorDeps) {
    this.deps = deps;
  }

  isDegraded(): boolean {
    return this.degraded;
  }

  /** Successful session establishment (normal ops and probes) resets the counter. */
  reportConnectSuccess(): void {
    this.connFailures = 0;
  }

  /** Pre-SC1 session-establishment failure (§8.2). Post-F1 failures never reach here. */
  reportConnectFailure(): void {
    this.connFailures += 1;
    if (this.connFailures >= CONNECT_FAILURE_DEGRADED_THRESHOLD && !this.degraded) {
      this.enterDegraded("CONNECT_FAILURES");
    }
  }

  /** One 30-second health cycle: evaluate → maybe DEGRADED → maybe probe. */
  async tick(): Promise<void> {
    const health = await this.deps
      .evaluateHealth()
      .catch((): HealthEvaluation => ({ ok: false, reason: "HEALTH_EVALUATION_ERROR" }));
    const storageOk = await this.deps.storageAvailable().catch(() => false);

    if (!health.ok) {
      this.enterDegraded(health.reason ?? "HEALTH_INVALID");
      return;
    }
    if (!storageOk) {
      this.enterDegraded("STORAGE_UNAVAILABLE");
      return;
    }
    if (!this.degraded) return;

    // All non-session recovery conditions pass → bounded single-flight probe.
    if (this.probeInFlight) return;
    this.probeInFlight = true;
    try {
      const session = await this.deps.openProbeSession();
      this.connFailures = 0;
      await session.close().catch(() => undefined);
      // Health + signature + storage verified above; session established → recover.
      this.exitDegraded();
    } catch {
      // Failed probe: counts as a session-establishment failure; stays DEGRADED.
      this.connFailures += 1;
    } finally {
      this.probeInFlight = false;
    }
  }

  private enterDegraded(reason: string): void {
    const wasDegraded = this.degraded;
    this.degraded = true;
    this.degradedReason = reason;
    if (!wasDegraded) {
      this.deps.onTransition?.(true, reason);
      this.deps.anomaly?.("degraded_entered", { reason });
    }
  }

  private exitDegraded(): void {
    if (!this.degraded) return;
    this.degraded = false;
    this.degradedReason = undefined;
    this.deps.onTransition?.(false);
    this.deps.anomaly?.("degraded_cleared");
  }
}
