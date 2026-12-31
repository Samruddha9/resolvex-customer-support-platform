import { Request, Response, NextFunction } from "express";
import { AppError } from "../../middleware/error-handler";
import {
  parseIdempotencyKey,
  processUpload,
  recordUploadRejection,
  resolveCustomerMessageParent,
  resolveStaffMessageParent,
  resolveStaffNoteParent,
  type UploadActor,
  type UploadParent,
} from "./upload.service";

function staffActor(req: Request): UploadActor {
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

function customerActor(req: Request): UploadActor {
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

/** §12.1/§13.3 row 1: audit REJECTED for pre-upload rejections, fail closed. */
async function auditPreUploadRejection(
  actor: UploadActor,
  ticketId: string,
  parentType: "MESSAGE" | "INTERNAL_NOTE",
  parentId: string,
  stage: string
): Promise<void> {
  await recordUploadRejection(actor.businessId, actor, ticketId, parentType, parentId, stage);
}

async function run(
  req: Request,
  res: Response,
  next: NextFunction,
  actor: UploadActor,
  parent: UploadParent
): Promise<void> {
  try {
    let idempotencyKey: string;
    try {
      idempotencyKey = parseIdempotencyKey(req.headers["idempotency-key"] as string | undefined);
    } catch (err) {
      await auditPreUploadRejection(
        actor,
        parent.ticketId,
        parent.parentType,
        parent.parentId,
        "idempotency-key"
      );
      throw err;
    }
    const result = await processUpload(req, actor, parent, idempotencyKey);
    if (result.retryAfterSeconds !== undefined) {
      res.setHeader("Retry-After", String(result.retryAfterSeconds));
    }
    res.status(result.status).json(result.body);
  } catch (err) {
    next(err);
  }
}

export async function staffMessageUpload(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const actor = staffActor(req);
    let parent: UploadParent;
    try {
      parent = await resolveStaffMessageParent(
        actor.businessId,
        req.params.ticketId,
        req.params.messageId
      );
    } catch (err) {
      await auditPreUploadRejection(
        actor,
        req.params.ticketId,
        "MESSAGE",
        req.params.messageId,
        "parent-resolution"
      );
      throw err;
    }
    await run(req, res, next, actor, parent);
  } catch (err) {
    next(err);
  }
}

export async function staffNoteUpload(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const actor = staffActor(req);
    let parent: UploadParent;
    try {
      parent = await resolveStaffNoteParent(
        actor.businessId,
        req.params.ticketId,
        req.params.noteId
      );
    } catch (err) {
      await auditPreUploadRejection(
        actor,
        req.params.ticketId,
        "INTERNAL_NOTE",
        req.params.noteId,
        "parent-resolution"
      );
      throw err;
    }
    await run(req, res, next, actor, parent);
  } catch (err) {
    next(err);
  }
}

export async function customerMessageUpload(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const actor = customerActor(req);
    let parent: UploadParent;
    try {
      parent = await resolveCustomerMessageParent(
        actor.customerId!,
        req.params.ticketId,
        req.params.messageId
      );
    } catch (err) {
      await auditPreUploadRejection(
        actor,
        req.params.ticketId,
        "MESSAGE",
        req.params.messageId,
        "parent-resolution"
      );
      throw err;
    }
    await run(req, res, next, actor, parent);
  } catch (err) {
    next(err);
  }
}
