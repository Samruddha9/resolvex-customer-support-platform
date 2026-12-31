/**
 * Stage 6D.3 — tombstone bytes + prefix-first classifier (contract §12.1).
 *
 * Canonical v1 marker (52 B):
 *   "RESOLVEX-TOMBSTONE" (18 B ASCII) || 0x00 || 0x01 || 32 zero bytes
 */

import { StorageError } from "./errors";
import type { StorageStat } from "./types";

export const TOMBSTONE_MAGIC_ASCII = "RESOLVEX-TOMBSTONE";
export const TOMBSTONE_MAGIC = Buffer.from(TOMBSTONE_MAGIC_ASCII, "ascii"); // 18 B
export const TOMBSTONE_V1_SIZE = 52;

/** Canonical generated tombstone-v1 object bytes. */
export const TOMBSTONE_V1_BYTES: Buffer = (() => {
  const b = Buffer.alloc(TOMBSTONE_V1_SIZE);
  TOMBSTONE_MAGIC.copy(b, 0);
  b[18] = 0x00;
  b[19] = 0x01;
  // bytes 20..51 remain zero
  return b;
})();

export type TombstoneClass =
  | "payload"
  | "tombstone-v1"
  | "tombstone-unknown-version"
  | "invalid-marker";

/**
 * Prefix-first classifier (§12.1) — size is NOT the primary key.
 * `head` must contain the first min(size,52) bytes of the object;
 * `size` is the full object size.
 */
export function classifyTombstoneBytes(head: Buffer, size: number): TombstoneClass {
  const prefixLen = Math.min(size, TOMBSTONE_MAGIC.length);
  const prefix = head.subarray(0, prefixLen);
  if (size < TOMBSTONE_MAGIC.length || !prefix.equals(TOMBSTONE_MAGIC.subarray(0, prefixLen))) {
    return "payload";
  }
  // prefix == MAGIC from here on.
  if (size !== TOMBSTONE_V1_SIZE) return "invalid-marker";
  if (head.length < TOMBSTONE_V1_SIZE) return "invalid-marker";
  if (head[18] !== 0x00) return "invalid-marker";
  if (head[19] === 0x01) {
    for (let i = 20; i < TOMBSTONE_V1_SIZE; i++) {
      if (head[i] !== 0x00) return "invalid-marker";
    }
    return "tombstone-v1";
  }
  return "tombstone-unknown-version";
}

/** Map classifier result to the StorageStat union. */
export function statFromClassification(
  cls: TombstoneClass,
  size: number
): StorageStat {
  switch (cls) {
    case "payload":
      return { kind: "payload", bytes: size };
    case "tombstone-v1":
      return { kind: "tombstone", version: "v1" };
    case "tombstone-unknown-version":
      return { kind: "tombstone", version: "unknown" };
    case "invalid-marker":
      return { kind: "invalid-marker" };
  }
}

/** §12.1 mandatory decode assertion — first 18 bytes MUST equal magic ASCII. */
export function assertTombstoneMagic(buf: Buffer): void {
  if (!buf.subarray(0, TOMBSTONE_MAGIC.length).equals(TOMBSTONE_MAGIC)) {
    throw new StorageError("INVALID_MARKER", "tombstone magic prefix mismatch");
  }
}
