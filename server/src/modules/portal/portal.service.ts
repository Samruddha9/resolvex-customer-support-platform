import { Prisma } from "@prisma/client";
import { customerSessionTtlMs } from "../../config/env";
import { prisma } from "../../lib/prisma";
import { appendTicketOutboxEvent } from "../../lib/outbox";
import { generateToken, hashToken } from "../../lib/tokens";
import { normalizeEmailAddress } from "../../lib/email-recipient-hash";
import { AppError } from "../../middleware/error-handler";
import { revokeCustomerSessionByTokenHash } from "../customer-auth/customer-auth.service";
import type { CustomerAuthContext } from "../customer-auth/customer-auth.service";
import { toPublicTicketDto, type PublicTicketDto } from "../public/public.dto";
import {
  decodeMessageCursor,
  encodeMessageCursor,
  toPortalMessageDto,
  type PortalMessageDto,
} from "./portal.dto";
import type { PortalMessagesQuery } from "./portal.schemas";

function ticketNotFound(): AppError {
  return new AppError(404, "TICKET_NOT_FOUND", "Ticket not found.");
}

interface LockedAccessToken {
  id: string;
  businessId: string;
  ticketId: string;
  customerId: string;
  status: string;
  expiresAt: Date;
}

export interface ExchangeCustomerAccessTokenResult {
  ticketId: string;
  sessionExpiresAt: Date;
  rawSessionToken: string;
}

function invalidAccessLink(): AppError {
  return new AppError(
    401,
    "CUSTOMER_ACCESS_LINK_INVALID",
    "Access link is invalid or expired."
  );
}

function sessionConflict(): AppError {
  return new AppError(
    409,
    "CUSTOMER_SESSION_CONFLICT",
    "Could not create the customer session. Please try again."
  );
}

function emailUnverified(): AppError {
  return new AppError(
    403,
    "EMAIL_UNVERIFIED",
    "Please verify your email address before accessing the portal."
  );
}

function isTokenHashUniqueViolation(err: unknown): boolean {
  if (
    !(err instanceof Prisma.PrismaClientKnownRequestError) ||
    err.code !== "P2002"
  ) {
    return false;
  }
  const meta = JSON.stringify(err.meta ?? {});
  return meta.includes("tokenHash") || err.message.includes("tokenHash");
}

async function exchangeOnce(
  rawAccessToken: string
): Promise<ExchangeCustomerAccessTokenResult> {
  const accessTokenHash = hashToken(rawAccessToken);

  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<LockedAccessToken[]>`
      SELECT id, "businessId", "ticketId", "customerId",
             status::text AS status, "expiresAt"
      FROM "CustomerAccessToken"
      WHERE "tokenHash" = ${accessTokenHash}
      FOR UPDATE
    `;

    const accessToken = rows[0];
    const now = new Date();
    if (!accessToken || accessToken.status !== "ACTIVE" || accessToken.expiresAt <= now) {
      throw invalidAccessLink();
    }

    const ticket = await tx.ticket.findUnique({
      where: { id: accessToken.ticketId },
      select: { id: true, businessId: true, customerId: true },
    });
    const customer = await tx.customer.findUnique({
      where: { id: accessToken.customerId },
      select: {
        id: true,
        businessId: true,
        email: true,
        emailVerifiedEmail: true,
        emailVerifiedAt: true,
      },
    });

    const consistent =
      ticket !== null &&
      customer !== null &&
      accessToken.ticketId === ticket.id &&
      accessToken.customerId === ticket.customerId &&
      accessToken.businessId === ticket.businessId &&
      customer.id === accessToken.customerId &&
      customer.businessId === ticket.businessId;
    if (!consistent) throw invalidAccessLink();

    // Phase 7A S3c / D-B1 (contract §3.3): portal sessions require a
    // verified email that still matches the customer's current address.
    // Runs after token consistency checks, before session creation.
    const verified =
      customer.email !== null &&
      customer.emailVerifiedAt !== null &&
      customer.emailVerifiedEmail !== null &&
      normalizeEmailAddress(customer.emailVerifiedEmail) ===
        normalizeEmailAddress(customer.email);
    if (!verified) throw emailUnverified();

    const rawSessionToken = generateToken();
    const sessionExpiresAt = new Date(now.getTime() + customerSessionTtlMs);
    const session = await tx.customerSession.create({
      data: {
        businessId: ticket.businessId,
        ticketId: ticket.id,
        customerId: customer.id,
        accessTokenId: accessToken.id,
        tokenHash: hashToken(rawSessionToken),
        expiresAt: sessionExpiresAt,
      },
    });

    await tx.customerAccessToken.update({
      where: { id: accessToken.id },
      data: { lastUsedAt: now, useCount: { increment: 1 } },
    });

    await tx.auditLog.create({
      data: {
        businessId: ticket.businessId,
        actorCustomerId: customer.id,
        action: "CUSTOMER_SESSION_CREATED",
        targetType: "CUSTOMER_SESSION",
        targetId: session.id,
        metadata: { ticketId: ticket.id, accessLinkId: accessToken.id },
      },
    });

    return { ticketId: ticket.id, sessionExpiresAt, rawSessionToken };
  });
}

export async function exchangeCustomerAccessToken(
  rawAccessToken: string
): Promise<ExchangeCustomerAccessTokenResult> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await exchangeOnce(rawAccessToken);
    } catch (err) {
      if (isTokenHashUniqueViolation(err)) {
        if (attempt === 0) continue;
        throw sessionConflict();
      }
      throw err;
    }
  }
  throw sessionConflict();
}

export interface PortalMessagesResult {
  messages: PortalMessageDto[];
  pagination: { nextCursor: string | null; hasMore: boolean };
}

/**
 * Returns the customer-safe ticket DTO for the authenticated session's own
 * ticket. The ticket is already bound to the session by
 * requireCustomerTicketAccess; only public-safe fields are exposed.
 */
export function getPortalTicket(ctx: CustomerAuthContext): PublicTicketDto {
  return toPublicTicketDto(ctx.ticket);
}

/**
 * Returns one oldest-first page of CUSTOMER/STAFF messages for the
 * authenticated ticket only. Keyset pagination on (createdAt, id) keeps the
 * ordering stable; the query is always pinned to the session ticketId so a
 * cursor can never cross ticket scope.
 */
export async function getPortalMessages(
  ctx: CustomerAuthContext,
  query: PortalMessagesQuery
): Promise<PortalMessagesResult> {
  const cursor = query.cursor ? decodeMessageCursor(query.cursor) : null;
  const ticketId = ctx.session.ticketId;

  const rows = await prisma.message.findMany({
    where: {
      ticketId,
      ...(cursor
        ? {
            OR: [
              { createdAt: { gt: cursor.createdAt } },
              { createdAt: cursor.createdAt, id: { gt: cursor.id } },
            ],
          }
        : {}),
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: query.limit + 1,
    select: { id: true, body: true, senderType: true, createdAt: true },
  });

  const hasMore = rows.length > query.limit;
  const page = rows.slice(0, query.limit);
  const last = page[page.length - 1];

  return {
    messages: page.map(toPortalMessageDto),
    pagination: {
      nextCursor: hasMore && last ? encodeMessageCursor(last) : null,
      hasMore,
    },
  };
}

/**
 * Creates a CUSTOMER reply on the authenticated session's own ticket.
 * Sender identity is derived exclusively from the customer auth context —
 * never from request input. One transaction covers the ticket scope recheck,
 * message creation, the Ticket.updatedAt bump, and the MESSAGE_CREATED audit;
 * any failure rolls back all writes. Replies are allowed on every ticket
 * status and never change status, priority, or assignment.
 */
export async function createCustomerMessage(
  ctx: CustomerAuthContext,
  body: string
): Promise<PortalMessageDto> {
  const ticketId = ctx.session.ticketId;
  const businessId = ctx.session.businessId;
  const customerId = ctx.session.customerId;

  return prisma.$transaction(async (tx) => {
    const ticket = await tx.ticket.findFirst({
      where: { id: ticketId, businessId, customerId },
      select: { id: true },
    });
    if (!ticket) throw ticketNotFound();

    const message = await tx.message.create({
      data: {
        ticketId,
        senderType: "CUSTOMER",
        customerId,
        userId: null,
        body,
      },
    });

    await tx.ticket.update({
      where: { id: ticketId },
      data: { updatedAt: new Date() },
    });

    await tx.auditLog.create({
      data: {
        businessId,
        actorCustomerId: customerId,
        actorUserId: null,
        action: "MESSAGE_CREATED",
        targetType: "TICKET",
        targetId: ticketId,
        metadata: { messageId: message.id, senderType: "CUSTOMER" },
      },
    });

    // Phase 7A S2a (7A-12/7A-39): durable outbox event in the same tx.
    await appendTicketOutboxEvent(tx, {
      businessId,
      ticketId,
      type: "CUSTOMER_MESSAGE_CREATED",
      payload: { customerId, messageId: message.id },
    });

    return toPortalMessageDto(message);
  });
}

/**
 * Tolerant logout: revokes only the presented session when it belongs to the
 * requested ticket. Missing, invalid, expired, revoked, or cross-ticket
 * sessions are ignored so the cookie can still be cleared safely.
 */
export async function logoutCustomerSession(
  rawSessionToken: string | undefined,
  ticketId: string
): Promise<void> {
  if (!rawSessionToken) return;

  const tokenHash = hashToken(rawSessionToken);
  const session = await prisma.customerSession.findUnique({
    where: { tokenHash },
    select: { ticketId: true },
  });
  if (!session || session.ticketId !== ticketId) return;

  await revokeCustomerSessionByTokenHash(tokenHash);
}
