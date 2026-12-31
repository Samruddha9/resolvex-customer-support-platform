/**
 * Stage 6D.4 — bounded multipart parsing (contract §5.3, D69/D70).
 *
 * Busboy (@fastify/busboy 3.2.7, owner-approved) streams each `files` part
 * to a temp file OUTSIDE the storage root. Envelope caps are enforced
 * during streaming — no unbounded buffering:
 *   files ≤ 5 parts, fields = 0, fileSize ≤ 10 MB, total ≤ 32 MB.
 * Any text field, unknown part, truncation, or envelope overflow rejects
 * the whole batch (pre-S1 → no idempotency/attempt state).
 */

import { createWriteStream } from "node:fs";
import { unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import type { Request } from "express";
import busboy from "@fastify/busboy";
import { LIMITS } from "../../lib/validation/limits";
import { AppError } from "../../middleware/error-handler";

export interface SpooledFile {
  /** Busboy fieldname — always "files" (enforced). */
  fieldName: string;
  /** Client-declared filename (pre-sanitization, busboy default decoding). */
  filename: string;
  /** Client-declared MIME type. */
  declaredMime: string;
  /** Temp file path holding the exact part bytes. */
  tempPath: string;
  /** Actual bytes written. */
  sizeBytes: number;
  /** True when busboy hit the per-file size cap (stream truncated). */
  truncated: boolean;
  /** Multipart arrival index — spool completion order is async and must
   *  not reorder the batch (AUD-7). */
  arrivalIndex: number;
}

export interface SpooledUpload {
  files: SpooledFile[];
}

const FIELD_NAME = "files";

function reject(status: number, code: string, message: string): AppError {
  return new AppError(status, code, message);
}

const ENVELOPE_ERR = new Error("resolvex-envelope-overflow");

/**
 * Parse the multipart body. Rejects non-multipart content types, any text
 * field, unknown field names, >5 file parts, >10 MB per file, >32 MB total.
 * Temp files are always cleaned up by the caller via cleanupSpooled().
 */
export async function spoolMultipart(req: Request): Promise<SpooledUpload> {
  const contentType = req.headers["content-type"] ?? "";
  if (!/^multipart\/form-data\s*;/i.test(contentType)) {
    throw reject(400, "ATTACHMENT_INVALID_CONTENT_TYPE", "Expected multipart/form-data body.");
  }

  const bb = busboy({
    headers: { "content-type": contentType },
    limits: {
      files: LIMITS.MAX_FILES_PER_PARENT,
      fileSize: LIMITS.MAX_FILE_BYTES,
      fields: 0,
      fieldSize: 0,
      parts: LIMITS.MAX_FILES_PER_PARENT,
      headerPairs: 2000,
      headerSize: 80 * 1024,
    },
  });

  const files: SpooledFile[] = [];
  const temps: string[] = [];
  const activeStreams = new Set<NodeJS.EventEmitter>();
  let totalBytes = 0;
  let sawField = false;
  let limitHit = false;
  let nextArrivalIndex = 0;

  const cleanup = async () => {
    await Promise.all(temps.map((t) => unlink(t).catch(() => undefined)));
  };

  try {
    await new Promise<void>((resolve, rejectPromise) => {
      let pending = 0;
      let ended = false;
      let settled = false;

      const fail = (err: unknown) => {
        if (!settled) {
          settled = true;
          rejectPromise(err);
        }
      };
      const maybeDone = () => {
        if (!settled && ended && pending === 0) {
          settled = true;
          resolve();
        }
      };
      // AUD-5: client disconnect must settle deterministically — destroy
      // the parser and in-flight part streams, reject, and let the outer
      // catch remove every spooled temp (partial files never escape).
      const abort = () => {
        if (settled) return;
        for (const s of activeStreams) {
          (s as NodeJS.ReadableStream & { destroy?: (e?: Error) => void }).destroy?.();
        }
        bb.destroy();
        fail(
          new AppError(
            400,
            "ATTACHMENT_UPLOAD_ABORTED",
            "Upload aborted before completion."
          )
        );
      };
      req.on("aborted", abort);
      req.on("close", () => {
        // 'close' also fires on normal completion — only premature close
        // (body not fully received) is an abort.
        if (!req.complete) abort();
      });

      bb.on("field", () => {
        sawField = true;
      });

      bb.on("file", (fieldname: string, fileStream: NodeJS.ReadableStream, filename: string, _encoding: string, mimeType: string) => {
        pending += 1;
        const arrivalIndex = nextArrivalIndex++;
        let truncated = false;
        let sizeBytes = 0;
        const tempPath = join(tmpdir(), `resolvex-upload-${randomUUID()}`);
        temps.push(tempPath);
        activeStreams.add(fileStream as NodeJS.EventEmitter);

        (fileStream as NodeJS.EventEmitter).on("data", (chunk: Buffer) => {
          sizeBytes += chunk.length;
          totalBytes += chunk.length;
          if (totalBytes > LIMITS.ENVELOPE_MAX_BYTES) {
            limitHit = true;
            (fileStream as NodeJS.ReadableStream & { destroy?: (e?: Error) => void }).destroy?.(ENVELOPE_ERR);
          }
        });
        (fileStream as NodeJS.EventEmitter).on("limit", () => {
          truncated = true;
        });
        (fileStream as NodeJS.EventEmitter).on("error", (err: Error) => fail(err));

        pipeline(fileStream as NodeJS.ReadableStream, createWriteStream(tempPath))
          .then(() => {
            activeStreams.delete(fileStream as NodeJS.EventEmitter);
            files.push({
              fieldName: fieldname,
              filename: filename ?? "",
              declaredMime: mimeType ?? "",
              tempPath,
              sizeBytes,
              truncated,
              arrivalIndex,
            });
            pending -= 1;
            maybeDone();
          })
          .catch((err) => {
            activeStreams.delete(fileStream as NodeJS.EventEmitter);
            fail(err === ENVELOPE_ERR || limitHit ? ENVELOPE_ERR : err);
          });
      });

      bb.on("filesLimit", () => {
        limitHit = true;
      });
      bb.on("fieldsLimit", () => {
        sawField = true;
      });
      bb.on("partsLimit", () => {
        limitHit = true;
      });
      bb.on("error", (err: Error) => fail(err));
      bb.on("finish", () => {
        ended = true;
        maybeDone();
      });

      req.on("error", (err) => fail(err));
      req.pipe(bb);
    });

    if (sawField) {
      throw reject(400, "ATTACHMENT_UNSUPPORTED_FIELD", "Only file parts are accepted.");
    }
    if (files.length === 0) {
      throw reject(400, "ATTACHMENT_NO_FILES", "At least one file is required.");
    }
    if (files.length > LIMITS.MAX_FILES_PER_PARENT || limitHit) {
      throw reject(413, "ATTACHMENT_TOO_MANY_FILES", "Too many file parts.");
    }
    if (files.some((f) => f.fieldName !== FIELD_NAME)) {
      throw reject(400, "ATTACHMENT_UNSUPPORTED_FIELD", "Unexpected multipart field name.");
    }
    if (files.some((f) => f.truncated)) {
      throw reject(413, "ATTACHMENT_FILE_TOO_LARGE", "A file exceeds the maximum size.");
    }
    if (totalBytes > LIMITS.ENVELOPE_MAX_BYTES) {
      throw reject(413, "ATTACHMENT_REQUEST_TOO_LARGE", "Request exceeds the size envelope.");
    }

    // AUD-7: async spool completion order must not reorder the batch —
    // fingerprinting, processing and the response use arrival order.
    files.sort((a, b) => a.arrivalIndex - b.arrivalIndex);

    return { files };
  } catch (err) {
    await cleanup();
    if (err === ENVELOPE_ERR) {
      throw reject(413, "ATTACHMENT_REQUEST_TOO_LARGE", "Request exceeds the size envelope.");
    }
    throw err;
  }
}

/** Remove all spooled temp files (idempotent). */
export async function cleanupSpooled(files: SpooledFile[]): Promise<void> {
  await Promise.all(files.map((f) => unlink(f.tempPath).catch(() => undefined)));
}
