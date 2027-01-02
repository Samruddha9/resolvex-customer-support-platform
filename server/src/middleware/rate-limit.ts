import { Request, Response, NextFunction } from "express";
import { rateLimit, ipKeyGenerator } from "express-rate-limit";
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

/** Limiter for staff notification read-state mutations (mark read / read-all): 60 / 15 min / IP. */
export const notificationLimiter = rateLimit({ ...base, limit: 60 });

/** Limiter for staff customer access-link issue/reissue/revoke: 30 / 15 min / IP. */
export const accessLinkLimiter = rateLimit({ ...base, limit: 30 });

/** Limiter for public customer access-link exchange: 10 / 15 min / IP. */
export const customerExchangeLimiter = rateLimit({ ...base, limit: 10 });

/** Limiter for tolerant customer logout: 30 / 15 min / IP. */
export const customerLogoutLimiter = rateLimit({ ...base, limit: 30 });

/** Limiter for public ticket submissions: 10 / 15 min / IP. */
export const publicSubmissionLimiter = rateLimit({ ...base, limit: 10 });

/** Limiter for public customer email verification: 10 / 15 min / IP. */
export const publicVerificationLimiter = rateLimit({ ...base, limit: 10 });

/** Limiter for customer ticket replies: 10 / 15 min / IP. */
export const customerReplyLimiter = rateLimit({ ...base, limit: 10 });

/**
 * Stage 6D.4 — attachment upload limiter (OI-16 proposal):
 * 10 batches / 15 min, keyed by actor identity + IP so staff and customer
 * buckets are independent and one actor cannot share another's budget.
 * Runs AFTER auth guards so req.user / req.customerAuth are populated.
 */
export const attachmentUploadLimiter = rateLimit({
  ...base,
  limit: 10,
  keyGenerator: (req: Request) => {
    const actorId =
      req.user?.id ?? req.customerAuth?.customer.id ?? "anonymous";
    return `${actorId}:${ipKeyGenerator(req.ip ?? "")}`;
  },
});

/**
 * Stage 6D.6 — attachment download/metadata limiter (contract v0.7 §10, D35):
 * staff 60 / 15 min per staff member + IP; runs AFTER auth guards so
 * req.user / req.membership are populated.
 */
export const staffDownloadLimiter = rateLimit({
  ...base,
  limit: 60,
  keyGenerator: (req: Request) =>
    `${req.user?.id ?? "anonymous"}:${ipKeyGenerator(req.ip ?? "")}`,
});

/**
 * Stage 6D.6 — customer portal download/metadata limiter (D36):
 * 30 / 15 min per customer + IP; runs AFTER customer auth guards.
 */
export const portalDownloadLimiter = rateLimit({
  ...base,
  limit: 30,
  keyGenerator: (req: Request) =>
    `${req.customerAuth?.customer.id ?? "anonymous"}:${ipKeyGenerator(req.ip ?? "")}`,
});
