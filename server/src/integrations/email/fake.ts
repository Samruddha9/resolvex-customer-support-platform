/**
 * Phase 7A S3a — deterministic fake email provider for automated tests.
 *
 * No network, no credentials, no timers unless scripted. Captures every
 * SendEmailInput for assertions and replays a scripted outcome queue.
 * Prohibited in production (enforced by runtime.ts).
 */

import type {
  EmailProvider,
  SendEmailInput,
  SendEmailResult,
} from "./types";

export type FakeOutcome =
  | { kind: "success"; providerMessageId?: string }
  | {
      kind: "failure";
      errorClass: "RETRYABLE" | "PERMANENT" | "THROTTLED" | "TIMEOUT";
      statusCode?: number;
      retryAfterSeconds?: number;
      safeMessage?: string;
    };

export class FakeEmailProvider implements EmailProvider {
  readonly name = "fake";

  /** Every send() input, in call order — assertion surface for tests. */
  readonly sent: SendEmailInput[] = [];

  private outcomes: FakeOutcome[] = [];
  private counter = 0;
  private defaultOutcome: FakeOutcome = { kind: "success" };

  /** Queue a scripted outcome; consumed FIFO. Exhausted ⇒ defaultOutcome. */
  enqueue(outcome: FakeOutcome): this {
    this.outcomes.push(outcome);
    return this;
  }

  /** Outcome used once the script is exhausted (default: success). */
  setDefault(outcome: FakeOutcome): this {
    this.defaultOutcome = outcome;
    return this;
  }

  /** Remove all scripted outcomes and captured messages. */
  reset(): this {
    this.outcomes = [];
    this.sent.length = 0;
    this.counter = 0;
    this.defaultOutcome = { kind: "success" };
    return this;
  }

  async send(input: SendEmailInput): Promise<SendEmailResult> {
    this.sent.push({ ...input, headers: input.headers ? { ...input.headers } : undefined });
    const outcome = this.outcomes.shift() ?? this.defaultOutcome;

    if (outcome.kind === "success") {
      this.counter += 1;
      return {
        ok: true,
        providerMessageId:
          outcome.providerMessageId ?? `fake-${this.counter}`,
      };
    }
    return {
      ok: false,
      errorClass: outcome.errorClass,
      statusCode: outcome.statusCode,
      retryAfterSeconds: outcome.retryAfterSeconds,
      safeMessage: outcome.safeMessage ?? `fake ${outcome.errorClass}`,
    };
  }
}
