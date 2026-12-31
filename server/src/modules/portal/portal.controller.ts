import { Request, Response, NextFunction } from "express";
import { env } from "../../config/env";
import { AppError } from "../../middleware/error-handler";
import {
  clearCustomerSessionCookie,
  setCustomerSessionCookie,
} from "../../lib/customer-session-cookie";
import {
  createCustomerMessage,
  exchangeCustomerAccessToken,
  getPortalMessages,
  getPortalTicket,
  logoutCustomerSession,
} from "./portal.service";
import type { PortalMessagesQuery, ReplyBodyInput } from "./portal.schemas";

export function session(req: Request, res: Response, next: NextFunction): void {
  try {
    const ctx = req.customerAuth;
    if (!ctx) {
      throw new AppError(401, "CUSTOMER_UNAUTHENTICATED", "Authentication required.");
    }
    res.status(200).json({
      session: {
        customerSessionId: ctx.session.id,
        ticketId: ctx.session.ticketId,
        customerId: ctx.session.customerId,
        expiresAt: ctx.session.expiresAt,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function exchange(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const result = await exchangeCustomerAccessToken(req.body.token);
    setCustomerSessionCookie(res, result.rawSessionToken, result.ticketId, result.sessionExpiresAt);
    res.status(200).json({
      ticketId: result.ticketId,
      sessionExpiresAt: result.sessionExpiresAt,
    });
  } catch (err) {
    next(err);
  }
}

export function getTicket(req: Request, res: Response, next: NextFunction): void {
  try {
    const ctx = req.customerAuth;
    if (!ctx) {
      throw new AppError(401, "CUSTOMER_UNAUTHENTICATED", "Authentication required.");
    }
    res.status(200).json({ ticket: getPortalTicket(ctx) });
  } catch (err) {
    next(err);
  }
}

export async function getMessages(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const ctx = req.customerAuth;
    if (!ctx) {
      throw new AppError(401, "CUSTOMER_UNAUTHENTICATED", "Authentication required.");
    }
    const result = await getPortalMessages(
      ctx,
      req.query as unknown as PortalMessagesQuery
    );
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

export async function createMessage(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const ctx = req.customerAuth;
    if (!ctx) {
      throw new AppError(401, "CUSTOMER_UNAUTHENTICATED", "Authentication required.");
    }
    const message = await createCustomerMessage(
      ctx,
      (req.body as ReplyBodyInput).body
    );
    res.status(201).json({ message });
  } catch (err) {
    next(err);
  }
}

export async function logout(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const ticketId = req.params.ticketId;
    await logoutCustomerSession(req.cookies?.[env.customerSessionCookieName], ticketId);
    clearCustomerSessionCookie(res, ticketId);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
}
