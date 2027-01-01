import { Router, Request, Response, NextFunction } from "express";
import type { z } from "zod";
import { parseBody } from "../../lib/validate";
import { requireAuth } from "../../middleware/authentication";
import { requireMembership, requireRole } from "../../middleware/authorization";
import { AppError } from "../../middleware/error-handler";
import { notificationLimiter } from "../../middleware/rate-limit";
import {
  listNotificationsQuerySchema,
  notificationParamsSchema,
} from "./notifications.schemas";
import * as notificationController from "./notifications.controller";

export const notificationsRouter = Router();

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

function validateQuery(schema: z.ZodType) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      req.query = parseBody(schema, req.query) as Request["query"];
      next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * S2d authorization: staff session + ACTIVE membership + OWNER/AGENT +
 * business must be active (isActive AND lifecycleState='ACTIVE'). The
 * membership's business is already loaded by requireAuth.
 */
function requireActiveBusiness(req: Request, _res: Response, next: NextFunction): void {
  const business = req.membership?.business;
  if (!business || !business.isActive || business.lifecycleState !== "ACTIVE") {
    next(
      new AppError(
        403,
        "BUSINESS_INACTIVE",
        "The workspace is not active."
      )
    );
    return;
  }
  next();
}

const readGuard = [
  requireAuth,
  requireMembership,
  requireRole("OWNER", "AGENT"),
  requireActiveBusiness,
] as const;
const mutationGuards = [notificationLimiter, ...readGuard] as const;

notificationsRouter.get(
  "/",
  ...readGuard,
  validateQuery(listNotificationsQuerySchema),
  notificationController.list
);

notificationsRouter.get(
  "/unread-count",
  ...readGuard,
  notificationController.unreadCount
);

notificationsRouter.patch(
  "/:notificationId/read",
  ...mutationGuards,
  validateParams(notificationParamsSchema),
  notificationController.markRead
);

notificationsRouter.post(
  "/read-all",
  ...mutationGuards,
  notificationController.markAllRead
);
