import { describe, it, expect } from "vitest";
import {
  decodeMessageCursor,
  encodeMessageCursor,
  toPortalMessageDto,
} from "../../src/modules/portal/portal.dto";
import { AppError } from "../../src/middleware/error-handler";

describe("portal message cursor codec", () => {
  it("round-trips a cursor through encode/decode", () => {
    const createdAt = new Date("2026-01-02T03:04:05.678Z");
    const cursor = encodeMessageCursor({ id: "msg_123", createdAt });

    // Opaque Base64URL payload containing only { createdAt, id }.
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    const decoded = decodeMessageCursor(cursor);
    expect(decoded.id).toBe("msg_123");
    expect(decoded.createdAt.toISOString()).toBe(createdAt.toISOString());
  });

  it.each([
    ["not base64!!!", "invalid base64 characters"],
    ["aGVsbG8", "valid base64 but not JSON"], // "hello"
    [
      Buffer.from(JSON.stringify({ id: "x" })).toString("base64url"),
      "missing createdAt",
    ],
    [
      Buffer.from(JSON.stringify({ createdAt: "2026-01-01T00:00:00.000Z" })).toString("base64url"),
      "missing id",
    ],
    [
      Buffer.from(JSON.stringify({ createdAt: "not-a-date", id: "x" })).toString("base64url"),
      "invalid timestamp",
    ],
    [
      Buffer.from(JSON.stringify({ createdAt: 12345, id: "x" })).toString("base64url"),
      "non-string timestamp",
    ],
    [
      Buffer.from(JSON.stringify({ createdAt: "2026-01-01T00:00:00.000Z", id: "" })).toString("base64url"),
      "empty id",
    ],
    [
      Buffer.from(JSON.stringify(["2026-01-01T00:00:00.000Z", "x"])).toString("base64url"),
      "array payload",
    ],
    ["", "empty string"],
  ])("rejects malformed cursor: %s (%s)", (cursor) => {
    try {
      decodeMessageCursor(cursor);
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      const appErr = err as AppError;
      expect(appErr.statusCode).toBe(400);
      expect(appErr.code).toBe("VALIDATION_ERROR");
    }
  });
});

describe("toPortalMessageDto", () => {
  it("exposes only id, body, senderType and createdAt", () => {
    const createdAt = new Date("2026-01-02T03:04:05.000Z");
    const dto = toPortalMessageDto({
      id: "msg_1",
      body: "hello",
      senderType: "STAFF",
      createdAt,
      // Extra internal fields must never leak through.
      ...({ customerId: "cust", userId: "user", ticketId: "tkt" } as object),
    } as Parameters<typeof toPortalMessageDto>[0]);

    expect(Object.keys(dto).sort()).toEqual(
      ["body", "createdAt", "id", "senderType"].sort()
    );
    expect(dto).toEqual({
      id: "msg_1",
      body: "hello",
      senderType: "STAFF",
      createdAt,
    });
  });
});
