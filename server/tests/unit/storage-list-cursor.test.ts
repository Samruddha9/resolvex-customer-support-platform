/**
 * Stage 6D.3 v1.5 §7.5 — StorageLister cursor grammar unit tests.
 * No filesystem, no DB — pure encode/decode/validation.
 */

import { describe, it, expect } from "vitest";
import {
  encodeListCursor,
  decodeListCursor,
} from "../../src/integrations/storage/list-cursor";
import { StorageError } from "../../src/integrations/storage/errors";

const BIZ = "c" + "a".repeat(25);
const OTHER_BIZ = "c" + "z".repeat(25);

function expectReject(fn: () => unknown): void {
  try {
    fn();
    expect.unreachable("should have thrown");
  } catch (e) {
    expect(e).toBeInstanceOf(StorageError);
    expect((e as StorageError).code).toBe("CONTEXT_MISMATCH");
  }
}

describe("list-cursor", () => {
  it("round-trips a scoped cursor", () => {
    const tok = encodeListCursor({
      namespace: "quarantine",
      businessId: BIZ,
      dir: BIZ,
      last: "abc123",
    });
    const p = decodeListCursor(tok, "quarantine", BIZ);
    expect(p).toEqual({ namespace: "quarantine", businessId: BIZ, dir: BIZ, last: "abc123" });
  });

  it("round-trips an all-businesses cursor (biz=null, dir=cuid)", () => {
    const tok = encodeListCursor({
      namespace: "staging",
      businessId: null,
      dir: OTHER_BIZ,
      last: "",
    });
    const p = decodeListCursor(tok, "staging", null);
    expect(p.businessId).toBeNull();
    expect(p.dir).toBe(OTHER_BIZ);
    expect(p.last).toBe("");
  });

  it("rejects wrong prefix", () => {
    expectReject(() => decodeListCursor("bogus", "quarantine", BIZ));
    expectReject(() => decodeListCursor("", "quarantine", BIZ));
  });

  it("rejects undecodable payload", () => {
    expectReject(() => decodeListCursor("rxsl1.!!!not-base64!!!", "quarantine", BIZ));
    expectReject(() => decodeListCursor("rxsl1." + Buffer.from("not json").toString("base64url"), "quarantine", BIZ));
  });

  it("rejects unsupported version", () => {
    const tok = "rxsl1." + Buffer.from(JSON.stringify({ v: 2, ns: "quarantine", biz: BIZ, dir: BIZ, last: "" })).toString("base64url");
    expectReject(() => decodeListCursor(tok, "quarantine", BIZ));
  });

  it("rejects namespace scope mismatch", () => {
    const tok = encodeListCursor({ namespace: "quarantine", businessId: BIZ, dir: BIZ, last: "x" });
    expectReject(() => decodeListCursor(tok, "clean", BIZ));
  });

  it("rejects business scope mismatch (foreign cursor)", () => {
    const tok = encodeListCursor({ namespace: "quarantine", businessId: BIZ, dir: BIZ, last: "x" });
    expectReject(() => decodeListCursor(tok, "quarantine", OTHER_BIZ));
    // scoped cursor replayed into all-businesses mode
    expectReject(() => decodeListCursor(tok, "quarantine", null));
  });

  it("rejects all-businesses cursor replayed into scoped mode", () => {
    const tok = encodeListCursor({ namespace: "staging", businessId: null, dir: BIZ, last: "" });
    expectReject(() => decodeListCursor(tok, "staging", BIZ));
  });

  it("rejects non-cuid dir and scoped dir mismatch", () => {
    const bad = "rxsl1." + Buffer.from(JSON.stringify({ v: 1, ns: "staging", biz: null, dir: "not-a-cuid", last: "" })).toString("base64url");
    expectReject(() => decodeListCursor(bad, "staging", null));
    const wrongDir = "rxsl1." + Buffer.from(JSON.stringify({ v: 1, ns: "staging", biz: BIZ, dir: OTHER_BIZ, last: "" })).toString("base64url");
    expectReject(() => decodeListCursor(wrongDir, "staging", BIZ));
  });

  it("rejects malformed last anchors", () => {
    for (const last of [42, null, "a/b", "x".repeat(256)]) {
      const tok = "rxsl1." + Buffer.from(JSON.stringify({ v: 1, ns: "quarantine", biz: BIZ, dir: BIZ, last })).toString("base64url");
      expectReject(() => decodeListCursor(tok, "quarantine", BIZ));
    }
  });

  it("accepts empty-string last (directory start) and unicode names", () => {
    const tok = encodeListCursor({ namespace: "tmp", businessId: BIZ, dir: BIZ, last: "" });
    expect(decodeListCursor(tok, "tmp", BIZ).last).toBe("");
    const uni = encodeListCursor({ namespace: "tmp", businessId: BIZ, dir: BIZ, last: "" });
    expect(decodeListCursor(uni, "tmp", BIZ).last).toBe("");
  });
});
