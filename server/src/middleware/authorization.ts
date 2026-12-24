import { Request, Response, NextFunction } from "express";
import type { MembershipRole } from "@prisma/client";
import { AppError } from "./error-handler";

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
