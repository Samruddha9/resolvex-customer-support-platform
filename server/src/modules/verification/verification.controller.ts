import { Request, Response, NextFunction } from "express";
import { verifyCustomerEmail } from "./verification.service";
import { AppError } from "../../middleware/error-handler";

/**
 * Phase 7A S3c — POST /api/v1/public/businesses/:businessSlug/verify-email
 * Consumes a customer email-verification token. Responses are generic:
 * VERIFIED/ALREADY_VERIFIED success outcomes or one invalid/expired
 * error — never customer-identifying detail.
 */
export async function verifyEmail(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const outcome = await verifyCustomerEmail({
      businessId: req.publicBusinessId!,
      rawToken: req.body.token,
    });
    if (outcome === "EXPIRED") {
      throw new AppError(
        400,
        "EMAIL_VERIFICATION_INVALID",
        "This verification link is invalid or has expired."
      );
    }
    res.status(200).json({ outcome });
  } catch (err) {
    next(err);
  }
}
