import { describe, it, expect } from "vitest";
import {
  HEALTH_MAX_AGE_MS,
  INSTREAM_CHUNK_BYTES,
  MAX_SCAN_BYTES,
  MAX_SCAN_RESPONSE_BYTES,
  SIGNATURE_MAX_AGE_MS,
  parseStrictUtcTimestamp,
} from "../../src/integrations/scanner/types";

describe("scanner constants (contract v0.2 §10.2)", () => {
  it("pins the fixed contract values", () => {
    expect(MAX_SCAN_BYTES).toBe(10_485_760);
    expect(INSTREAM_CHUNK_BYTES).toBe(65_536);
    expect(MAX_SCAN_RESPONSE_BYTES).toBe(4 * 1024);
    expect(HEALTH_MAX_AGE_MS).toBe(90_000);
    expect(SIGNATURE_MAX_AGE_MS).toBe(24 * 60 * 60 * 1000);
  });
});

describe("parseStrictUtcTimestamp (§8.4)", () => {
  it("accepts strict UTC ISO-8601 with Z", () => {
    const d = parseStrictUtcTimestamp("2026-12-31T12:00:00.000Z");
    expect(d).not.toBeNull();
    expect(d!.toISOString()).toBe("2026-12-31T12:00:00.000Z");
  });

  it("accepts fractional seconds and no-fraction forms", () => {
    expect(parseStrictUtcTimestamp("2026-12-31T12:00:00Z")).not.toBeNull();
    expect(parseStrictUtcTimestamp("2026-12-31T12:00:00.5Z")).not.toBeNull();
    expect(parseStrictUtcTimestamp("2026-12-31T12:00:00.123456789Z")).not.toBeNull();
  });

  it("rejects non-UTC offsets and local time", () => {
    expect(parseStrictUtcTimestamp("2026-12-31T12:00:00+00:00")).toBeNull();
    expect(parseStrictUtcTimestamp("2026-12-31T12:00:00-05:00")).toBeNull();
    expect(parseStrictUtcTimestamp("2026-12-31 12:00:00")).toBeNull();
    expect(parseStrictUtcTimestamp("2026-12-31T12:00:00")).toBeNull();
  });

  it("rejects impossible calendar dates and out-of-range fields", () => {
    expect(parseStrictUtcTimestamp("2026-02-30T12:00:00Z")).toBeNull();
    expect(parseStrictUtcTimestamp("2026-13-01T12:00:00Z")).toBeNull();
    expect(parseStrictUtcTimestamp("2026-12-31T25:00:00Z")).toBeNull();
    expect(parseStrictUtcTimestamp("2026-12-31T12:60:00Z")).toBeNull();
    expect(parseStrictUtcTimestamp("2026-12-31T12:00:60Z")).toBeNull();
  });

  it("rejects malformed input types and shapes", () => {
    expect(parseStrictUtcTimestamp(12345)).toBeNull();
    expect(parseStrictUtcTimestamp(null)).toBeNull();
    expect(parseStrictUtcTimestamp("")).toBeNull();
    expect(parseStrictUtcTimestamp("not-a-date")).toBeNull();
    expect(parseStrictUtcTimestamp("2026-12-31T12:00:00.1234567890Z")).toBeNull();
  });
});
