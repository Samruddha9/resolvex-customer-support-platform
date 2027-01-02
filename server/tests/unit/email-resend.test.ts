import { describe, it, expect, vi, afterEach } from "vitest";
import { ResendEmailProvider } from "../../src/integrations/email/resend";
import type { SendEmailInput } from "../../src/integrations/email/types";

const BASE: SendEmailInput = {
  to: "customer@example.com",
  subject: "Hello",
  html: "<p>hi</p>",
};

function providerWith(fetchImpl: typeof fetch) {
  return new ResendEmailProvider({
    apiKey: "re_test_key",
    from: "ResolveX <support@example.com>",
    timeoutMs: 5_000,
    fetchImpl,
  });
}

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

afterEach(() => vi.restoreAllMocks());

describe("S3a Resend adapter — request construction", () => {
  it("POSTs to /emails with bearer auth, JSON body and default from", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { id: "msg_1" }));
    const p = providerWith(fetchMock as unknown as typeof fetch);
    const r = await p.send(BASE);
    expect(r).toEqual({ ok: true, providerMessageId: "msg_1" });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer re_test_key");
    const body = JSON.parse(init.body as string);
    expect(body.from).toBe("ResolveX <support@example.com>");
    expect(body.to).toEqual(["customer@example.com"]);
    expect(body.subject).toBe("Hello");
    expect(body.html).toBe("<p>hi</p>");
  });

  it("sends Idempotency-Key header when provided and respects per-message from", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { id: "m" }));
    const p = providerWith(fetchMock as unknown as typeof fetch);
    await p.send({ ...BASE, from: "Other <o@x.com>", idempotencyKey: "k-123" });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers["Idempotency-Key"]).toBe("k-123");
    expect(JSON.parse(init.body as string).from).toBe("Other <o@x.com>");
  });

  it("rejects idempotency keys over 256 chars without calling fetch", async () => {
    const fetchMock = vi.fn();
    const p = providerWith(fetchMock as unknown as typeof fetch);
    const r = await p.send({ ...BASE, idempotencyKey: "x".repeat(257) });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errorClass).toBe("PERMANENT");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("S3a Resend adapter — success mapping", () => {
  it("returns providerMessageId from id field", async () => {
    const p = providerWith(
      vi.fn().mockResolvedValue(jsonResponse(200, { id: "abc" })) as unknown as typeof fetch
    );
    expect(await p.send(BASE)).toEqual({ ok: true, providerMessageId: "abc" });
  });

  it("returns null providerMessageId when id absent", async () => {
    const p = providerWith(
      vi.fn().mockResolvedValue(jsonResponse(200, {})) as unknown as typeof fetch
    );
    expect(await p.send(BASE)).toEqual({ ok: true, providerMessageId: null });
  });

  it("treats malformed 200 body as RETRYABLE", async () => {
    const p = providerWith(
      vi.fn().mockResolvedValue(
        new Response("not-json", { status: 200 })
      ) as unknown as typeof fetch
    );
    const r = await p.send(BASE);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errorClass).toBe("RETRYABLE");
      expect(r.statusCode).toBe(200);
    }
  });
});

describe("S3a Resend adapter — error classification", () => {
  async function classify(status: number, body: unknown = {}, headers: Record<string, string> = {}) {
    const p = providerWith(
      vi.fn().mockResolvedValue(jsonResponse(status, body, headers)) as unknown as typeof fetch
    );
    const r = await p.send(BASE);
    expect(r.ok).toBe(false);
    return r.ok ? null : r;
  }

  it("429 → THROTTLED with retryAfterSeconds", async () => {
    const r = await classify(429, { name: "rate_limit_exceeded" }, { "retry-after": "7" });
    expect(r?.errorClass).toBe("THROTTLED");
    expect(r?.retryAfterSeconds).toBe(7);
    expect(r?.statusCode).toBe(429);
  });

  it("409 concurrent_idempotent_requests → RETRYABLE", async () => {
    const r = await classify(409, { name: "concurrent_idempotent_requests" });
    expect(r?.errorClass).toBe("RETRYABLE");
  });

  it("409 invalid_idempotent_request → PERMANENT", async () => {
    const r = await classify(409, { name: "invalid_idempotent_request" });
    expect(r?.errorClass).toBe("PERMANENT");
  });

  it("400/401/403/404/422 → PERMANENT", async () => {
    for (const s of [400, 401, 403, 404, 422]) {
      const r = await classify(s, { name: "validation_error" });
      expect(r?.errorClass).toBe("PERMANENT");
    }
  });

  it("500/502/503 → RETRYABLE", async () => {
    for (const s of [500, 502, 503]) {
      const r = await classify(s, { name: "internal_error" });
      expect(r?.errorClass).toBe("RETRYABLE");
    }
  });

  it("non-JSON error body still classifies on status", async () => {
    const p = providerWith(
      vi.fn().mockResolvedValue(new Response("oops", { status: 500 })) as unknown as typeof fetch
    );
    const r = await p.send(BASE);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errorClass).toBe("RETRYABLE");
  });

  it("safeMessage never contains the API key or provider free-text", async () => {
    const p = providerWith(
      vi.fn().mockResolvedValue(
        jsonResponse(400, { name: "validation_error", message: "bad address re_test_key" })
      ) as unknown as typeof fetch
    );
    const r = await p.send(BASE);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.safeMessage).not.toContain("re_test_key");
      expect(r.safeMessage).not.toContain("bad address");
    }
  });
});

describe("S3a Resend adapter — transport failures", () => {
  it("AbortSignal timeout → TIMEOUT", async () => {
    const timeoutErr = new Error("The operation timed out");
    timeoutErr.name = "TimeoutError";
    const p = providerWith(
      vi.fn().mockRejectedValue(timeoutErr) as unknown as typeof fetch
    );
    const r = await p.send(BASE);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errorClass).toBe("TIMEOUT");
  });

  it("generic network failure → RETRYABLE", async () => {
    const p = providerWith(
      vi.fn().mockRejectedValue(new Error("ECONNRESET")) as unknown as typeof fetch
    );
    const r = await p.send(BASE);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errorClass).toBe("RETRYABLE");
  });
});
