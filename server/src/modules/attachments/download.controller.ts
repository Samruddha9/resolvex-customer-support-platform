/**
 * Stage 6D.6 — download/delete/metadata controllers (contract v0.7).
 *
 * Streaming lifecycle (§8.4/§8.5, v0.6/v0.7 corrections):
 *  - stream.pipeline() PROHIBITED — chained .pipe() + explicit error handlers.
 *  - ByteCountingTransform rejects overrun chunks BEFORE forwarding and
 *    fails on flush-time underflow.
 *  - res.strictContentLength = true as secondary enforcement.
 *  - Shared onStreamError is request-local idempotent (once-only guard set
 *    synchronously before any cleanup/response mutation).
 *  - Pre-header failure ⇒ clear download headers (Content-Disposition,
 *    Content-Length, Content-Type), preserve security headers, return 503.
 *  - Post-SUCCEEDED failures ⇒ attachment_download_stream_error anomaly,
 *    never REJECTED.
 */

import { Request, Response, NextFunction } from "express";
import { Transform } from "node:stream";
import type { Readable } from "node:stream";
import { AppError } from "../../middleware/error-handler";
import { contentDispositionHeader } from "./filename";
import {
  deleteAttachment,
  listAttachments,
  prepareDownload,
  type DownloadActor,
} from "./download.service";

function staffActor(req: Request): DownloadActor {
  if (!req.user || !req.membership) {
    throw new AppError(403, "NO_MEMBERSHIP", "An active workspace membership is required.");
  }
  return {
    kind: "STAFF",
    businessId: req.membership.businessId,
    userId: req.user.id,
    customerId: null,
  };
}

function customerActor(req: Request): DownloadActor {
  const ctx = req.customerAuth;
  if (!ctx) {
    throw new AppError(401, "CUSTOMER_UNAUTHENTICATED", "Authentication required.");
  }
  return {
    kind: "CUSTOMER",
    businessId: ctx.session.businessId,
    userId: null,
    customerId: ctx.customer.id,
  };
}

// ---------------------------------------------------------------------------
// §8.5 byte-counting Transform
// ---------------------------------------------------------------------------

export class ByteCountingTransform extends Transform {
  private count = 0;
  constructor(private readonly expectedBytes: number) {
    super();
  }
  _transform(chunk: Buffer, _enc: BufferEncoding, cb: (e?: Error | null, d?: Buffer) => void): void {
    if (this.count + chunk.length > this.expectedBytes) {
      cb(new Error("ATTACHMENT_CONTENT_OVERFLOW"));
      return;
    }
    this.count += chunk.length;
    cb(null, chunk);
  }
  _flush(cb: (e?: Error | null) => void): void {
    if (this.count !== this.expectedBytes) {
      cb(new Error("ATTACHMENT_CONTENT_UNDERFLOW"));
      return;
    }
    cb();
  }
}

// ---------------------------------------------------------------------------
// §8.4/§11.3 stream error handling
// ---------------------------------------------------------------------------

function emitStreamAnomaly(
  attachmentId: string,
  ticketId: string,
  businessId: string,
  err: unknown
): void {
  console.error(
    JSON.stringify({
      event: "attachment_download_stream_error",
      attachmentId,
      ticketId,
      businessId,
      errorClass: err instanceof Error ? err.name : "unknown",
    })
  );
}

interface StreamSession {
  source: Readable;
  transform: ByteCountingTransform;
  res: Response;
  attachmentId: string;
  ticketId: string;
  businessId: string;
}

function onStreamError(s: StreamSession): (err: unknown) => void {
  let handled = false;
  return (err: unknown) => {
    if (handled) return; // request-local once-only guard (§8.4 v0.7)
    handled = true;

    emitStreamAnomaly(s.attachmentId, s.ticketId, s.businessId, err);
    s.source.destroy();
    s.transform.destroy();

    if (!s.res.headersSent) {
      // Pre-header: clear download headers, preserve security headers, 503.
      s.res.removeHeader("Content-Disposition");
      s.res.removeHeader("Content-Length");
      s.res.removeHeader("Content-Type");
      // Cache-Control: private, no-store and X-Content-Type-Options: nosniff
      // remain set from step 5 — they are not removed here.
      s.res.status(503).json({
        error: { code: "STORAGE_UNAVAILABLE", message: "Attachment storage is unavailable." },
      });
    } else {
      s.res.destroy();
    }
  };
}

function pipeDownload(
  source: Readable,
  expectedBytes: number,
  res: Response,
  meta: { attachmentId: string; ticketId: string; businessId: string }
): void {
  const transform = new ByteCountingTransform(expectedBytes);
  const session: StreamSession = { source, transform, res, ...meta };
  const onError = onStreamError(session);

  source.on("error", onError);
  transform.on("error", onError);

  // Client disconnect cleanup (§8.4).
  res.on("close", () => {
    if (!res.writableFinished) {
      source.destroy();
      transform.destroy();
    }
  });

  // Chained .pipe() — pipeline() prohibited (§8.4).
  source.pipe(transform);
  transform.pipe(res); // end:true → res.end() on transform 'end'
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

async function download(
  req: Request,
  res: Response,
  next: NextFunction,
  actor: DownloadActor,
  portal: boolean
): Promise<void> {
  try {
    const { attachment, stream, verifiedBytes } = await prepareDownload(
      actor,
      req.params.ticketId,
      req.params.attachmentId,
      portal
    );

    // §9 headers + §8.5 secondary enforcement — set before piping.
    res.setHeader("Content-Disposition", contentDispositionHeader(attachment.filename));
    res.setHeader("Content-Type", attachment.mimeType);
    res.setHeader("Content-Length", String(verifiedBytes));
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    (res as { strictContentLength?: boolean }).strictContentLength = true;

    pipeDownload(stream, verifiedBytes, res, {
      attachmentId: attachment.id,
      ticketId: attachment.ticketId,
      businessId: attachment.businessId,
    });
  } catch (err) {
    next(err);
  }
}

export async function staffDownload(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    await download(req, res, next, staffActor(req), false);
  } catch (err) {
    next(err);
  }
}

export async function portalDownload(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    await download(req, res, next, customerActor(req), true);
  } catch (err) {
    next(err);
  }
}

async function list(
  req: Request,
  res: Response,
  next: NextFunction,
  actor: DownloadActor,
  portal: boolean
): Promise<void> {
  try {
    const result = await listAttachments(actor, req.params.ticketId, portal);
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

export async function staffListAttachments(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    await list(req, res, next, staffActor(req), false);
  } catch (err) {
    next(err);
  }
}

export async function portalListAttachments(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    await list(req, res, next, customerActor(req), true);
  } catch (err) {
    next(err);
  }
}

export async function staffDeleteAttachment(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const actor = staffActor(req);
    const result = await deleteAttachment(
      actor,
      req.params.ticketId,
      req.params.attachmentId
    );
    if (!result.deleted) throw notFoundForDelete();
    res.status(200).json({ deleted: true });
  } catch (err) {
    next(err);
  }
}

function notFoundForDelete(): AppError {
  return new AppError(404, "NOT_FOUND", "Resource not found.");
}
