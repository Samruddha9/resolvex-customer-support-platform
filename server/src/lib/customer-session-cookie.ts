import type { Response } from "express";
import { env } from "../config/env";

export function customerSessionCookiePath(ticketId: string): string {
  return `/api/v1/portal/tickets/${encodeURIComponent(ticketId)}`;
}

export function setCustomerSessionCookie(
  res: Response,
  token: string,
  ticketId: string,
  expiresAt: Date
): void {
  res.cookie(env.customerSessionCookieName, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: env.isProduction,
    maxAge: Math.max(0, expiresAt.getTime() - Date.now()),
    path: customerSessionCookiePath(ticketId),
  });
}

export function clearCustomerSessionCookie(res: Response, ticketId: string): void {
  res.clearCookie(env.customerSessionCookieName, {
    httpOnly: true,
    sameSite: "lax",
    secure: env.isProduction,
    path: customerSessionCookiePath(ticketId),
  });
}
