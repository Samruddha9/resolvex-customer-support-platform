/**
 * Phase 7A S3e — webhook event worker runtime & lifecycle
 * (frozen contract Rev 3.0 §15.1).
 *
 * Dedicated EmailWebhookEvent processor, running as an independent
 * Node process (worker:webhooks), separate from the HTTP API and the
 * email-delivery worker. Mirrors email-runtime.ts lifecycle:
 *   1. sweepExhaustedWebhookEvents(claimBatch) — bounded crash-loop
 *      exhaustion sweep, every cycle.
 *   2. webhookEventCandidates(claimBatch) — bounded lock-free
 *      discovery; claim re-verifies under row lock.
 *   3. Dispatch up to maxConcurrent claim+process ops; each re-checks
 *      shuttingDown before claiming.
 *
 * STARTUP GATE (fail closed): the worker refuses to start without a
 * valid EMAIL_HASH_KEYS/EMAIL_HASH_KEY_CURRENT keyring — suppression
 * writes must never run unverifiable (§15.5 step 5, §15.6). No email
 * provider is involved: webhook processing performs suppression writes
 * only and never mutates EmailDelivery.status (D4).
 *
 * Concurrency & ordering: claims are row-locked + fenced — multiple
 * worker processes are safe without an advisory lock (§15.7). Events
 * have no orderingKey; suppression is monotonic per address (§15.7).
 *
 * Failure model: processWebhookEvent converts expected outcomes but
 * MAY THROW on infrastructure failure — the op catches per-event,
 * anomaly-logs, releases the claim as FAILED + backoff, and continues;
 * the held claim also recovers via lease expiry + reclaim. Shutdown:
 * stop timer → no new dispatch → drain within drainTimeoutMs →
 * heartbeat STOPPED → prisma.$disconnect(). In-flight ops at the
 * deadline unwind on their own; claims recover via lease expiry.
 *
 * TIMESTAMP RULE (inherited, binding): all event timestamp writes are
 * SQL now() inside the protocol/processing layer.
 */
import { hostname } from "node:os";
import { env } from "../config/env";
import { prisma } from "../lib/prisma";
import {
  parseEmailHashKeyring,
  type EmailHashKeyring,
} from "../lib/email-recipient-hash";
import {
  webhookEventCandidates,
  claimWebhookEvent,
  sweepExhaustedWebhookEvents,
  releaseWebhookClaim,
  type WebhookEventClaim,
  type WebhookEventClaimCandidate,
} from "./webhook-protocols";
import {
  processWebhookEvent,
  type WebhookProcessResult,
  type WebhookProcessingDeps,
} from "./webhook-processing";
import {
  startHeartbeat,
  type HeartbeatHandle,
  type HeartbeatStore,
} from "./heartbeat";

export interface WebhookWorkerConfig {
  pollIntervalMs: number;
  claimBatch: number;
  maxConcurrent: number;
  drainTimeoutMs: number;
  workerHeartbeatMs: number;
  workerId: string;
}

export function resolveWebhookWorkerConfig(workerId?: string): WebhookWorkerConfig {
  return {
    pollIntervalMs: env.webhookPollIntervalMs,
    claimBatch: env.webhookClaimBatch,
    maxConcurrent: env.webhookMaxConcurrent,
    drainTimeoutMs: env.webhookDrainTimeoutMs,
    workerHeartbeatMs: env.workerHeartbeatMs,
    workerId:
      workerId ??
      (env.webhookWorkerId !== ""
        ? env.webhookWorkerId
        : `webhook-${hostname()}-${process.pid}`),
  };
}

/** Injectable protocol surface — unit tests substitute fakes. */
export interface WebhookWorkerIo {
  sweep(limit: number): Promise<string[]>;
  candidates(limit: number): Promise<WebhookEventClaimCandidate[]>;
  claim(eventId: string): Promise<WebhookEventClaim | null>;
  process(claim: WebhookEventClaim): Promise<WebhookProcessResult>;
}

export type WebhookAnomalyLogger = (
  event: string,
  fields?: Record<string, unknown>
) => void;

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const defaultWebhookAnomalyLogger: WebhookAnomalyLogger = (
  event,
  fields
) => {
  console.error(
    JSON.stringify({
      event: `webhook_worker_${event}`,
      ts: new Date().toISOString(),
      ...fields,
    })
  );
};

export interface WebhookWorkerDeps {
  config?: WebhookWorkerConfig;
  io?: WebhookWorkerIo;
  anomaly?: WebhookAnomalyLogger;
  heartbeatStore?: HeartbeatStore;
  disconnect?: () => Promise<void>;
}

export class WebhookWorkerRuntime {
  readonly config: WebhookWorkerConfig;
  readonly workerId: string;
  private readonly io: WebhookWorkerIo;
  private readonly anomaly: WebhookAnomalyLogger;
  private readonly heartbeatStore?: HeartbeatStore;
  private readonly disconnect: () => Promise<void>;

  private heartbeat: HeartbeatHandle | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private shuttingDown = false;
  private polling = false;
  private activePoll: Promise<void> | null = null;
  private readonly inFlight = new Set<Promise<void>>();

  private constructor(deps: {
    config: WebhookWorkerConfig;
    io: WebhookWorkerIo;
    anomaly: WebhookAnomalyLogger;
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

  static create(deps: WebhookWorkerDeps = {}): WebhookWorkerRuntime {
    const config = deps.config ?? resolveWebhookWorkerConfig();
    return new WebhookWorkerRuntime({
      config,
      io: deps.io ?? defaultWebhookIo(config.workerId),
      anomaly: deps.anomaly ?? defaultWebhookAnomalyLogger,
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
      role: "webhook-worker",
      metadataProvider: () => ({ webhookInFlight: this.inFlight.size }),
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

      let candidates: WebhookEventClaimCandidate[];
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

  private dispatch(cand: WebhookEventClaimCandidate): void {
    const tracked = (async () => {
      if (this.shuttingDown) return;
      let claim: WebhookEventClaim | null;
      try {
        claim = await this.io.claim(cand.id);
      } catch (err) {
        this.anomaly("claim_error", {
          workerId: this.workerId,
          eventId: cand.id,
          error: errMsg(err),
        });
        return;
      }
      if (!claim) return;
      try {
        const result = await this.io.process(claim);
        if (result.outcome === "LOST_OWNERSHIP") {
          this.anomaly("process_outcome", {
            workerId: this.workerId,
            eventId: cand.id,
            outcome: result.outcome,
          });
        }
      } catch (err) {
        this.anomaly("process_error", {
          workerId: this.workerId,
          eventId: cand.id,
          error: errMsg(err),
        });
        // Release the held claim as FAILED + backoff so the event is
        // retried per the claim protocol (or terminal FAILED at
        // maxAttempts). Best-effort: a lost claim is a no-op.
        try {
          await releaseWebhookClaim(prisma, claim, {
            errorSafe: "PROCESSING_ERROR",
          });
        } catch (releaseErr) {
          this.anomaly("release_error", {
            workerId: this.workerId,
            eventId: cand.id,
            error: errMsg(releaseErr),
          });
        }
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

/**
 * Resolve the worker dependency set from process.env — FAIL CLOSED:
 * throws when the recipient-hash keyring is missing or malformed
 * (§15.5 step 5 / §15.6 — suppression writes must never run
 * unverifiable).
 */
export function resolveWebhookWorkerDeps(): WebhookProcessingDeps {
  const rawKeys = process.env.EMAIL_HASH_KEYS ?? "";
  const rawCurrent = process.env.EMAIL_HASH_KEY_CURRENT ?? "";
  if (rawKeys.trim() === "" || rawCurrent.trim() === "") {
    throw new Error(
      "[webhook-worker] EMAIL_HASH_KEYS/EMAIL_HASH_KEY_CURRENT are required"
    );
  }
  const hashKeyring: EmailHashKeyring = parseEmailHashKeyring(
    rawKeys,
    rawCurrent
  );
  return { hashKeyring };
}

export function defaultWebhookIo(
  workerId: string,
  deps: WebhookProcessingDeps = resolveWebhookWorkerDeps()
): WebhookWorkerIo {
  return {
    sweep: (limit) => sweepExhaustedWebhookEvents(limit),
    candidates: (limit) => webhookEventCandidates(limit),
    claim: (eventId) => claimWebhookEvent(prisma, { eventId, workerId }),
    process: (claim) => processWebhookEvent(claim, deps),
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
