/**
 * Phase 7A S2c — outbox worker runtime & lifecycle.
 *
 * Dedicated NotificationOutboxEvent processor, running as an independent
 * Node process (worker:outbox), separate from the HTTP API. Each poll
 * cycle:
 *   1. sweepExhaustedOutboxEvents(claimBatch) — bounded crash-loop
 *      exhaustion sweep, every cycle (S2b-3 contract).
 *   2. outboxCandidates(claimBatch) — bounded lock-free head-of-line
 *      discovery; claim re-verifies under row lock.
 *   3. Dispatch up to maxConcurrent claim+process operations. Each op
 *      re-checks shuttingDown immediately before claiming, so shutdown
 *      prevents new claims even from an already-running poll cycle.
 *
 * Concurrency & ordering: claims are per-event row-locked + fenced
 * (S2b-1), so multiple worker processes are safe WITHOUT an advisory
 * lock. Per-ticket head-of-line is enforced inside the claim predicate
 * — two workers can never hold the same ticket's events at once, and
 * sequential same-ticket processing falls out of terminal transitions.
 *
 * Failure model: processOutboxClaim converts expected outcomes but MAY
 * THROW on infrastructure failure — the op catches per-event, anomaly-
 * logs, and continues; the held claim recovers via lease expiry +
 * reclaim (or the exhaustion sweep). Poll cycles never overlap
 * (polling/activePoll guards). Shutdown: stop timer → no new dispatch →
 * drain active poll cycle + in-flight ops within drainTimeoutMs →
 * heartbeat STOPPED → prisma.$disconnect(). Ops still in flight at the
 * deadline are left to unwind — their transactions abort on disconnect
 * and claims recover via lease expiry; never manual state changes.
 *
 * TIMESTAMP RULE (inherited, binding): all outbox timestamp writes are
 * SQL now() inside the S2b protocol/processing layer — this runtime
 * never writes outbox timestamps itself.
 */
import { hostname } from "node:os";
import { env } from "../config/env";
import { prisma } from "../lib/prisma";
import {
  outboxCandidates,
  claimOutboxEvent,
  sweepExhaustedOutboxEvents,
  type OutboxClaim,
  type OutboxClaimCandidate,
} from "./outbox-protocols";
import {
  processOutboxClaim,
  type OutboxProcessResult,
} from "./outbox-processing";
import {
  startHeartbeat,
  type HeartbeatHandle,
  type HeartbeatStore,
} from "./heartbeat";

export interface OutboxWorkerConfig {
  pollIntervalMs: number;
  claimBatch: number;
  maxConcurrent: number;
  drainTimeoutMs: number;
  workerHeartbeatMs: number;
  workerId: string;
}

export function resolveOutboxWorkerConfig(
  workerId?: string
): OutboxWorkerConfig {
  return {
    pollIntervalMs: env.outboxPollIntervalMs,
    claimBatch: env.outboxClaimBatch,
    maxConcurrent: env.outboxMaxConcurrent,
    drainTimeoutMs: env.outboxDrainTimeoutMs,
    workerHeartbeatMs: env.workerHeartbeatMs,
    workerId:
      workerId ??
      (env.outboxWorkerId !== ""
        ? env.outboxWorkerId
        : `outbox-${hostname()}-${process.pid}`),
  };
}

/** Injectable protocol surface — unit tests substitute fakes. */
export interface OutboxWorkerIo {
  sweep(limit: number): Promise<string[]>;
  candidates(limit: number): Promise<OutboxClaimCandidate[]>;
  claim(eventId: string): Promise<OutboxClaim | null>;
  process(claim: OutboxClaim): Promise<OutboxProcessResult>;
}

export function defaultOutboxIo(workerId: string): OutboxWorkerIo {
  return {
    sweep: (limit) => sweepExhaustedOutboxEvents(limit),
    candidates: (limit) => outboxCandidates(limit),
    claim: (eventId) => claimOutboxEvent(prisma, { eventId, workerId }),
    process: (claim) => processOutboxClaim(claim),
  };
}

export type OutboxAnomalyLogger = (
  event: string,
  fields?: Record<string, unknown>
) => void;

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const defaultOutboxAnomalyLogger: OutboxAnomalyLogger = (
  event,
  fields
) => {
  console.error(
    JSON.stringify({
      event: `outbox_worker_${event}`,
      ts: new Date().toISOString(),
      ...fields,
    })
  );
};

export interface OutboxWorkerDeps {
  config?: OutboxWorkerConfig;
  io?: OutboxWorkerIo;
  anomaly?: OutboxAnomalyLogger;
  heartbeatStore?: HeartbeatStore;
  disconnect?: () => Promise<void>;
}

export class OutboxWorkerRuntime {
  readonly config: OutboxWorkerConfig;
  readonly workerId: string;
  private readonly io: OutboxWorkerIo;
  private readonly anomaly: OutboxAnomalyLogger;
  private readonly heartbeatStore?: HeartbeatStore;
  private readonly disconnect: () => Promise<void>;

  private heartbeat: HeartbeatHandle | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private shuttingDown = false;
  /** Reentrancy guard for direct pollCycle() calls. */
  private polling = false;
  /** In-flight discovery cycle (set by runPoll) — awaited by shutdown. */
  private activePoll: Promise<void> | null = null;
  private readonly inFlight = new Set<Promise<void>>();

  private constructor(deps: {
    config: OutboxWorkerConfig;
    io: OutboxWorkerIo;
    anomaly: OutboxAnomalyLogger;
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

  static create(deps: OutboxWorkerDeps = {}): OutboxWorkerRuntime {
    const config = deps.config ?? resolveOutboxWorkerConfig();
    return new OutboxWorkerRuntime({
      config,
      io: deps.io ?? defaultOutboxIo(config.workerId),
      anomaly: deps.anomaly ?? defaultOutboxAnomalyLogger,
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

  /** Start heartbeat + poll timer; first cycle runs immediately. */
  async start(): Promise<void> {
    this.heartbeat = startHeartbeat({
      workerId: this.workerId,
      intervalMs: this.config.workerHeartbeatMs,
      store: this.heartbeatStore,
      anomaly: this.anomaly,
      role: "outbox-worker",
      metadataProvider: () => ({ outboxInFlight: this.inFlight.size }),
    });

    this.pollTimer = setInterval(
      () => this.runPoll(),
      this.config.pollIntervalMs
    );
    this.runPoll();
  }

  /** Timer-driven entry — skips while a cycle is still running. */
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

  /**
   * One discovery cycle: sweep → candidates → bounded dispatch.
   * Public so tests can drive cycles deterministically; the `polling`
   * flag makes overlapping invocations no-ops.
   */
  async pollCycle(): Promise<void> {
    if (this.shuttingDown || this.polling) return;
    this.polling = true;
    try {
      // 1. Bounded exhaustion sweep — every cycle (S2b-3 contract).
      try {
        await this.io.sweep(this.config.claimBatch);
      } catch (err) {
        this.anomaly("sweep_error", {
          workerId: this.workerId,
          error: errMsg(err),
        });
      }
      if (this.shuttingDown) return;

      // 2. Bounded head-of-line candidate discovery.
      let candidates: OutboxClaimCandidate[];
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

      // 3. Dispatch claim+process ops up to the concurrency bound.
      for (const cand of candidates) {
        if (this.shuttingDown) break;
        if (this.inFlight.size >= this.config.maxConcurrent) break;
        this.dispatch(cand);
      }
    } finally {
      this.polling = false;
    }
  }

  private dispatch(cand: OutboxClaimCandidate): void {
    const tracked = (async () => {
      // Last-moment shutdown gate: no new claims once shutdown begins,
      // even for ops dispatched by an already-running poll cycle.
      if (this.shuttingDown) return;
      let claim: OutboxClaim | null;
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
      // null ⇒ lost race / exhausted / no longer head — benign skip.
      if (!claim) return;
      try {
        const result = await this.io.process(claim);
        if (
          result.outcome === "FAILED" ||
          result.outcome === "LOST_OWNERSHIP"
        ) {
          this.anomaly("process_outcome", {
            workerId: this.workerId,
            eventId: cand.id,
            outcome: result.outcome,
          });
        }
      } catch (err) {
        // Infrastructure failure: the claim stays PROCESSING under this
        // worker until lease expiry, then reclaim/sweep recovers it.
        // Never let one event kill the loop.
        this.anomaly("process_error", {
          workerId: this.workerId,
          eventId: cand.id,
          error: errMsg(err),
        });
      }
    })().finally(() => {
      this.inFlight.delete(tracked);
    });
    this.inFlight.add(tracked);
  }

  /**
   * Graceful shutdown: stop new polls/dispatches, drain the active
   * discovery cycle and in-flight ops within drainTimeoutMs, write
   * heartbeat STOPPED, disconnect Prisma. Idempotent. Ops still in
   * flight at the deadline unwind on their own — their claims recover
   * via lease expiry + reclaim (S2b protocol), never manual writes.
   */
  async shutdown(): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }

    const drain = (async () => {
      // The ops snapshot is taken AFTER the active poll settles, so ops
      // it dispatched are included; no new ops can appear afterwards
      // (shuttingDown gates every dispatch path).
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

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
