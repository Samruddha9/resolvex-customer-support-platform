import { Request, Response, NextFunction } from "express";
import { rateLimit } from "express-rate-limit";
import { AppError } from "./error-handler";

function tooManyRequests(_req: Request, _res: Response, next: NextFunction): void {
  next(new AppError(429, "RATE_LIMITED", "Too many requests. Please try again later."));
}

const base = {
  windowMs: 15 * 60 * 1000,
  standardHeaders: true as const,
  legacyHeaders: false,
  handler: tooManyRequests,
};

/** Strict limiter for credential endpoints: 10 requests / 15 min / IP. */
export const authLimiter = rateLimit({ ...base, limit: 10 });

/** Tighter limiter for password reset requests: 5 / 15 min / IP. */
export const resetLimiter = rateLimit({ ...base, limit: 5 });

/** Limiter for invitation creation, resend, revocation, and acceptance: 10 / 15 min / IP. */
export const invitationLimiter = rateLimit({ ...base, limit: 10 });

/** Limiter for customer mutations (create, update, archive, restore): 60 / 15 min / IP. */
export const customerLimiter = rateLimit({ ...base, limit: 60 });

/** Limiter for ticket mutations (create, edit, status, priority, assignment, notes): 60 / 15 min / IP. */
export const ticketLimiter = rateLimit({ ...base, limit: 60 });
