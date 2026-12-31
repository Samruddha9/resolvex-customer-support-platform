import { describe, it, expect } from "vitest";
import {
  parseIdempotencyKey,
  publicBusinessParamsSchema,
  publicSubmissionSchema,
} from "../../src/modules/public/public.schemas";
import {
  normalizeSubmission,
  submissionRequestHash,
} from "../../src/modules/public/public.service";
import { AppError } from "../../src/middleware/error-handler";

const validSubmission = {
  name: "Ada Lovelace",
  email: "ada@example.com",
  subject: "Login issue",
  description: "Cannot log in to the dashboard",
};

describe("publicSubmissionSchema", () => {
  it("accepts a minimal valid payload", () => {
    const parsed = publicSubmissionSchema.parse(validSubmission);
    expect(parsed.name).toBe("Ada Lovelace");
    expect(parsed.email).toBe("ada@example.com");
    expect(parsed.category).toBeUndefined();
  });

  it("trims fields and accepts optional/null category", () => {
    const parsed = publicSubmissionSchema.parse({
      ...validSubmission,
      name: "  Ada  ",
      subject: "  Help  ",
      description: "  Body  ",
      category: "TECHNICAL",
    });
    expect(parsed.name).toBe("Ada");
    expect(parsed.subject).toBe("Help");
    expect(parsed.description).toBe("Body");
    expect(parsed.category).toBe("TECHNICAL");

    expect(publicSubmissionSchema.parse({ ...validSubmission, category: null }).category).toBeNull();
  });

  it("rejects missing or empty required fields", () => {
    expect(() => publicSubmissionSchema.parse({ ...validSubmission, name: "  " })).toThrow();
    expect(() => publicSubmissionSchema.parse({ ...validSubmission, subject: "" })).toThrow();
    expect(() => publicSubmissionSchema.parse({ ...validSubmission, description: "   " })).toThrow();
    expect(() =>
      publicSubmissionSchema.parse({ email: "a@b.com", subject: "s", description: "d" })
    ).toThrow();
  });

  it("rejects invalid email addresses", () => {
    expect(() =>
      publicSubmissionSchema.parse({ ...validSubmission, email: "not-an-email" })
    ).toThrow();
    expect(() =>
      publicSubmissionSchema.parse({ ...validSubmission, email: "   " })
    ).toThrow();
  });

  it("rejects privileged and unknown fields", () => {
    for (const extra of [
      { priority: "URGENT" },
      { assigneeId: "mem_1" },
      { status: "RESOLVED" },
      { businessId: "biz_1" },
      { customerId: "cust_1" },
      { assignee: "x" },
      { createdByUserId: "usr_1" },
      { unknown: true },
    ]) {
      expect(() =>
        publicSubmissionSchema.parse({ ...validSubmission, ...extra })
      ).toThrow();
    }
  });

  it("rejects invalid category values", () => {
    expect(() =>
      publicSubmissionSchema.parse({ ...validSubmission, category: "NOPE" })
    ).toThrow();
  });
});

describe("publicBusinessParamsSchema", () => {
  it("accepts a slug and rejects empty/oversized values", () => {
    expect(publicBusinessParamsSchema.parse({ businessSlug: "acme" }).businessSlug).toBe("acme");
    expect(() => publicBusinessParamsSchema.parse({ businessSlug: "" })).toThrow();
    expect(() =>
      publicBusinessParamsSchema.parse({ businessSlug: "x".repeat(201) })
    ).toThrow();
  });
});

describe("parseIdempotencyKey", () => {
  it("accepts 16-128 char keys of letters, numbers, hyphens and underscores", () => {
    expect(parseIdempotencyKey("Key-123_abc-def_456")).toBe("Key-123_abc-def_456");
    expect(parseIdempotencyKey("AbC-Def_123-4567")).toBe("AbC-Def_123-4567");
    expect(parseIdempotencyKey("a".repeat(16))).toBe("a".repeat(16));
    expect(parseIdempotencyKey("a".repeat(128))).toHaveLength(128);
  });

  it("rejects missing, short, oversized, and invalid-character keys", () => {
    for (const bad of [
      undefined,
      null,
      "",
      "short",
      "a".repeat(15),
      "a".repeat(129),
      " leading-space-1234",
      "trailing-space-1234 ",
      "has space inside12",
      "tab\tkey-123456789",
      "has.dot-123456789",
      "has!bang-123456789",
      "café-key-12345678",
      "x".repeat(256),
      123,
    ]) {
      expect(() => parseIdempotencyKey(bad)).toThrow(AppError);
    }
  });

  it("throws a 400 VALIDATION_ERROR", () => {
    try {
      parseIdempotencyKey("");
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).statusCode).toBe(400);
      expect((err as AppError).code).toBe("VALIDATION_ERROR");
    }
  });
});

describe("normalizeSubmission / submissionRequestHash", () => {
  const base = normalizeSubmission(
    publicSubmissionSchema.parse(validSubmission)
  );

  it("trims, lowercases email, and preserves other casing", () => {
    const normalized = normalizeSubmission(
      publicSubmissionSchema.parse({
        name: "  Ada LOVELACE ",
        email: "  ADA@Example.COM ",
        subject: "  Login ISSUE ",
        description: "  Cannot Log In  ",
      })
    );
    expect(normalized).toEqual({
      name: "Ada LOVELACE",
      email: "ada@example.com",
      subject: "Login ISSUE",
      description: "Cannot Log In",
      category: null,
    });
  });

  it("treats omitted and null category as equivalent for hashing", () => {
    const omitted = normalizeSubmission(publicSubmissionSchema.parse(validSubmission));
    const explicitNull = normalizeSubmission(
      publicSubmissionSchema.parse({ ...validSubmission, category: null })
    );
    expect(submissionRequestHash(omitted)).toBe(submissionRequestHash(explicitNull));
  });

  it("produces identical hashes for normalization-equivalent payloads", () => {
    const a = normalizeSubmission(
      publicSubmissionSchema.parse({ ...validSubmission, email: "ADA@EXAMPLE.COM" })
    );
    const b = normalizeSubmission(
      publicSubmissionSchema.parse({ ...validSubmission, email: " ada@example.com " })
    );
    expect(submissionRequestHash(a)).toBe(submissionRequestHash(b));
    expect(base.email).toBe("ada@example.com");
  });

  it("changes the hash when any normalized field changes", () => {
    const variants = [
      { ...validSubmission, name: "Grace Hopper" },
      { ...validSubmission, email: "grace@example.com" },
      { ...validSubmission, subject: "Other" },
      { ...validSubmission, description: "Different body" },
      { ...validSubmission, category: "BILLING" },
    ];
    for (const variant of variants) {
      const normalized = normalizeSubmission(publicSubmissionSchema.parse(variant));
      expect(submissionRequestHash(normalized)).not.toBe(submissionRequestHash(base));
    }
  });
});
