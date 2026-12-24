import { describe, it, expect } from "vitest";
import { generateToken, hashToken } from "../../src/lib/tokens";

describe("token utilities", () => {
  it("generates unique URL-safe opaque tokens", () => {
    const a = generateToken();
    const b = generateToken();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]+$/);
    // 32 bytes -> 43 base64url chars
    expect(a.length).toBe(43);
  });

  it("hashes tokens deterministically with SHA-256", () => {
    const token = generateToken();
    const hash = hashToken(token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(token)).toBe(hash);
    expect(hashToken(generateToken())).not.toBe(hash);
  });
});
