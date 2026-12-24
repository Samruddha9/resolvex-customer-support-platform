import { Request, Response, NextFunction } from "express";
import { env, sessionTtlMs } from "../../config/env";
import { hashToken } from "../../lib/tokens";
import { AppError } from "../../middleware/error-handler";
import * as authService from "./auth.service";

function setSessionCookie(res: Response, token: string): void {
  res.cookie(env.sessionCookieName, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: env.isProduction,
    maxAge: sessionTtlMs,
    path: "/",
  });
}

function clearSessionCookie(res: Response): void {
  res.clearCookie(env.sessionCookieName, {
    httpOnly: true,
    sameSite: "lax",
    secure: env.isProduction,
    path: "/",
  });
}

function authPayload(result: {
  user: { id: string; email: string; name: string };
  business: { id: string; name: string; slug: string };
  membership: { id: string; role: string };
}) {
  return {
    user: result.user,
    business: result.business,
    membership: result.membership,
  };
}

export async function register(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const result = await authService.register(req.body);
    setSessionCookie(res, result.token);
    res.status(201).json(authPayload(result));
  } catch (err) {
    next(err);
  }
}

export async function login(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const result = await authService.login(req.body);
    setSessionCookie(res, result.token);
    res.status(200).json(authPayload(result));
  } catch (err) {
    next(err);
  }
}

export async function logout(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const token = req.cookies?.[env.sessionCookieName];
    if (token) {
      await authService.logout(hashToken(token));
    }
    clearSessionCookie(res);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
}

export function me(req: Request, res: Response, next: NextFunction): void {
  try {
    if (!req.user) {
      throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
    }
    const business = req.membership?.business;
    res.status(200).json({
      user: { id: req.user.id, email: req.user.email, name: req.user.name },
      business: business
        ? { id: business.id, name: business.name, slug: business.slug }
        : null,
      membership: req.membership
        ? { id: req.membership.id, role: req.membership.role }
        : null,
    });
  } catch (err) {
    next(err);
  }
}

export async function forgotPassword(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const result = await authService.forgotPassword(req.body);
    // Always 200 — response shape identical whether or not the email exists.
    res.status(200).json(
      result.resetUrl ? { message: "If the email exists, a reset link has been created.", resetUrl: result.resetUrl } : { message: "If the email exists, a reset link has been created." }
    );
  } catch (err) {
    next(err);
  }
}

export async function resetPassword(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    await authService.resetPassword(req.body);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
}
