import type {
  CustomerAccessToken,
  CustomerSession,
  Prisma,
} from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { AppError } from "../../middleware/error-handler";

export type CustomerSessionWithRelations = Prisma.CustomerSessionGetPayload<{
  include: { accessToken: true; ticket: true; customer: true };
}>;

export interface CustomerAuthContext {
  session: CustomerSessionWithRelations;
  accessToken: NonNullable<CustomerSessionWithRelations["accessToken"]>;
  ticket: NonNullable<CustomerSessionWithRelations["ticket"]>;
  customer: NonNullable<CustomerSessionWithRelations["customer"]>;
}

type SessionValidity = Pick<CustomerSession, "expiresAt" | "revokedAt"> | null;
type AccessTokenValidity =
  | Pick<CustomerAccessToken, "status" | "expiresAt">
  | null;

/**
 * Mandatory customer-session usability check. The parent access token must
 * exist, be ACTIVE, and be unexpired; the session itself must be unrevoked and
 * unexpired. Customer archival is intentionally not part of this predicate.
 */
export function isCustomerSessionUsable(
  session: SessionValidity,
  accessToken: AccessTokenValidity,
  now: Date = new Date()
): boolean {
  if (!session || !accessToken) return false;
  if (session.revokedAt !== null || session.expiresAt <= now) return false;
  if (accessToken.status !== "ACTIVE" || accessToken.expiresAt <= now) return false;
  return true;
}

function invalidCustomerSession(): AppError {
  return new AppError(
    401,
    "CUSTOMER_SESSION_INVALID",
    "Customer session is invalid or expired."
  );
}

export async function getCustomerAuthContext(
  tokenHash: string
): Promise<CustomerAuthContext> {
  const session = await prisma.customerSession.findUnique({
    where: { tokenHash },
    include: { accessToken: true, ticket: true, customer: true },
  });

  if (!session) throw invalidCustomerSession();

  const { accessToken, ticket, customer } = session;
  if (!isCustomerSessionUsable(session, accessToken) || !accessToken || !ticket || !customer) {
    throw invalidCustomerSession();
  }

  const consistent =
    ticket.id === session.ticketId &&
    ticket.businessId === session.businessId &&
    ticket.customerId === session.customerId &&
    customer.id === session.customerId &&
    customer.businessId === session.businessId &&
    accessToken.ticketId === session.ticketId &&
    accessToken.customerId === session.customerId &&
    accessToken.businessId === session.businessId;
  if (!consistent) throw invalidCustomerSession();

  return { session, accessToken, ticket, customer };
}

/** Revokes exactly one customer session by its token hash (future logout use). */
export async function revokeCustomerSessionByTokenHash(tokenHash: string): Promise<void> {
  await prisma.customerSession.updateMany({
    where: { tokenHash, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}
