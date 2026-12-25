import { Request, Response, NextFunction } from "express";
import type { MembershipRole } from "@prisma/client";
import { AppError } from "./error-handler";

/** Requires an authenticated request with an active workspace membership. */
export function requireMembership(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) {
    next(new AppError(401, "UNAUTHENTICATED", "Authentication required."));
    return;
  }
  if (!req.membership) {
    next(new AppError(403, "NO_MEMBERSHIP", "An active workspace membership is required."));
    return;
  }
  next();
}

/** Requires an authenticated request whose active membership has one of the given roles. */
export function requireRole(...roles: MembershipRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.membership || !roles.includes(req.membership.role)) {
      next(new AppError(403, "FORBIDDEN", "You do not have permission to perform this action."));
      return;
    }
    next();
  };
}
