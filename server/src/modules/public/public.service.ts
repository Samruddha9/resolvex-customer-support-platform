import { Prisma } from "@prisma/client";
import type { TicketCategory } from "@prisma/client";
import { customerAccessTokenTtlMs } from "../../config/env";
import { prisma } from "../../lib/prisma";
import { appendTicketOutboxEvent } from "../../lib/outbox";
import { generateToken, hashToken } from "../../lib/tokens";
import { nextTicketReference } from "../../lib/ticket-references";
import { AppError } from "../../middleware/error-handler";
import { buildAccessUrl } from "../access-links/access-links.dto";
import { toPublicTicketDto, type PublicTicketDto } from "./public.dto";
import type { PublicSubmissionInput } from "./public.schemas";

type Tx = Prisma.TransactionClient;

/**
 * Idempotency records are retained for 24 hours. After expiry the same
 * (businessId, keyHash) row is reused through a conditional atomic update.
 */
const PUBLIC_SUBMISSION_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_SUBMISSION_ATTEMPTS = 3;

export type PublicSubmissionResult =
  | { duplicate: true }
  | {
      duplicate: false;
      ticket: PublicTicketDto;
      access: { url: string; expiresAt: Date };
    };

export interface NormalizedSubmission {
  name: string;
  email: string;
  subject: string;
  description: string;
  category: TicketCategory | null;
}

/** Internal sentinel: the idempotency row was claimed concurrently. */
class IdempotencyRaceError extends Error {}

function businessUnavailable(): AppError {
  return new AppError(404, "BUSINESS_UNAVAILABLE", "This business is unavailable.");
}

function submissionRejected(): AppError {
  return new AppError(
    400,
    "PUBLIC_SUBMISSION_REJECTED",
    "Unable to process this submission."
  );
}

function submissionConflict(): AppError {
  return new AppError(
    409,
    "PUBLIC_SUBMISSION_CONFLICT",
    "This submission conflicts with an existing request."
  );
}

function isUniqueViolation(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002"
  );
}

/** Resolves an active business by slug; unknown/inactive share one 404. */
export async function resolveActiveBusiness(
  slug: string
): Promise<{ id: string }> {
  const business = await prisma.business.findUnique({
    where: { slug },
    select: { id: true, isActive: true },
  });
  if (!business || !business.isActive) throw businessUnavailable();
  return { id: business.id };
}

/**
 * Canonical normalization for hashing and persistence: trims surrounding
 * whitespace, lowercases email, preserves casing of other fields, and treats
 * omitted/null category identically. Key order is fixed by the literal.
 */
export function normalizeSubmission(input: PublicSubmissionInput): NormalizedSubmission {
  return {
    name: input.name.trim(),
    email: input.email.trim().toLowerCase(),
    subject: input.subject.trim(),
    description: input.description.trim(),
    category: input.category ?? null,
  };
}

async function lockCustomerRow(
  tx: Tx,
  businessId: string,
  customerId: string
): Promise<{ id: string; status: string } | null> {
  const rows = await tx.$queryRaw<Array<{ id: string; status: string }>>`
    SELECT id, status::text AS status
    FROM "Customer"
    WHERE id = ${customerId} AND "businessId" = ${businessId}
    FOR UPDATE
  `;
  return rows[0] ?? null;
}

/**
 * Matches an existing customer by normalized email within the business or
 * creates one. Existing rows are locked FOR UPDATE and rechecked for
 * archival; archived customers get the generic 400. A concurrent create
 * surfaces as P2002 on [businessId, email] and is retried by the caller.
 */
async function findOrCreateCustomerId(
  tx: Tx,
  businessId: string,
  normalized: NormalizedSubmission
): Promise<string> {
  const existing = await tx.customer.findFirst({
    where: { businessId, email: normalized.email },
    select: { id: true },
  });

  if (existing) {
    const locked = await lockCustomerRow(tx, businessId, existing.id);
    if (!locked || locked.status !== "ACTIVE") throw submissionRejected();
    return locked.id;
  }

  const created = await tx.customer.create({
    data: {
      businessId,
      name: normalized.name,
      email: normalized.email,
      phone: null,
      company: null,
      notes: null,
    },
    select: { id: true },
  });
  return created.id;
}

async function submitOnce(
  businessId: string,
  keyHash: string,
  requestHash: string,
  normalized: NormalizedSubmission
): Promise<PublicSubmissionResult> {
  return prisma.$transaction(async (tx) => {
    const now = new Date();

    // Idempotency pre-check: unexpired records replay or conflict before any
    // mutation; expired records are reused via conditional update below.
    const existing = await tx.publicSubmissionIdempotency.findUnique({
      where: { businessId_keyHash: { businessId, keyHash } },
    });
    if (existing && existing.expiresAt > now) {
      if (existing.requestHash !== requestHash) throw submissionConflict();
      // Replay returns no ticket or access URL — the raw URL was disclosed
      // exactly once in the original 201 response.
      return { duplicate: true };
    }

    const customerId = await findOrCreateCustomerId(tx, businessId, normalized);
    const reference = await nextTicketReference(tx, businessId);

    const ticket = await tx.ticket.create({
      data: {
        businessId,
        customerId,
        reference,
        subject: normalized.subject,
        description: normalized.description,
        category: normalized.category,
        status: "OPEN",
        priority: "MEDIUM",
        assigneeId: null,
        createdByUserId: null,
      },
    });

    await tx.message.create({
      data: {
        ticketId: ticket.id,
        senderType: "CUSTOMER",
        customerId,
        body: normalized.description,
      },
    });

    const rawAccessToken = generateToken();
    const accessToken = await tx.customerAccessToken.create({
      data: {
        businessId,
        ticketId: ticket.id,
        customerId,
        tokenHash: hashToken(rawAccessToken),
        status: "ACTIVE",
        expiresAt: new Date(now.getTime() + customerAccessTokenTtlMs),
        source: "PORTAL_SUBMISSION",
      },
    });

    await tx.auditLog.create({
      data: {
        businessId,
        actorCustomerId: customerId,
        action: "TICKET_CREATED",
        targetType: "TICKET",
        targetId: ticket.id,
        metadata: {
          ticketId: ticket.id,
          reference: ticket.reference,
          customerId,
        },
      },
    });

    await tx.auditLog.create({
      data: {
        businessId,
        actorCustomerId: customerId,
        action: "CUSTOMER_ACCESS_ISSUED",
        targetType: "TICKET",
        targetId: ticket.id,
        metadata: {
          accessLinkId: accessToken.id,
          source: "PORTAL_SUBMISSION",
        },
      },
    });

    // Phase 7A S2a (7A-02/7A-28/7A-39): exactly one TICKET_CREATED event —
    // the initial customer message is part of the submission, not a reply.
    await appendTicketOutboxEvent(tx, {
      businessId,
      ticketId: ticket.id,
      type: "TICKET_CREATED",
      payload: {
        actorUserId: null,
        customerId,
        assigneeMembershipId: null,
      },
    });

    const idempotencyExpiresAt = new Date(
      now.getTime() + PUBLIC_SUBMISSION_IDEMPOTENCY_TTL_MS
    );
    if (existing) {
      // Conditional atomic reuse of the expired row (Decision 40). A
      // concurrent claimer makes this update match 0 rows; we roll back and
      // retry so the pre-check can replay/conflict correctly.
      const claimed = await tx.publicSubmissionIdempotency.updateMany({
        where: {
          id: existing.id,
          businessId,
          keyHash,
          expiresAt: { lte: now },
        },
        data: {
          requestHash,
          ticketId: ticket.id,
          expiresAt: idempotencyExpiresAt,
        },
      });
      if (claimed.count !== 1) throw new IdempotencyRaceError();
    } else {
      // Unique [businessId, keyHash] violation propagates as P2002; the
      // transaction rolls back and the bounded retry replays/conflicts.
      await tx.publicSubmissionIdempotency.create({
        data: {
          businessId,
          keyHash,
          requestHash,
          ticketId: ticket.id,
          expiresAt: idempotencyExpiresAt,
        },
      });
    }

    return {
      duplicate: false,
      ticket: toPublicTicketDto(ticket),
      access: {
        url: buildAccessUrl(rawAccessToken),
        expiresAt: accessToken.expiresAt,
      },
    };
  });
}

/**
 * SHA-256 over the canonical normalized payload. The idempotency key and
 * business ID are excluded; business scope is enforced by the unique
 * [businessId, keyHash] constraint.
 */
export function submissionRequestHash(normalized: NormalizedSubmission): string {
  return hashToken(JSON.stringify(normalized));
}

export async function submitPublicTicket(
  businessId: string,
  idempotencyKey: string,
  input: PublicSubmissionInput
): Promise<PublicSubmissionResult> {
  const normalized = normalizeSubmission(input);
  const keyHash = hashToken(idempotencyKey);
  const requestHash = submissionRequestHash(normalized);

  for (let attempt = 0; attempt < MAX_SUBMISSION_ATTEMPTS; attempt += 1) {
    try {
      return await submitOnce(businessId, keyHash, requestHash, normalized);
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (isUniqueViolation(err) || err instanceof IdempotencyRaceError) continue;
      throw err;
    }
  }
  throw submissionConflict();
}
