import { describe, it, expect } from "vitest";
import { replyBodySchema } from "../../src/modules/portal/portal.schemas";

describe("replyBodySchema", () => {
  it("accepts a valid body and trims it", () => {
    const result = replyBodySchema.safeParse({ body: "  hello there  " });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.body).toBe("hello there");
  });

  it("accepts a 10000-character body", () => {
    const result = replyBodySchema.safeParse({ body: "x".repeat(10000) });
    expect(result.success).toBe(true);
  });

  it.each([
    ["missing body", {}],
    ["empty string", { body: "" }],
    ["whitespace only", { body: "   \n\t  " }],
    ["over 10000 chars", { body: "x".repeat(10001) }],
    ["non-string body", { body: 42 }],
    ["senderType injection", { body: "hi", senderType: "STAFF" }],
    ["customerId injection", { body: "hi", customerId: "cust_1" }],
    ["userId injection", { body: "hi", userId: "user_1" }],
    ["ticketId injection", { body: "hi", ticketId: "tkt_1" }],
    ["businessId injection", { body: "hi", businessId: "biz_1" }],
    ["unknown field", { body: "hi", extra: true }],
  ])("rejects %s", (_label, input) => {
    expect(replyBodySchema.safeParse(input).success).toBe(false);
  });
});
