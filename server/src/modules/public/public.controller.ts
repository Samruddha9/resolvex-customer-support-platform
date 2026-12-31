import { Request, Response, NextFunction } from "express";
import { AppError } from "../../middleware/error-handler";
import { submitPublicTicket } from "./public.service";

export async function submit(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const businessId = req.publicBusinessId;
    const idempotencyKey = req.publicIdempotencyKey;
    if (!businessId || !idempotencyKey) {
      throw new AppError(500, "INTERNAL_ERROR", "Missing public submission context.");
    }

    const result = await submitPublicTicket(businessId, idempotencyKey, req.body);
    if (result.duplicate) {
      res.status(200).json({
        duplicate: true,
        message: "This submission has already been processed.",
      });
      return;
    }
    res.status(201).json({ ticket: result.ticket, access: result.access });
  } catch (err) {
    next(err);
  }
}
