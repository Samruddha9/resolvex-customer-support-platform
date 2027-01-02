/**
 * Phase 7A S3a — Resend provider adapter (native fetch, no SDK).
 *
 * POST https://api.resend.com/emails with `Authorization: Bearer` and an
 * optional `Idempotency-Key` header (verified semantics: ≤256 chars, 24h
 * dedup window, identical payload required; 409 invalid_idempotent_request
 * on key reuse with different body; 409 concurrent_idempotent_requests while
 * the first request is in flight; 429 carries `retry-after` seconds and
 * `ratelimit-*` headers; team default 10 req/s).
 *
 * Failure classification (frozen contract §4 vocabulary):
 *   429                                  → THROTTLED (+ retryAfterSeconds)
 *   409 concurrent_idempotent_requests   → RETRYABLE
 *   409 invalid_idempotent_request       → PERMANENT (client bug, not transient)
 *   other 4xx                            → PERMANENT
 *   5xx / network error                  → RETRYABLE
 *   AbortSignal timeout                  → TIMEOUT
 *   200 with malformed body              → RETRYABLE (conservative;
 *                                          at-least-once tolerates resend)
 *
 * The API key is used only in the Authorization header and is never
 * logged, returned, or embedded in safeMessage.
 */

import type {
  EmailProvider,
  EmailProviderErrorClass,
  SendEmailInput,
  SendEmailResult,
} from "./types";

const RESEND_ENDPOINT = "https://api.resend.com/emails";

export interface ResendAdapterConfig {
  apiKey: string;
  /** Default sender; per-message `from` overrides. */
  from: string;
  /** Per-request timeout (ms). */
  timeoutMs: number;
  /** Injectable for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

interface ResendErrorBody {
  statusCode?: number;
  name?: string;
  message?: string;
}

function safeMessage(status: number | undefined, detail: string): string {
  // Provider `name`/`message` may echo request content — keep only the
  // machine name and status; never forward free-text provider messages.
  return `resend ${status ?? "network"}: ${detail}`.slice(0, 200);
}

function classifyStatus(
  status: number,
  errorName: string | undefined
): EmailProviderErrorClass {
  if (status === 429) return "THROTTLED";
  if (status === 409) {
    return errorName === "concurrent_idempotent_requests"
      ? "RETRYABLE"
      : "PERMANENT";
  }
  if (status >= 400 && status < 500) return "PERMANENT";
  return "RETRYABLE";
}

function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header.trim());
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

export class ResendEmailProvider implements EmailProvider {
  readonly name = "resend";
  private readonly apiKey: string;
  private readonly from: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(config: ResendAdapterConfig) {
    this.apiKey = config.apiKey;
    this.from = config.from;
    this.timeoutMs = config.timeoutMs;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  async send(input: SendEmailInput): Promise<SendEmailResult> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      "Content-Type": "application/json",
    };
    if (input.idempotencyKey) {
      if (input.idempotencyKey.length > 256) {
        return {
          ok: false,
          errorClass: "PERMANENT",
          safeMessage: "resend: idempotency key exceeds 256 characters",
        };
      }
      headers["Idempotency-Key"] = input.idempotencyKey;
    }

    const body = {
      from: input.from ?? this.from,
      to: [input.to],
      subject: input.subject,
      ...(input.html !== undefined ? { html: input.html } : {}),
      ...(input.text !== undefined ? { text: input.text } : {}),
    };

    let response: Response;
    try {
      response = await this.fetchImpl(RESEND_ENDPOINT, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const isTimeout =
        err instanceof Error &&
        (err.name === "TimeoutError" || err.name === "AbortError");
      return {
        ok: false,
        errorClass: isTimeout ? "TIMEOUT" : "RETRYABLE",
        safeMessage: safeMessage(
          undefined,
          isTimeout ? "request timed out" : "network error"
        ),
      };
    }

    if (response.status === 200) {
      let payload: { id?: unknown };
      try {
        payload = (await response.json()) as { id?: unknown };
      } catch {
        return {
          ok: false,
          errorClass: "RETRYABLE",
          statusCode: 200,
          safeMessage: safeMessage(200, "malformed success response"),
        };
      }
      return {
        ok: true,
        providerMessageId:
          typeof payload.id === "string" && payload.id.length > 0
            ? payload.id
            : null,
      };
    }

    let errorName: string | undefined;
    try {
      const errBody = (await response.json()) as ResendErrorBody;
      errorName = typeof errBody.name === "string" ? errBody.name : undefined;
    } catch {
      // Non-JSON error body — classification still proceeds on status.
    }

    return {
      ok: false,
      errorClass: classifyStatus(response.status, errorName),
      statusCode: response.status,
      retryAfterSeconds:
        response.status === 429
          ? parseRetryAfter(response.headers.get("retry-after"))
          : undefined,
      safeMessage: safeMessage(response.status, errorName ?? "send failed"),
    };
  }
}
