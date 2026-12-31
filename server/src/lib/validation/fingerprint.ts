/**
 * Stage 6D.3 — D72 canonical request fingerprint (contract §16.9).
 * Standalone serialization; full vectors V0/V1/V2 verified by tests.
 *
 * Serialization:
 *   ASCII "RESOLVEX-D72-v1" (15 B) || 0x00 || u32be n ||
 *   per file: SHA-256(content)(32B) || u16be len || UTF8 name
 *             || u16be len || ASCII mime || u64be size
 *   requestHash = lowercase-hex SHA-256(stream)
 */

import { createHash } from "node:crypto";

export const D72_MAGIC = "RESOLVEX-D72-v1"; // 15 bytes ASCII

export interface FingerprintFile {
  name: string;
  mime: string;
  content: Buffer;
}

/** Compute the D72 requestHash for an ordered file list. */
export function computeRequestFingerprint(files: FingerprintFile[]): string {
  const hash = createHash("sha256");
  const magic = Buffer.from(D72_MAGIC, "ascii");
  hash.update(magic);
  hash.update(Buffer.from([0x00]));
  const count = Buffer.alloc(4);
  count.writeUInt32BE(files.length, 0);
  hash.update(count);
  for (const f of files) {
    const contentHash = createHash("sha256").update(f.content).digest();
    hash.update(contentHash);
    const nameBuf = Buffer.from(f.name, "utf8");
    const nameLen = Buffer.alloc(2);
    nameLen.writeUInt16BE(nameBuf.length, 0);
    hash.update(nameLen);
    hash.update(nameBuf);
    const mimeBuf = Buffer.from(f.mime, "ascii");
    const mimeLen = Buffer.alloc(2);
    mimeLen.writeUInt16BE(mimeBuf.length, 0);
    hash.update(mimeLen);
    hash.update(mimeBuf);
    const size = Buffer.alloc(8);
    size.writeBigUInt64BE(BigInt(f.content.length), 0);
    hash.update(size);
  }
  return hash.digest("hex");
}
