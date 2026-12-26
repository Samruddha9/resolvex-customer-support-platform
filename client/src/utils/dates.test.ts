import { describe, expect, it } from "vitest";
import { formatDate, formatDateTime } from "./dates";

describe("formatDateTime", () => {
  it("formats a valid ISO timestamp", () => {
    const result = formatDateTime("2026-12-20T14:30:00.000Z");
    expect(result).not.toBe("—");
    expect(result).toContain("2026");
    expect(result).toContain("Dec");
    expect(result).toContain("20");
  });

  it("returns an em dash for null and undefined", () => {
    expect(formatDateTime(null)).toBe("—");
    expect(formatDateTime(undefined)).toBe("—");
    expect(formatDateTime("")).toBe("—");
  });

  it("returns an em dash for invalid date strings", () => {
    expect(formatDateTime("not-a-date")).toBe("—");
    expect(formatDateTime("2026-13-45T99:99:99Z")).toBe("—");
  });
});

describe("formatDate", () => {
  it("formats a valid ISO timestamp without a time component", () => {
    const result = formatDate("2026-12-20T14:30:00.000Z");
    expect(result).not.toBe("—");
    expect(result).toContain("Dec");
    expect(result).toContain("2026");
    expect(result).not.toMatch(/\d{1,2}:\d{2}/);
  });

  it("returns an em dash for missing or invalid values", () => {
    expect(formatDate(null)).toBe("—");
    expect(formatDate(undefined)).toBe("—");
    expect(formatDate("garbage")).toBe("—");
  });
});
