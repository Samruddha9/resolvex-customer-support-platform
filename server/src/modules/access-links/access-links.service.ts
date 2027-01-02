import { Prisma } from "@prisma/client";
import type { AuditAction, CustomerAccessToken } from "@prisma/client";
import { customerAccessTokenTtlMs } from "../../config/env";
import { prisma } from "../../lib/prisma";
import { generateToken, hashToken } from "../../lib/tokens";
import { queueStaffAccessLinkEmailTx } from "../../lib/access-link-email";
import { resolveEmailSecretKeyringFromEnv } from "../../integrations/email/runtime";
import { AppError } from "../../middleware/error-handler";
import {
  buildAccessUrl,
  toAccessLinkMetadata,
  type AccessLinkMetadataDto,
  type IssuedAccessLinkResult,
} from "./access-links.dto";

type Tx = Prisma.TransactionClient;

interface LockedTicket {
  id: string;
  customerId: string;
  reference: string;
}

function ticketNotFound(): AppError {
  return new AppError(404, "TICKET_NOT_FOUND", "Ticket not found.");
}

function accessLinkNotFound(): AppError {
  return new AppError(404, "ACCESS_LINK_NOT_FOUND", "Access link not found.");
}

function accessLinkNotActive(): AppError {
  return new AppError(409, "ACCESS_LINK_NOT_ACTIVE", "Access link is not active.");
}

function activeLinkExists(): AppError {
  return new AppError(
    409,
    "ACCESS_LINK_ACTIVE_EXISTS",
    "An active access link already exists for this ticket."
  );
}

function accessLinkConflict(): AppError {
  return new AppError(
    409,
    "ACCESS_LINK_CONFLICT",
    "Could not complete the access-link operation. Please try again."
  );
}

function isUniqueViolation(err: unknown): err is Prisma.PrismaClientKnownRequestError {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002"
  );
}

function isTokenHashUniqueViolation(err: unknown): boolean {
  if (!isUniqueViolation(err)) return false;
  const meta = JSON.stringify(err.meta ?? {});
  return meta.includes("tokenHash") || err.message.includes("tokenHash");
}

async function lockTicket(
  tx: Tx,
  businessId: string,
  ticketId: string
): Promise<LockedTicket> {
  const rows = await tx.$queryRaw<Array<{ id: string; customerId: string; reference: string }>>`
    SELECT id, "customerId", "reference"
    FROM "Ticket"
    WHERE id = ${ticketId} AND "businessId" = ${businessId}
    FOR UPDATE
  `;
  if (rows.length !== 1) throw ticketNotFound();
  return rows[0];
}

async function expireStaleActiveLinks(
  tx: Tx,
  ticketId: string,
  now: Date
): Promise<void> {
  await tx.customerAccessToken.updateMany({
    where: { ticketId, status: "ACTIVE", expiresAt: { lte: now } },
    data: { status: "EXPIRED" },
  });
}

async function lockRemainingActiveAccessToken(
  tx: Tx,
  ticketId: string
): Promise<{ id: string } | null> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id
    FROM "CustomerAccessToken"
    WHERE "ticketId" = ${ticketId}
      AND status = 'ACTIVE'::"CustomerAccessTokenStatus"
    FOR UPDATE
  `;
  return rows[0] ?? null;
}

async function revokeAccessTokenAndSessions(
  tx: Tx,
  accessTokenId: string,
  actorUserId: string,
  now: Date
): Promise<number> {
  await tx.customerAccessToken.update({
    where: { id: accessTokenId },
    data: { status: "REVOKED", revokedAt: now, revokedByUserId: actorUserId },
  });
  const revoked = await tx.customerSession.updateMany({
    where: { accessTokenId, revokedAt: null },
    data: { revokedAt: now },
  });
  return revoked.count;
}

async function writeAudit(
  tx: Tx,
  businessId: string,
  actorUserId: string,
  action: AuditAction,
  ticketId: string,
  metadata: Prisma.InputJsonObject
): Promise<void> {
  await tx.auditLog.create({
    data: {
      businessId,
      actorUserId,
      action,
      targetType: "TICKET",
      targetId: ticketId,
      metadata,
    },
  });
}

/**
 * Phase 7A S3d (contract Rev 2.7 §3.4/§14.6): queues the
 * CUSTOMER_ACCESS_LINK email for a staff-issued token when the
 * customer is verified. Supplementary channel — skipped when email is
 * unconfigured or the customer is unverified.
 */
async function queueAccessLinkEmail(
  tx: Tx,
  args: {
    businessId: string;
    ticket: LockedTicket;
    accessTokenId: string;
    rawToken: string;
    tokenSource: "STAFF_ISSUED" | "STAFF_REISSUED";
  }
): Promise<void> {
  const keyring = resolveEmailSecretKeyringFromEnv();
  if (!keyring) return;
  const [customer, business] = await Promise.all([
    tx.customer.findFirst({
      where: { id: args.ticket.customerId, businessId: args.businessId },
      select: {
        id: true,
        email: true,
        emailVerifiedEmail: true,
        emailVerifiedAt: true,
      },
    }),
    tx.business.findUnique({
      where: { id: args.businessId },
      select: { name: true },
    }),
  ]);
  if (!customer) return;
  await queueStaffAccessLinkEmailTx(tx, {
    accessTokenId: args.accessTokenId,
    rawToken: args.rawToken,
    ticketId: args.ticket.id,
    customerId: customer.id,
    businessId: args.businessId,
    customerEmail: customer.email,
    customerEmailVerifiedEmail: customer.emailVerifiedEmail,
    customerEmailVerifiedAt: customer.emailVerifiedAt,
    businessName: business?.name ?? "ResolveX",
    reference: args.ticket.reference,
    secretKeyring: keyring,
    tokenSource: args.tokenSource,
  });
}

async function issueAccessLinkOnce(
  actorUserId: string,
  businessId: string,
  ticketId: string
): Promise<{ link: CustomerAccessToken; rawToken: string }> {
  return prisma.$transaction(async (tx) => {
    const ticket = await lockTicket(tx, businessId, ticketId);
    const now = new Date();
    await expireStaleActiveLinks(tx, ticketId, now);

    const active = await tx.customerAccessToken.findFirst({
      where: { ticketId, status: "ACTIVE", expiresAt: { gt: now } },
      select: { id: true },
    });
    if (active) throw activeLinkExists();

    const rawToken = generateToken();
    const link = await tx.customerAccessToken.create({
      data: {
        businessId,
        ticketId,
        customerId: ticket.customerId,
        tokenHash: hashToken(rawToken),
        status: "ACTIVE",
        expiresAt: new Date(now.getTime() + customerAccessTokenTtlMs),
        source: "STAFF_ISSUED",
        createdByUserId: actorUserId,
      },
    });

    await writeAudit(tx, businessId, actorUserId, "CUSTOMER_ACCESS_ISSUED", ticketId, {
      accessLinkId: link.id,
      source: "STAFF_ISSUED",
    });

    await queueAccessLinkEmail(tx, {
      businessId,
      ticket,
      accessTokenId: link.id,
      rawToken,
      tokenSource: "STAFF_ISSUED",
    });

    return { link, rawToken };
  });
}

export async function issueAccessLink(
  actorUserId: string,
  businessId: string,
  ticketId: string
): Promise<IssuedAccessLinkResult> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const created = await issueAccessLinkOnce(actorUserId, businessId, ticketId);
      return {
        accessLink: toAccessLinkMetadata(created.link),
        accessUrl: buildAccessUrl(created.rawToken),
      };
    } catch (err) {
      if (isTokenHashUniqueViolation(err)) {
        if (attempt === 0) continue;
        throw accessLinkConflict();
      }
      if (isUniqueViolation(err)) throw activeLinkExists();
      throw err;
    }
  }
  throw accessLinkConflict();
}

async function reissueAccessLinkOnce(
  actorUserId: string,
  businessId: string,
  ticketId: string
): Promise<{ link: CustomerAccessToken; rawToken: string }> {
  return prisma.$transaction(async (tx) => {
    const ticket = await lockTicket(tx, businessId, ticketId);
    const now = new Date();
    await expireStaleActiveLinks(tx, ticketId, now);

    const previous = await lockRemainingActiveAccessToken(tx, ticketId);
    let revokedSessionCount = 0;
    if (previous) {
      revokedSessionCount = await revokeAccessTokenAndSessions(
        tx,
        previous.id,
        actorUserId,
        now
      );
    }

    const rawToken = generateToken();
    const link = await tx.customerAccessToken.create({
      data: {
        businessId,
        ticketId,
        customerId: ticket.customerId,
        tokenHash: hashToken(rawToken),
        status: "ACTIVE",
        expiresAt: new Date(now.getTime() + customerAccessTokenTtlMs),
        source: "STAFF_REISSUED",
        createdByUserId: actorUserId,
      },
    });

    await writeAudit(tx, businessId, actorUserId, "CUSTOMER_ACCESS_REISSUED", ticketId, {
      accessLinkId: link.id,
      previousAccessTokenId: previous?.id ?? null,
      revokedSessionCount,
      source: "STAFF_REISSUED",
    });

    await queueAccessLinkEmail(tx, {
      businessId,
      ticket,
      accessTokenId: link.id,
      rawToken,
      tokenSource: "STAFF_REISSUED",
    });

    return { link, rawToken };
  });
}

export async function reissueAccessLink(
  actorUserId: string,
  businessId: string,
  ticketId: string
): Promise<IssuedAccessLinkResult> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const created = await reissueAccessLinkOnce(actorUserId, businessId, ticketId);
      return {
        accessLink: toAccessLinkMetadata(created.link),
        accessUrl: buildAccessUrl(created.rawToken),
      };
    } catch (err) {
      if (isTokenHashUniqueViolation(err)) {
        if (attempt === 0) continue;
        throw accessLinkConflict();
      }
      if (isUniqueViolation(err)) throw accessLinkConflict();
      throw err;
    }
  }
  throw accessLinkConflict();
}

export async function revokeAccessLink(
  actorUserId: string,
  businessId: string,
  ticketId: string,
  linkId: string
): Promise<{ accessLink: AccessLinkMetadataDto }> {
  const link = await prisma.$transaction(async (tx) => {
    await lockTicket(tx, businessId, ticketId);
    const now = new Date();

    const rows = await tx.$queryRaw<Array<{ id: string; status: string }>>`
      SELECT id, status::text AS status
      FROM "CustomerAccessToken"
      WHERE id = ${linkId}
        AND "ticketId" = ${ticketId}
        AND "businessId" = ${businessId}
      FOR UPDATE
    `;
    const current = rows[0];
    if (!current) throw accessLinkNotFound();
    if (current.status !== "ACTIVE") throw accessLinkNotActive();

    const revokedSessionCount = await revokeAccessTokenAndSessions(
      tx,
      current.id,
      actorUserId,
      now
    );

    await writeAudit(tx, businessId, actorUserId, "CUSTOMER_ACCESS_REVOKED", ticketId, {
      accessLinkId: current.id,
      revokedSessionCount,
    });

    return tx.customerAccessToken.findUniqueOrThrow({ where: { id: current.id } });
  });

  return { accessLink: toAccessLinkMetadata(link) };
}

export async function listAccessLinks(
  businessId: string,
  ticketId: string
): Promise<{ accessLinks: AccessLinkMetadataDto[] }> {
  const ticket = await prisma.ticket.findFirst({
    where: { id: ticketId, businessId },
    select: { id: true },
  });
  if (!ticket) throw ticketNotFound();

  const rows = await prisma.customerAccessToken.findMany({
    where: { ticketId, businessId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      status: true,
      source: true,
      expiresAt: true,
      revokedAt: true,
      lastUsedAt: true,
      useCount: true,
      createdAt: true,
    },
  });

  return { accessLinks: rows.map((row) => toAccessLinkMetadata(row)) };
}
