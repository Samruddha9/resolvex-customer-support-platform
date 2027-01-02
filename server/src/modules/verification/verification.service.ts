import { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { generateToken, hashToken } from "../../lib/tokens";
import { normalizeEmailAddress } from "../../lib/email-recipient-hash";
import {
  encryptEmailSecret,
  type EmailSecretKeyring,
} from "../../lib/email-secret-crypto";
import { resolveEmailSecretKeyringFromEnv } from "../../integrations/email/runtime";
import {
  customerAccessTokenTtlMs,
  customerEmailVerificationTtlMs,
} from "../../config/env";
import {
  insertEmailDeliveryTx,
  insertEmailDeliverySecretTx,
  validateExistingAccessLinkDeliveryTx,
} from "../../lib/email-deliveries";
import { AppError } from "../../middleware/error-handler";

/**
 * Phase 7A S3c — customer email verification lifecycle
 * (frozen contract §3.2, §8 lock graph, §9 B3, D-C1/D-E1/D-B1).
 *
 * Transaction shape (single tx, Customer-first lock order):
 *   1. Resolve token row by tokenHash (unlocked pre-read; the customer
 *      lock below serializes all writers for this customer).
 *   2. SELECT Customer FOR UPDATE.
 *   3. ALREADY_VERIFIED short-circuit → invalidate outstanding tokens.
 *   4. Stale/expired conditional invalidation → commit invalidation
 *      ONLY (normal return, no throw).
 *   5. Atomic consume (conditional UPDATE; 0 rows ⇒ concurrent replay).
 *   6. Set emailVerifiedAt/emailVerifiedEmail.
 *   7. Invalidate all other outstanding tokens (customer-wide sweep).
 *   8. Revoke all ACTIVE CustomerAccessTokens + cascade sessions.
 *   9. Eligibility scan (plain SELECT, NO ticket locks — D-E1).
 *  10. Per ticket: delivery-first replacement (ON CONFLICT) → on
 *      conflict, B3 holistic validation → token + secret + confirmation.
 *  11. AuditLog; COMMIT.
 *
 * TIMESTAMP NOTE: verification-token expiresAt is written/read in the
 * Prisma JS-Date domain (UTC digits). Expiry is therefore evaluated
 * JS-side from the pre-read row — NOT via SQL now() — because the
 * session TimeZone is non-UTC and SQL now() would skew the comparison
 * (same rule that governs delivery timestamps, applied in reverse:
 * never mix domains within one comparison).
 */

export type VerifyEmailOutcome = "VERIFIED" | "ALREADY_VERIFIED" | "EXPIRED";

function verificationInvalid(): AppError {
  return new AppError(
    400,
    "EMAIL_VERIFICATION_INVALID",
    "This verification link is invalid or has expired."
  );
}

function verificationUnavailable(): AppError {
  return new AppError(
    500,
    "EMAIL_VERIFICATION_UNAVAILABLE",
    "Email verification is not configured."
  );
}

interface LockedCustomer {
  id: string;
  businessId: string;
  email: string | null;
  emailVerifiedEmail: string | null;
  emailVerifiedAt: Date | null;
}

async function lockCustomer(
  tx: Prisma.TransactionClient,
  customerId: string
): Promise<LockedCustomer | null> {
  const rows = await tx.$queryRaw<LockedCustomer[]>(
    Prisma.sql`SELECT "id","businessId","email","emailVerifiedEmail",
        "emailVerifiedAt"
      FROM "Customer" WHERE "id"=${customerId} FOR UPDATE`
  );
  return rows[0] ?? null;
}

/** Invalidate every outstanding (unused, uninvalidated) token. */
async function invalidateOutstandingTokens(
  tx: Prisma.TransactionClient,
  customerId: string
): Promise<void> {
  await tx.$executeRaw(
    Prisma.sql`UPDATE "CustomerEmailVerificationToken"
      SET "invalidatedAt"=now()
      WHERE "customerId"=${customerId}
        AND "usedAt" IS NULL AND "invalidatedAt" IS NULL`
  );
}

/**
 * Revoke every ACTIVE access token for the customer and cascade-revoke
 * their sessions (contract §3.2 step 6 — every pre-verification
 * credential is potentially disclosed).
 */
async function revokeAccessTokensAndSessions(
  tx: Prisma.TransactionClient,
  customerId: string,
  businessId: string
): Promise<number> {
  const revoked = await tx.$queryRaw<{ id: string }[]>(
    Prisma.sql`UPDATE "CustomerAccessToken"
      SET "status"='REVOKED'::"CustomerAccessTokenStatus",
          "revokedAt"=now(), "revokedByUserId"=NULL
      WHERE "customerId"=${customerId} AND "businessId"=${businessId}
        AND "status"='ACTIVE'
      RETURNING "id"`
  );
  if (revoked.length > 0) {
    await tx.$executeRaw(
      Prisma.sql`UPDATE "CustomerSession"
        SET "revokedAt"=now()
        WHERE "accessTokenId" IN (${Prisma.join(
          revoked.map((r) => r.id)
        )})
          AND "revokedAt" IS NULL`
    );
  }
  return revoked.length;
}

interface EligibleTicket {
  id: string;
  reference: string;
}

/** D-E1 scan — tickets with ≥1 historical access-token row. NO ticket
 *  locks (deadlock rule, contract §8). */
async function eligibleTickets(
  tx: Prisma.TransactionClient,
  customerId: string,
  businessId: string
): Promise<EligibleTicket[]> {
  return tx.$queryRaw<EligibleTicket[]>(
    Prisma.sql`SELECT t."id", t."reference"
      FROM "Ticket" t
      WHERE t."customerId"=${customerId} AND t."businessId"=${businessId}
        AND EXISTS (
          SELECT 1 FROM "CustomerAccessToken" cat
          WHERE cat."ticketId" = t."id"
        )
      ORDER BY t."createdAt", t."id"`
  );
}

export interface VerifyEmailParams {
  businessId: string;
  rawToken: string;
}

/**
 * Consumes a verification token and performs the full verify
 * transaction. Returns VERIFIED / ALREADY_VERIFIED / EXPIRED (the
 * latter commits only the stale-token invalidation); throws
 * AppError(EMAIL_VERIFICATION_INVALID) for unknown/used/invalidated/
 * concurrent-replay tokens.
 */
export async function verifyCustomerEmail(
  params: VerifyEmailParams
): Promise<VerifyEmailOutcome> {
  const tokenHash = hashToken(params.rawToken);

  const tokenRow = await prisma.customerEmailVerificationToken.findUnique({
    where: { tokenHash },
    select: {
      id: true,
      customerId: true,
      businessId: true,
      targetEmail: true,
      expiresAt: true,
      usedAt: true,
      invalidatedAt: true,
    },
  });
  // Unknown token, wrong business, or already consumed/invalidated —
  // one generic failure (no customer enumeration).
  if (
    !tokenRow ||
    tokenRow.businessId !== params.businessId ||
    tokenRow.usedAt !== null ||
    tokenRow.invalidatedAt !== null
  ) {
    throw verificationInvalid();
  }

  // Secret keyring is required to write replacement credentials —
  // fail closed rather than commit a verify with undeliverable links.
  const secretKeyring = resolveEmailSecretKeyringFromEnv();
  if (!secretKeyring) throw verificationUnavailable();

  const business = await prisma.business.findUnique({
    where: { id: params.businessId },
    select: { name: true },
  });
  const businessName = business?.name ?? "ResolveX Support";

  const consumedTokenId = tokenRow.id;
  const verifiedEmail = normalizeEmailAddress(tokenRow.targetEmail);
  // JS-domain expiry (see TIMESTAMP NOTE above).
  const expired = tokenRow.expiresAt.getTime() <= Date.now();

  return prisma.$transaction(async (tx) => {
    // 1-2. Customer FOR UPDATE — serializes verify txs and submissions.
    const customer = await lockCustomer(tx, tokenRow.customerId);
    if (!customer || customer.businessId !== params.businessId) {
      throw verificationInvalid();
    }

    // 3. ALREADY_VERIFIED short-circuit (contract §3.2 step 2): the
    //    locked row's verified email equals this token's target.
    if (
      customer.emailVerifiedAt !== null &&
      customer.emailVerifiedEmail !== null &&
      normalizeEmailAddress(customer.emailVerifiedEmail) ===
        normalizeEmailAddress(tokenRow.targetEmail)
    ) {
      await invalidateOutstandingTokens(tx, customer.id);
      return "ALREADY_VERIFIED" as const;
    }

    // 4. Stale/expired invalidation (B1) — conditional; commits alone.
    //    `expired` is the JS-domain flag; targetEmail mismatch is SQL.
    const stale = await tx.$executeRaw(
      Prisma.sql`UPDATE "CustomerEmailVerificationToken"
        SET "invalidatedAt"=now()
        WHERE "id"=${consumedTokenId}
          AND "usedAt" IS NULL AND "invalidatedAt" IS NULL
          AND (${expired}
               OR lower(btrim("targetEmail"))
                    <> lower(btrim(${customer.email ?? ""})))`
    );
    if (stale === 1) {
      // Invalidation persists; NO other state mutated (steps 5+ never ran).
      return "EXPIRED" as const;
    }

    // 5. Atomic consume — 0 rows ⇒ concurrently consumed ⇒ replay-safe.
    const consumed = await tx.$executeRaw(
      Prisma.sql`UPDATE "CustomerEmailVerificationToken"
        SET "usedAt"=now()
        WHERE "id"=${consumedTokenId}
          AND "usedAt" IS NULL AND "invalidatedAt" IS NULL
          AND NOT ${expired}`
    );
    if (consumed !== 1) throw verificationInvalid();

    // 6. Record verified state on the customer.
    await tx.customer.update({
      where: { id: customer.id },
      data: {
        emailVerifiedAt: new Date(),
        emailVerifiedEmail: verifiedEmail,
      },
    });

    // 7. Invalidate all other outstanding tokens (customer-wide sweep).
    await invalidateOutstandingTokens(tx, customer.id);

    // 8. Revoke all ACTIVE access tokens + cascade sessions.
    await revokeAccessTokensAndSessions(tx, customer.id, params.businessId);

    // 9-13. Replacement credentials per eligible ticket (D-E1, B3).
    const tickets = await eligibleTickets(
      tx,
      customer.id,
      params.businessId
    );
    for (const ticket of tickets) {
      const rawToken = generateToken();
      const delivery = await insertEmailDeliveryTx(tx, {
        idempotencyKey: `email:access-link:${ticket.id}:${consumedTokenId}`,
        kind: "CUSTOMER_ACCESS_LINK",
        businessId: params.businessId,
        ticketId: ticket.id,
        recipientEmail: verifiedEmail,
        recipientCustomerId: customer.id,
        templateId: "customer-access-link",
        templateVersion: "v1",
        templateData: {
          businessName,
          reference: ticket.reference,
        },
        orderingKey: `ticket:${ticket.id}`,
      });

      if (delivery.inserted) {
        // Delivery-first: credential only exists because the delivery
        // row committed in this tx (contract §3.2 step 7d-e).
        await tx.customerAccessToken.create({
          data: {
            businessId: params.businessId,
            ticketId: ticket.id,
            customerId: customer.id,
            tokenHash: hashToken(rawToken),
            status: "ACTIVE",
            expiresAt: new Date(Date.now() + customerAccessTokenTtlMs),
            source: "EMAIL_VERIFICATION_REPLACEMENT",
          },
        });
        await insertEmailDeliverySecretTx(
          tx,
          delivery.deliveryId,
          encryptEmailSecret(rawToken, secretKeyring)
        );
      } else {
        // B3: validate the existing delivery holistically — any
        // mismatch aborts the tx via EmailDeliveryIntegrityError.
        await validateExistingAccessLinkDeliveryTx(
          tx,
          delivery.deliveryId,
          {
            ticketId: ticket.id,
            customerId: customer.id,
            businessId: params.businessId,
            recipientEmail: verifiedEmail,
            tokenSource: "EMAIL_VERIFICATION_REPLACEMENT",
          },
          secretKeyring
        );
      }

      // Once-per-ticket-ever confirmation (ON CONFLICT ⇒ skip).
      await insertEmailDeliveryTx(tx, {
        idempotencyKey: `email:confirm:${ticket.id}`,
        kind: "CUSTOMER_TICKET_CONFIRMATION",
        businessId: params.businessId,
        ticketId: ticket.id,
        recipientEmail: verifiedEmail,
        recipientCustomerId: customer.id,
        templateId: "customer-ticket-confirmation",
        templateVersion: "v1",
        templateData: { businessName, reference: ticket.reference },
      });
    }

    // 14. Audit.
    await tx.auditLog.create({
      data: {
        businessId: params.businessId,
        actorCustomerId: customer.id,
        action: "CUSTOMER_EMAIL_VERIFIED",
        targetType: "CUSTOMER",
        targetId: customer.id,
        metadata: {
          customerId: customer.id,
          verificationTokenId: consumedTokenId,
          replacementTickets: tickets.length,
        },
      },
    });

    return "VERIFIED" as const;
  });
}

// ---------------------------------------------------------------------------
// Verification token issuance (called by public submission, unverified path)
// ---------------------------------------------------------------------------

export interface IssueVerificationTokenParams {
  tx: Prisma.TransactionClient;
  customerId: string;
  businessId: string;
  targetEmail: string;
  businessName: string;
  businessSlug: string;
  secretKeyring: EmailSecretKeyring;
}

/**
 * Creates a fresh CustomerEmailVerificationToken + its
 * CUSTOMER_EMAIL_VERIFICATION delivery + encrypted secret inside the
 * caller's transaction (contract §3.1 unverified branch, §9 namespace).
 * The raw token exists only inside the secret blob — never in
 * templateData, logs, or the response.
 */
export async function issueEmailVerificationTx(
  params: IssueVerificationTokenParams
): Promise<void> {
  const rawToken = generateToken();
  const vt = await params.tx.customerEmailVerificationToken.create({
    data: {
      customerId: params.customerId,
      businessId: params.businessId,
      targetEmail: params.targetEmail,
      tokenHash: hashToken(rawToken),
      expiresAt: new Date(Date.now() + customerEmailVerificationTtlMs),
    },
  });
  const delivery = await insertEmailDeliveryTx(params.tx, {
    idempotencyKey: `email:verification:${params.customerId}:${vt.id}`,
    kind: "CUSTOMER_EMAIL_VERIFICATION",
    businessId: params.businessId,
    ticketId: null,
    recipientEmail: params.targetEmail,
    recipientCustomerId: params.customerId,
    templateId: "customer-email-verification",
    templateVersion: "v1",
    templateData: {
      businessName: params.businessName,
      businessSlug: params.businessSlug,
    },
  });
  if (!delivery.inserted) {
    // Fresh tokenId ⇒ conflict is impossible absent corruption.
    throw new Error("verification delivery idempotency conflict");
  }
  await insertEmailDeliverySecretTx(
    params.tx,
    delivery.deliveryId,
    encryptEmailSecret(rawToken, params.secretKeyring)
  );
}
