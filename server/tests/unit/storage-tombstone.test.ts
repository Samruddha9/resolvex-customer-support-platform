import { describe, it, expect } from "vitest";
import {
  TOMBSTONE_MAGIC,
  TOMBSTONE_MAGIC_ASCII,
  TOMBSTONE_V1_BYTES,
  TOMBSTONE_V1_SIZE,
  classifyTombstoneBytes,
  statFromClassification,
  assertTombstoneMagic,
} from "../../src/integrations/storage/tombstone";
import { StorageError } from "../../src/integrations/storage/errors";

/** Build a marker-prefixed buffer of `size` bytes with given byte19. */
function markerBuf(size: number, byte19 = 0x01, opts?: { sep?: number; padNonZero?: boolean }) {
  const b = Buffer.alloc(size);
  TOMBSTONE_MAGIC.copy(b, 0);
  if (size > 18) b[18] = opts?.sep ?? 0x00;
  if (size > 19) b[19] = byte19;
  if (opts?.padNonZero && size > 20) b[20] = 0xff;
  return b;
}

describe("tombstone classifier (§12.1 vectors)", () => {
  it("canonical v1 bytes: 52 B, magic+00+01+zeros", () => {
    expect(TOMBSTONE_V1_BYTES).toHaveLength(52);
    expect(TOMBSTONE_MAGIC_ASCII).toBe("RESOLVEX-TOMBSTONE");
    expect(TOMBSTONE_MAGIC).toHaveLength(18);
    expect(TOMBSTONE_V1_BYTES[18]).toBe(0x00);
    expect(TOMBSTONE_V1_BYTES[19]).toBe(0x01);
    expect(TOMBSTONE_V1_BYTES.subarray(20).every((b) => b === 0)).toBe(true);
    expect(classifyTombstoneBytes(TOMBSTONE_V1_BYTES, 52)).toBe("tombstone-v1");
    expect(statFromClassification("tombstone-v1", 52)).toEqual({
      kind: "tombstone",
      version: "v1",
    });
  });

  it("mandatory decode assertion: first 18 B = magic ASCII", () => {
    expect(() => assertTombstoneMagic(TOMBSTONE_V1_BYTES)).not.toThrow();
    expect(() => assertTombstoneMagic(Buffer.from("NOT-A-TOMBSTONE!!"))).toThrow(StorageError);
  });

  it("unknown version (byte19=0x02) → tombstone-unknown-version", () => {
    const b = markerBuf(52, 0x02);
    expect(classifyTombstoneBytes(b, 52)).toBe("tombstone-unknown-version");
    expect(statFromClassification("tombstone-unknown-version", 52)).toEqual({
      kind: "tombstone",
      version: "unknown",
    });
  });

  it("invalid-marker cases", () => {
    // size ≠ 52 with magic prefix
    expect(classifyTombstoneBytes(markerBuf(53), 53)).toBe("invalid-marker");
    expect(classifyTombstoneBytes(markerBuf(51), 51)).toBe("invalid-marker");
    // truncated 20 B (magic + sep + ver, no padding) → size≠52 → invalid
    expect(classifyTombstoneBytes(markerBuf(20), 20)).toBe("invalid-marker");
    // bad separator
    expect(classifyTombstoneBytes(markerBuf(52, 0x01, { sep: 0x01 }), 52)).toBe(
      "invalid-marker"
    );
    // nonzero padding
    expect(classifyTombstoneBytes(markerBuf(52, 0x01, { padNonZero: true }), 52)).toBe(
      "invalid-marker"
    );
    // byte19==0x01 but padding nonzero at last byte
    const b = markerBuf(52);
    b[51] = 0x01;
    expect(classifyTombstoneBytes(b, 52)).toBe("invalid-marker");
  });

  it("payload cases — marker NOT at offset 0 or ordinary content", () => {
    expect(classifyTombstoneBytes(Buffer.from("hello world"), 11)).toBe("payload");
    expect(classifyTombstoneBytes(Buffer.alloc(0), 0)).toBe("payload");
    expect(classifyTombstoneBytes(Buffer.from("tiny"), 4)).toBe("payload");
    // marker bytes NOT at offset 0 → payload even at 53 B
    const b = Buffer.alloc(53);
    TOMBSTONE_MAGIC.copy(b, 1);
    expect(classifyTombstoneBytes(b, 53)).toBe("payload");
    // ordinary 53 B / 10 MB payloads
    expect(classifyTombstoneBytes(Buffer.alloc(53, 0x41), 53)).toBe("payload");
    const big = Buffer.alloc(10 * 1024 * 1024, 0x42);
    expect(classifyTombstoneBytes(big.subarray(0, 52), big.length)).toBe("payload");
    // <18 B → payload
    expect(classifyTombstoneBytes(TOMBSTONE_MAGIC.subarray(0, 10), 10)).toBe("payload");
  });
});
