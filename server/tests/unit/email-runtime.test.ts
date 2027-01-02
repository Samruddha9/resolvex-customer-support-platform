import { describe, it, expect, beforeEach } from "vitest";
import { randomBytes } from "node:crypto";
import { FakeEmailProvider } from "../../src/integrations/email/fake";
import { resolveEmailEnv, createEmailProviderFromEnv } from "../../src/integrations/email/runtime";

const KEY = randomBytes(32).toString("base64");
const VALID = {
  EMAIL_PROVIDER: "resend",
  RESEND_API_KEY: "re_x",
  EMAIL_FROM: "ResolveX <s@x.com>",
  EMAIL_SECRET_KEYS: `v1=${KEY}`,
  EMAIL_SECRET_KEY_CURRENT: "v1",
} as const;

describe("S3a email runtime — env resolution (fail-closed)", () => {
  it("unset provider ⇒ disabled outside production", () => {
    expect(resolveEmailEnv({}, false)).toEqual({ enabled: false });
    expect(resolveEmailEnv({ EMAIL_PROVIDER: "" }, false)).toEqual({ enabled: false });
  });

  it("production refuses unset/empty provider", () => {
    expect(() => resolveEmailEnv({}, true)).toThrow(/EMAIL_PROVIDER/);
    expect(() => resolveEmailEnv({ EMAIL_PROVIDER: "" }, true)).toThrow(/EMAIL_PROVIDER/);
  });

  it("malformed EMAIL_PROVIDER rejected", () => {
    expect(() => resolveEmailEnv({ EMAIL_PROVIDER: "smtp" }, false)).toThrow(/EMAIL_PROVIDER/);
  });

  it("fake prohibited in production", () => {
    expect(() =>
      resolveEmailEnv({ ...VALID, EMAIL_PROVIDER: "fake" }, true)
    ).toThrow(/prohibited in production/);
  });

  it("fake allowed outside production with keyring + from", () => {
    const r = resolveEmailEnv({ ...VALID, EMAIL_PROVIDER: "fake" }, false);
    expect(r.enabled).toBe(true);
    if (r.enabled) expect(r.config.provider).toBe("fake");
  });

  it("resend requires RESEND_API_KEY", () => {
    const { RESEND_API_KEY: _omit, ...rest } = VALID;
    expect(() => resolveEmailEnv(rest, false)).toThrow(/RESEND_API_KEY/);
  });

  it("requires EMAIL_FROM for any enabled provider", () => {
    const { EMAIL_FROM: _omit, ...rest } = VALID;
    expect(() => resolveEmailEnv(rest, false)).toThrow(/EMAIL_FROM/);
  });

  it("requires secret keyring when provider enabled", () => {
    const { EMAIL_SECRET_KEYS: _a, EMAIL_SECRET_KEY_CURRENT: _b, ...rest } = VALID;
    expect(() => resolveEmailEnv(rest, false)).toThrow(/EMAIL_SECRET_KEYS/);
  });

  it("rejects malformed keyring even with provider set", () => {
    expect(() =>
      resolveEmailEnv({ ...VALID, EMAIL_SECRET_KEYS: "bogus" }, false)
    ).toThrow();
  });

  it("valid resend config resolves with defaults", () => {
    const r = resolveEmailEnv(VALID, false);
    expect(r.enabled).toBe(true);
    if (r.enabled && r.config.provider === "resend") {
      expect(r.config.resendApiKey).toBe("re_x");
      expect(r.config.sendTimeoutMs).toBe(10_000);
      expect(r.config.secretKeyring.currentVersion).toBe("v1");
    }
  });

  it("EMAIL_SEND_TIMEOUT_MS validated as positive integer", () => {
    expect(() =>
      resolveEmailEnv({ ...VALID, EMAIL_SEND_TIMEOUT_MS: "abc" }, false)
    ).toThrow(/positive integer/);
    expect(() =>
      resolveEmailEnv({ ...VALID, EMAIL_SEND_TIMEOUT_MS: "0" }, false)
    ).toThrow(/positive integer/);
    const r = resolveEmailEnv({ ...VALID, EMAIL_SEND_TIMEOUT_MS: "2500" }, false);
    if (r.enabled) expect(r.config.sendTimeoutMs).toBe(2500);
  });
});

describe("S3a email runtime — provider factory", () => {
  beforeEach(() => {
    delete process.env.EMAIL_PROVIDER;
    delete process.env.RESEND_API_KEY;
    delete process.env.EMAIL_FROM;
    delete process.env.EMAIL_SECRET_KEYS;
    delete process.env.EMAIL_SECRET_KEY_CURRENT;
  });

  it("disabled outside production ⇒ disabled provider that fails sends", async () => {
    const p = createEmailProviderFromEnv();
    expect(p.name).toBe("disabled");
    const r = await p.send({ to: "a@b.c", subject: "s" });
    expect(r.ok).toBe(false);
  });

  it("fake env ⇒ FakeEmailProvider with capture", async () => {
    process.env.EMAIL_PROVIDER = "fake";
    process.env.EMAIL_FROM = "T <t@x.com>";
    process.env.EMAIL_SECRET_KEYS = `v1=${KEY}`;
    process.env.EMAIL_SECRET_KEY_CURRENT = "v1";
    const p = createEmailProviderFromEnv();
    expect(p).toBeInstanceOf(FakeEmailProvider);
    await p.send({ to: "a@b.c", subject: "s", text: "hi" });
    expect((p as FakeEmailProvider).sent).toHaveLength(1);
  });
});
