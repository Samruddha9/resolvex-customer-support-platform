import { describe, it, expect } from "vitest";
import { formatTicketReference } from "../../src/lib/ticket-references";

describe("formatTicketReference", () => {
  it("formats the first sequence value as RX-00001", () => {
    expect(formatTicketReference(1)).toBe("RX-00001");
  });

  it("pads values below five digits", () => {
    expect(formatTicketReference(9)).toBe("RX-00009");
    expect(formatTicketReference(42)).toBe("RX-00042");
    expect(formatTicketReference(9999)).toBe("RX-09999");
  });

  it("does not pad values at five digits", () => {
    expect(formatTicketReference(10000)).toBe("RX-10000");
  });

  it("expands naturally beyond five digits", () => {
    expect(formatTicketReference(100000)).toBe("RX-100000");
    expect(formatTicketReference(1234567)).toBe("RX-1234567");
  });

  it("rejects zero, negative, non-integer and non-finite values", () => {
    for (const bad of [0, -1, -100, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => formatTicketReference(bad)).toThrow(RangeError);
    }
  });
});
