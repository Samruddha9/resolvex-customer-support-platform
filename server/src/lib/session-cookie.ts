import type { Response } from "express";
import { env, sessionTtlMs } from "../config/env";

export function setSessionCookie(res: Response, token: string): void {
  res.cookie(env.sessionCookieName, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: env.isProduction,
    maxAge: sessionTtlMs,
    path: "/",
  });
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(env.sessionCookieName, {
    httpOnly: true,
    sameSite: "lax",
    secure: env.isProduction,
    path: "/",
  });
}
