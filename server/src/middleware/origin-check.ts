import { Request, Response, NextFunction } from "express";
import { env } from "../config/env";
import { AppError } from "./error-handler";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

const allowedOrigin = originOf(env.clientUrl);

/**
 * CSRF/origin protection for state-changing requests.
 * Browser requests carry an Origin header; reject any that do not match
 * the configured client origin. Requests without an Origin header
 * (non-browser clients) are allowed through — cookie auth + SameSite=Lax
 * already mitigates classic CSRF.
 */
export function originCheck(
  req: Request,
  _res: Response,
  next: NextFunction
): void {
  if (SAFE_METHODS.has(req.method)) {
    next();
    return;
  }
  const origin = req.get("origin");
  if (origin && allowedOrigin && origin !== allowedOrigin) {
    next(new AppError(403, "ORIGIN_REJECTED", "Request origin is not allowed."));
    return;
  }
  next();
}
