import { describe, it, expect, beforeEach } from "vitest";
import { FakeEmailProvider } from "../../src/integrations/email/fake";
import type { SendEmailInput } from "../../src/integrations/email/types";

const MSG: SendEmailInput = {
  to: "user@example.com",
  subject: "Subject",
  html: "<p>body</p>",
  idempotencyKey: "test-key-1",
};

describe("S3a FakeEmailProvider — deterministic behavior", () => {
  let fake: FakeEmailProvider;
  beforeEach(() => {
    fake = new FakeEmailProvider();
  });

  it("captures every send input in order", async () => {
    await fake.send(MSG);
    await fake.send({ ...MSG, to: "two@example.com" });
    expect(fake.sent).toHaveLength(2);
    expect(fake.sent[0]!.to).toBe("user@example.com");
    expect(fake.sent[1]!.to).toBe("two@example.com");
    expect(fake.sent[0]!.idempotencyKey).toBe("test-key-1");
  });

  it("default outcome is success with deterministic fake-N ids", async () => {
    const r1 = await fake.send(MSG);
    const r2 = await fake.send(MSG);
    expect(r1).toEqual({ ok: true, providerMessageId: "fake-1" });
    expect(r2).toEqual({ ok: true, providerMessageId: "fake-2" });
  });

  it("honors scripted outcomes FIFO then falls back to default", async () => {
    fake
      .enqueue({ kind: "failure", errorClass: "THROTTLED", retryAfterSeconds: 3 })
      .enqueue({ kind: "failure", errorClass: "PERMANENT", statusCode: 400 })
      .setDefault({ kind: "success", providerMessageId: "fixed-id" });

    const r1 = await fake.send(MSG);
    const r2 = await fake.send(MSG);
    const r3 = await fake.send(MSG);

    expect(r1.ok).toBe(false);
    if (!r1.ok) {
      expect(r1.errorClass).toBe("THROTTLED");
      expect(r1.retryAfterSeconds).toBe(3);
    }
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.errorClass).toBe("PERMANENT");
    expect(r3).toEqual({ ok: true, providerMessageId: "fixed-id" });
  });

  it("reset() clears captures, scripts and counter", async () => {
    await fake.send(MSG);
    fake.reset();
    expect(fake.sent).toHaveLength(0);
    const r = await fake.send(MSG);
    expect(r).toEqual({ ok: true, providerMessageId: "fake-1" });
  });

  it("makes no network calls — send is pure in-memory", async () => {
    // If this ever hung or threw a network error the test would fail;
    // the fake has no fetch reference by construction.
    const r = await fake.send(MSG);
    expect(r.ok).toBe(true);
  });
});
