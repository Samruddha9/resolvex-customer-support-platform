import { describe, it, expect } from "vitest";
import { slugify, uniqueWorkspaceSlug } from "../../src/lib/slugs";

describe("slugify", () => {
  it("converts business names to URL-safe slugs", () => {
    expect(slugify("Northstar Electronics")).toBe("northstar-electronics");
    expect(slugify("  Acme, Inc.  ")).toBe("acme-inc");
    expect(slugify("A&B Solutions!")).toBe("a-b-solutions");
    expect(slugify("Café Münchner")).toBe("caf-m-nchner");
  });

  it("falls back for names with no usable characters", () => {
    expect(slugify("!!!")).toBe("workspace");
    expect(slugify("")).toBe("workspace");
  });
});

describe("uniqueWorkspaceSlug", () => {
  it("returns the base slug when available", async () => {
    await expect(
      uniqueWorkspaceSlug("Northstar Electronics", async () => false)
    ).resolves.toBe("northstar-electronics");
  });

  it("appends collision suffixes", async () => {
    const taken = new Set(["acme", "acme-2"]);
    const slug = await uniqueWorkspaceSlug("Acme", async (s) => taken.has(s));
    expect(slug).toBe("acme-3");
  });

  it("throws when no slug is available", async () => {
    await expect(
      uniqueWorkspaceSlug("Acme", async () => true)
    ).rejects.toMatchObject({ statusCode: 409, code: "SLUG_UNAVAILABLE" });
  });
});
