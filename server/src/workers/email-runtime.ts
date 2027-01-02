/**
 * Phase 7A S3b — email delivery worker runtime & lifecycle.
 *
 * Dedicated EmailDelivery processor, running as an independent Node
 * process (worker:email), separate from the HTTP API. Mirrors the
 * proven outbox-runtime.ts lifecycle:
 *   1. sweepExhaustedEmailDeliveries(claimBatch) — bounded crash-loop
 *      exhaustion sweep, every cycle.
 *   2. emailDeliveryCandidates(claimBatch) — bounded lock-free
 *      head-of-line discovery; claim re-verifies under row lock.
 *   3. Dispatch up to maxConcurrent claim+process ops; each re-checks
 *      shuttingDown before claiming.
 *
 * STARTUP GATE (S3a audit O2 — binding): the worker FAILS CLOSED at
 * startup when email delivery is disabled. resolveEmailEnv must return
 * enabled:true — DisabledEmailProvider must never receive deliveries.
 * Production config errors remain fatal. The versioned recipient-hash
 * keyring (D1) and secret keyring are likewise mandatory at startup.
 *
 * Concurrency & ordering: claims are row-locked + fenced — multiple
 * worker processes are safe without an advisory lock. Per-orderingKey
 * head-of-line is enforced inside the claim predicate.
 *
 * Failure model: processEmailDelivery converts expected outcomes but
 * MAY THROW on infrastructure failure — the op catches per-delivery,
 * anomaly-logs, and continues; the held claim recovers via lease expiry
 * + reclaim (or the exhaustion sweep). Shutdown: stop timer → no new
 * dispatch → drain within drainTimeoutMs → heartbeat STOPPED →
 * prisma.$disconnect(). In-flight ops at the deadline unwind on their
 * own; claims recover via lease expiry; never manual state changes.
 *
 * TIMESTAMP RULE (inherited, binding): all delivery timestamp writes are
 * SQL now() inside the S3b protocol/processing layer.
 */
import { hostname } from "node:os";
import { env } from "../config/env";
import { prisma } from "../lib/prisma";
import {
  parseEmailHashKeyring,
  type EmailHashKeyring,
} from "../lib/email-recipient-hash";
import {
  resolveEmailSecretKeyringFromEnv,
} from "../integrations/email/runtime";
import {
  createEmailProviderFromEnv,
  resolveEmailEnv,
} from "../integrations/email/runtime";
import type { EmailProvider } from "../integrations/email/types";
import {
  emailDeliveryCandidates,
  claimEmailDelivery,
  sweepExhaustedEmailDeliveries,
  type EmailDeliveryClaim,
  type EmailDeliveryClaimCandidate,
} from "./email-protocols";
import {
  processEmailDelivery,
  type EmailProcessResult,
  type EmailProcessingDeps,
} from "./email-processing";
import {
  startHeartbeat,
  type HeartbeatHandle,
  type HeartbeatStore,
} from "./heartbeat";

export interface EmailWorkerConfig {
  pollIntervalMs: number;
  claimBatch: number;
  maxConcurrent: number;
  drainTimeoutMs: number;
  workerHeartbeatMs: number;
  workerId: string;
}

export function resolveEmailWorkerConfig(workerId?: string): EmailWorkerConfig {
  return {
    pollIntervalMs: env.emailPollIntervalMs,
    claimBatch: env.emailClaimBatch,
    maxConcurrent: env.emailMaxConcurrent,
    drainTimeoutMs: env.emailDrainTimeoutMs,
    workerHeartbeatMs: env.workerHeartbeatMs,
    workerId:
      workerId ??
      (env.emailWorkerId !== ""
        ? env.emailWorkerId
        : `email-${hostname()}-${process.pid}`),
  };
}

/** Injectable protocol surface — unit tests substitute fakes. */
export interface EmailWorkerIo {
  sweep(limit: number): Promise<string[]>;
  candidates(limit: number): Promise<EmailDeliveryClaimCandidate[]>;
  claim(deliveryId: string): Promise<EmailDeliveryClaim | null>;
  process(claim: EmailDeliveryClaim): Promise<EmailProcessResult>;
}

export type EmailAnomalyLogger = (
  event: string,
  fields?: Record<string, unknown>
) => void;

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const defaultEmailAnomalyLogger: EmailAnomalyLogger = (
  event,
  fields
) => {
  console.error(
    JSON.stringify({
      event: `email_worker_${event}`,
      ts: new Date().toISOString(),
      ...fields,
    })
  );
};

export interface EmailWorkerDeps {
  config?: EmailWorkerConfig;
  io?: EmailWorkerIo;
  anomaly?: EmailAnomalyLogger;
  heartbeatStore?: HeartbeatStore;
  disconnect?: () => Promise<void>;
}

export class EmailWorkerRuntime {
  readonly config: EmailWorkerConfig;
  readonly workerId: string;
  private readonly io: EmailWorkerIo;
  private readonly anomaly: EmailAnomalyLogger;
  private readonly heartbeatStore?: HeartbeatStore;
  private readonly disconnect: () => Promise<void>;

  private heartbeat: HeartbeatHandle | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private shuttingDown = false;
  private polling = false;
  private activePoll: Promise<void> | null = null;
  private readonly inFlight = new Set<Promise<void>>();

  private constructor(deps: {
    config: EmailWorkerConfig;
    io: EmailWorkerIo;
    anomaly: EmailAnomalyLogger;
    heartbeatStore?: HeartbeatStore;
    disconnect: () => Promise<void>;
  }) {
    this.config = deps.config;
    this.workerId = deps.config.workerId;
    this.io = deps.io;
    this.anomaly = deps.anomaly;
    this.heartbeatStore = deps.heartbeatStore;
    this.disconnect = deps.disconnect;
  }

  static create(deps: EmailWorkerDeps = {}): EmailWorkerRuntime {
    const config = deps.config ?? resolveEmailWorkerConfig();
    return new EmailWorkerRuntime({
      config,
      io: deps.io ?? defaultEmailIo(config.workerId),
      anomaly: deps.anomaly ?? defaultEmailAnomalyLogger,
      heartbeatStore: deps.heartbeatStore,
      disconnect: deps.disconnect ?? (() => prisma.$disconnect()),
    });
  }

  get inFlightCount(): number {
    return this.inFlight.size;
  }

  get isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  async start(): Promise<void> {
    this.heartbeat = startHeartbeat({
      workerId: this.workerId,
      intervalMs: this.config.workerHeartbeatMs,
      store: this.heartbeatStore,
      anomaly: this.anomaly,
      role: "email-worker",
      metadataProvider: () => ({ emailInFlight: this.inFlight.size }),
    });

    this.pollTimer = setInterval(
      () => this.runPoll(),
      this.config.pollIntervalMs
    );
    this.runPoll();
  }

  private runPoll(): void {
    if (this.shuttingDown || this.polling || this.activePoll) return;
    const p = this.pollCycle()
      .catch((err) =>
        this.anomaly("poll_cycle_error", {
          workerId: this.workerId,
          error: errMsg(err),
        })
      )
      .finally(() => {
        if (this.activePoll === p) this.activePoll = null;
      });
    this.activePoll = p;
  }

  async pollCycle(): Promise<void> {
    if (this.shuttingDown || this.polling) return;
    this.polling = true;
    try {
      try {
        await this.io.sweep(this.config.claimBatch);
      } catch (err) {
        this.anomaly("sweep_error", {
          workerId: this.workerId,
          error: errMsg(err),
        });
      }
      if (this.shuttingDown) return;

      let candidates: EmailDeliveryClaimCandidate[];
      try {
        candidates = await this.io.candidates(this.config.claimBatch);
      } catch (err) {
        this.anomaly("candidate_selection_error", {
          workerId: this.workerId,
          error: errMsg(err),
        });
        return;
      }
      if (this.shuttingDown) return;

      for (const cand of candidates) {
        if (this.shuttingDown) break;
        if (this.inFlight.size >= this.config.maxConcurrent) break;
        this.dispatch(cand);
      }
    } finally {
      this.polling = false;
    }
  }

  private dispatch(cand: EmailDeliveryClaimCandidate): void {
    const tracked = (async () => {
      if (this.shuttingDown) return;
      let claim: EmailDeliveryClaim | null;
      try {
        claim = await this.io.claim(cand.id);
      } catch (err) {
        this.anomaly("claim_error", {
          workerId: this.workerId,
          deliveryId: cand.id,
          error: errMsg(err),
        });
        return;
      }
      if (!claim) return;
      try {
        const result = await this.io.process(claim);
        if (
          result.outcome === "FAILED_PERMANENT" ||
          result.outcome === "LOST_OWNERSHIP"
        ) {
          this.anomaly("process_outcome", {
            workerId: this.workerId,
            deliveryId: cand.id,
            outcome: result.outcome,
          });
        }
      } catch (err) {
        this.anomaly("process_error", {
          workerId: this.workerId,
          deliveryId: cand.id,
          error: errMsg(err),
        });
      }
    })().finally(() => {
      this.inFlight.delete(tracked);
    });
    this.inFlight.add(tracked);
  }

  async shutdown(): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }

    const drain = (async () => {
      await this.activePoll?.catch(() => undefined);
      await Promise.allSettled([...this.inFlight]);
    })();
    const drained = await Promise.race([
      drain.then(() => true),
      delay(this.config.drainTimeoutMs).then(() => false),
    ]);
    if (!drained) {
      this.anomaly("drain_deadline_exceeded", {
        workerId: this.workerId,
        inFlight: this.inFlight.size,
      });
    }

    await this.heartbeat?.stop();
    this.heartbeat = null;
    await this.disconnect();
  }
}

// ---------------------------------------------------------------------------
// Default IO + startup gate
// ---------------------------------------------------------------------------

export interface EmailWorkerRuntimeDeps {
  provider?: EmailProvider;
  processingDeps?: EmailProcessingDeps;
}

/**
 * Resolve the full worker dependency set from process.env — FAIL CLOSED:
 * throws when the provider is disabled (O2), when keyrings are missing
 * or malformed, or when production config is invalid.
 */
export function resolveEmailWorkerDeps(): {
  provider: EmailProvider;
  processingDeps: EmailProcessingDeps;
} {
  const resolution = resolveEmailEnv(process.env, env.isProduction);
  if (!resolution.enabled) {
    throw new Error(
      "[email-worker] email provider is disabled — refusing to start " +
        "(set EMAIL_PROVIDER=resend; fake is prohibited in production)"
    );
  }

  const secretKeyring = resolveEmailSecretKeyringFromEnv();
  if (!secretKeyring) {
    throw new Error(
      "[email-worker] EMAIL_SECRET_KEYS/EMAIL_SECRET_KEY_CURRENT are required"
    );
  }

  const rawHashKeys = process.env.EMAIL_HASH_KEYS ?? "";
  const rawHashCurrent = process.env.EMAIL_HASH_KEY_CURRENT ?? "";
  if (rawHashKeys.trim() === "" || rawHashCurrent.trim() === "") {
    throw new Error(
      "[email-worker] EMAIL_HASH_KEYS/EMAIL_HASH_KEY_CURRENT are required"
    );
  }
  const hashKeyring: EmailHashKeyring = parseEmailHashKeyring(
    rawHashKeys,
    rawHashCurrent
  );

  return {
    provider: createEmailProviderFromEnv(),
    processingDeps: { secretKeyring, hashKeyring },
  };
}

export function defaultEmailIo(
  workerId: string,
  deps: EmailWorkerRuntimeDeps = {}
): EmailWorkerIo {
  // Partial injection is not supported — either both are supplied
  // (tests) or the full fail-closed env resolution runs.
  const resolved =
    deps.provider && deps.processingDeps
      ? { provider: deps.provider, processingDeps: deps.processingDeps }
      : resolveEmailWorkerDeps();
  return {
    sweep: (limit) => sweepExhaustedEmailDeliveries(limit),
    candidates: (limit) => emailDeliveryCandidates(limit),
    claim: (deliveryId) =>
      claimEmailDelivery(prisma, { deliveryId, workerId }),
    process: (claim) =>
      processEmailDelivery(claim, resolved.provider, resolved.processingDeps),
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
