/**
 * Stage 6D.3 — content-equivalence verification (contract §16.8).
 * Streaming SHA-256 of two durable physical objects; restart-safe —
 * sources are re-opened from disk on every call.
 */

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { StorageError, mapFsError } from "./errors";

const CHUNK = 1024 * 1024;

async function hashFile(path: string): Promise<Buffer> {
  const hash = createHash("sha256");
  try {
    for await (const chunk of createReadStream(path, { highWaterMark: CHUNK })) {
      hash.update(chunk as Buffer);
    }
  } catch (err) {
    throw mapFsError(err);
  }
  return hash.digest();
}

/**
 * Byte-level verification of two durable sources (e.g., staging↔quarantine,
 * quarantine↔clean). Returns true iff contents are identical.
 * Throws CONTENT_MISMATCH is NOT used here — callers decide; this returns
 * a boolean so exists-outcomes can compare without throwing.
 */
export async function filesEqual(pathA: string, pathB: string): Promise<boolean> {
  const [a, b] = await Promise.all([hashFile(pathA), hashFile(pathB)]);
  return a.equals(b);
}

/** Streaming SHA-256 hex of a single file (D72 per-file content hash helper). */
export async function sha256File(path: string): Promise<string> {
  return (await hashFile(path)).toString("hex");
}

export function sha256Buffer(buf: Buffer): Buffer {
  return createHash("sha256").update(buf).digest();
}

/** Streaming SHA-256 of a Readable (used with provider.readStream). */
export async function hashReadable(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const hash = createHash("sha256");
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    hash.update(chunk);
  }
  return hash.digest();
}

/** Byte-level verification of two provider paths via their read streams. */
export async function streamsEqual(
  streamA: NodeJS.ReadableStream,
  streamB: NodeJS.ReadableStream
): Promise<boolean> {
  const [a, b] = await Promise.all([hashReadable(streamA), hashReadable(streamB)]);
  return a.equals(b);
}

/** Raise the contract error for verification divergence. */
export function contentMismatch(reason: string): StorageError {
  return new StorageError("CONTENT_MISMATCH", reason);
}
