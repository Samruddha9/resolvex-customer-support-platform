import { Router, Request, Response, NextFunction } from "express";
import type { z } from "zod";
import { parseBody } from "../../lib/validate";
import { publicSubmissionLimiter, publicVerificationLimiter } from "../../middleware/rate-limit";
import { verifyEmailSchema } from "../verification/verification.schemas";
import * as verificationController from "../verification/verification.controller";
import {
  parseIdempotencyKey,
  publicBusinessParamsSchema,
  publicSubmissionSchema,
} from "./public.schemas";
import { resolveActiveBusiness } from "./public.service";
import * as publicController from "./public.controller";

export const publicRouter = Router();

function validate(schema: z.ZodType) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      req.body = parseBody(schema, req.body);
      next();
    } catch (err) {
      next(err);
    }
  };
}

function validateParams(schema: z.ZodType) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      req.params = parseBody(schema, req.params) as Request["params"];
      next();
    } catch (err) {
      next(err);
    }
  };
}

/** Resolves :businessSlug to an active business or the generic 404. */
async function resolveBusiness(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const business = await resolveActiveBusiness(req.params.businessSlug);
    req.publicBusinessId = business.id;
    next();
  } catch (err) {
    next(err);
  }
}

/** Validates the Idempotency-Key header before body validation. */
function validateIdempotencyKey(
  req: Request,
  _res: Response,
  next: NextFunction
): void {
  try {
    req.publicIdempotencyKey = parseIdempotencyKey(req.get("Idempotency-Key"));
    next();
  } catch (err) {
    next(err);
  }
}

publicRouter.post(
  "/businesses/:businessSlug/tickets",
  publicSubmissionLimiter,
  validateParams(publicBusinessParamsSchema),
  resolveBusiness,
  validateIdempotencyKey,
  validate(publicSubmissionSchema),
  publicController.submit
);

publicRouter.post(
  "/businesses/:businessSlug/verify-email",
  publicVerificationLimiter,
  validateParams(publicBusinessParamsSchema),
  resolveBusiness,
  validate(verifyEmailSchema),
  verificationController.verifyEmail
);
