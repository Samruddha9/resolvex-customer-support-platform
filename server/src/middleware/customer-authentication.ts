import { Request, Response, NextFunction } from "express";
import { env } from "../config/env";
import { hashToken } from "../lib/tokens";
import { AppError } from "./error-handler";
import { getCustomerAuthContext } from "../modules/customer-auth/customer-auth.service";

function unauthenticated(): AppError {
  return new AppError(401, "CUSTOMER_UNAUTHENTICATED", "Authentication required.");
}

/**
 * Requires a valid customer session cookie and revalidates the parent
 * CustomerAccessToken on every request before attaching customer context.
 */
export async function requireCustomerAuth(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const token = req.cookies?.[env.customerSessionCookieName];
    if (!token) throw unauthenticated();
    req.customerAuth = await getCustomerAuthContext(hashToken(token));
    next();
  } catch (err) {
    next(err);
  }
}

/** Restricts a validated customer session to its own ticket scope. */
export function requireCustomerTicketAccess(
  req: Request,
  _res: Response,
  next: NextFunction
): void {
  const ctx = req.customerAuth;
  if (!ctx) {
    next(unauthenticated());
    return;
  }

  const ticketId = req.params.ticketId;
  const scoped =
    ticketId === ctx.session.ticketId &&
    ctx.ticket.id === ctx.session.ticketId &&
    ctx.ticket.businessId === ctx.session.businessId &&
    ctx.ticket.customerId === ctx.session.customerId &&
    ctx.customer.id === ctx.session.customerId &&
    ctx.customer.businessId === ctx.session.businessId;

  if (!scoped) {
    next(new AppError(404, "TICKET_NOT_FOUND", "Ticket not found."));
    return;
  }
  next();
}
