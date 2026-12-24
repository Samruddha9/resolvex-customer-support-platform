import { describe, it, expect } from "vitest";
import { passwordSchema, hashPassword, verifyPassword } from "../../src/lib/passwords";

describe("password policy", () => {
  it("accepts 8-128 character passwords", () => {
    expect(passwordSchema.safeParse("abcdefgh").success).toBe(true);
    expect(passwordSchema.safeParse("a".repeat(128)).success).toBe(true);
  });

  it("rejects too-short and too-long passwords", () => {
    expect(passwordSchema.safeParse("abcdefg").success).toBe(false);
    expect(passwordSchema.safeParse("a".repeat(129)).success).toBe(false);
  });

  it("rejects empty and whitespace-only passwords", () => {
    expect(passwordSchema.safeParse("").success).toBe(false);
    expect(passwordSchema.safeParse("        ").success).toBe(false);
    expect(passwordSchema.safeParse("\t\n ").success).toBe(false);
  });

  it("does not require character classes", () => {
    expect(passwordSchema.safeParse("aaaaaaaa").success).toBe(true);
    expect(passwordSchema.safeParse("12345678").success).toBe(true);
  });
});

describe("argon2id hashing", () => {
  it("hashes and verifies a password", async () => {
    const hash = await hashPassword("correct horse battery");
    expect(hash).toMatch(/^\$argon2id\$/);
    await expect(verifyPassword(hash, "correct horse battery")).resolves.toBe(true);
    await expect(verifyPassword(hash, "wrong password")).resolves.toBe(false);
  });
});
