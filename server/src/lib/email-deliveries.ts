/**
 * Phase 7A S3c — transaction-safe EmailDelivery writer (contract §9, B3).
 *
 * `EmailDelivery.idempotencyKey @unique` is enforced via
 * INSERT ... ON CONFLICT ("idempotencyKey") DO NOTHING RETURNING id —
 * a plain Prisma create would raise P2002 and abort the whole
 * transaction. Inserted-vs-existing is distinguished by RETURNING.
 *
 * On conflict (ambiguous-commit retry or non-verify writer), callers
 * MUST validate the existing row holistically before skipping
 * credential creation — validateExistingDeliveryTx implements the B3
 * checks: identity fields, intact secret, decryptable ciphertext, and
 * hashToken(decrypted) === the matching access token's tokenHash.
 *
 * Raw bearer/verification tokens are NEVER written to templateData —
 * they travel exclusively inside EmailDeliverySecret (AES-256-GCM,
 * S3a). The S3b worker decrypts in Op2 and injects into the renderer.
 */

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { EmailKind } from "@prisma/client";
import {
  decryptEmailSecret,
  EmailSecretCryptoError,
  type EmailSecretKeyring,
} from "./email-secret-crypto";
import { hashToken } from "./tokens";

export type Tx = Prisma.TransactionClient;

/** Deterministic integrity failure — aborts the transaction safely. */
export class EmailDeliveryIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmailDeliveryIntegrityError";
  }
}

export interface NewEmailDelivery {
  /** Frozen namespace keys — see contract §9. */
  idempotencyKey: string;
  kind: EmailKind;
  businessId: string | null;
  ticketId?: string | null;
  recipientEmail: string;
  recipientUserId?: string | null;
  recipientCustomerId?: string | null;
  notificationId?: string | null;
  templateId: string;
  templateVersion: string;
  templateData?: Prisma.InputJsonValue | null;
  orderingKey?: string | null;
}

export interface InsertedDelivery {
  /** true ⇒ this tx created the row; false ⇒ idempotency conflict. */
  inserted: boolean;
  deliveryId: string;
}

/**
 * INSERT ... ON CONFLICT ("idempotencyKey") DO NOTHING RETURNING id.
 * On conflict, resolves the existing row's id for validation.
 */
export async function insertEmailDeliveryTx(
  tx: Tx,
  d: NewEmailDelivery
): Promise<InsertedDelivery> {
  const inserted = await tx.$queryRaw<{ id: string }[]>(
    Prisma.sql`
      INSERT INTO "EmailDelivery"
        ("id","idempotencyKey","kind","status","provider","businessId",
         "ticketId","recipientEmail","recipientUserId","recipientCustomerId",
         "notificationId","templateId","templateVersion","templateData",
         "orderingKey","attempts","maxAttempts","nextAttemptAt",
         "fencingToken","legalHold","createdAt","updatedAt")
      VALUES
        (${randomUUID()},${d.idempotencyKey},${d.kind}::"EmailKind",
         'QUEUED'::"EmailDeliveryStatus",'resend',${d.businessId},
         ${d.ticketId ?? null},${d.recipientEmail},
         ${d.recipientUserId ?? null},${d.recipientCustomerId ?? null},
         ${d.notificationId ?? null},${d.templateId},${d.templateVersion},
         ${d.templateData === undefined || d.templateData === null
           ? null
           : JSON.stringify(d.templateData)}::jsonb,
         ${d.orderingKey ?? null},0,5,now(),0,false,now(),now())
      ON CONFLICT ("idempotencyKey") DO NOTHING
      RETURNING "id"`
  );
  if (inserted[0]) {
    return { inserted: true, deliveryId: inserted[0].id };
  }
  const existing = await tx.emailDelivery.findUnique({
    where: { idempotencyKey: d.idempotencyKey },
    select: { id: true },
  });
  if (!existing) {
    // Conflict reported but row unreadable — treat as corruption.
    throw new EmailDeliveryIntegrityError(
      "idempotency conflict without readable row"
    );
  }
  return { inserted: false, deliveryId: existing.id };
}

/** Insert the encrypted secret for a delivery (deliveryId @unique). */
export async function insertEmailDeliverySecretTx(
  tx: Tx,
  deliveryId: string,
  enc: { ciphertext: string; nonce: string; keyVersion: string }
): Promise<void> {
  await tx.emailDeliverySecret.create({
    data: { deliveryId, ...enc },
  });
}

// ---------------------------------------------------------------------------
// B3 conflict validation — access-link deliveries
// ---------------------------------------------------------------------------

export interface AccessLinkDeliveryExpectation {
  ticketId: string;
  customerId: string;
  businessId: string;
  recipientEmail: string;
  /** Required source on the matching CustomerAccessToken. */
  tokenSource:
    | "EMAIL_VERIFICATION_REPLACEMENT"
    | "PORTAL_SUBMISSION"
    | "STAFF_CREATE"
    | "STAFF_ISSUED"
    | "STAFF_REISSUED";
}

interface LoadedDelivery {
  id: string;
  kind: string;
  ticketId: string | null;
  businessId: string | null;
  recipientCustomerId: string | null;
  recipientEmail: string;
}

/**
 * Validates an EXISTING access-link delivery end-to-end (contract §9/B3):
 * identity fields, exactly one intact secret, successful decrypt, and
 * hashToken(plaintext) === tokenHash of a consistent access token.
 * Throws EmailDeliveryIntegrityError on ANY mismatch — the caller must
 * let it abort the transaction. Returns the validated token id.
 */
export async function validateExistingAccessLinkDeliveryTx(
  tx: Tx,
  deliveryId: string,
  expected: AccessLinkDeliveryExpectation,
  secretKeyring: EmailSecretKeyring
): Promise<{ accessTokenId: string }> {
  const fail = (why: string): never => {
    throw new EmailDeliveryIntegrityError(
      `access-link delivery ${deliveryId} invalid: ${why}`
    );
  };

  const delivery = (await tx.$queryRaw<LoadedDelivery[]>(
    Prisma.sql`SELECT "id","kind","ticketId","businessId",
        "recipientCustomerId","recipientEmail"
      FROM "EmailDelivery" WHERE "id"=${deliveryId}`
  ))[0];
  if (!delivery) fail("row missing");
  if (delivery.kind !== "CUSTOMER_ACCESS_LINK") fail("kind mismatch");
  if (delivery.ticketId !== expected.ticketId) fail("ticketId mismatch");
  if (delivery.businessId !== expected.businessId) fail("businessId mismatch");
  if (delivery.recipientCustomerId !== expected.customerId)
    fail("recipientCustomerId mismatch");
  if (delivery.recipientEmail !== expected.recipientEmail)
    fail("recipientEmail mismatch");

  const secrets = await tx.emailDeliverySecret.findMany({
    where: { deliveryId },
    select: { ciphertext: true, nonce: true, keyVersion: true },
  });
  if (secrets.length !== 1) fail(`secret count ${secrets.length}`);

  let rawToken: string;
  try {
    rawToken = decryptEmailSecret(secrets[0]!, secretKeyring);
  } catch (err) {
    if (err instanceof EmailSecretCryptoError) {
      fail(`secret undecryptable: ${err.code}`);
    }
    throw err;
  }

  const tokenHash = hashToken(rawToken);
  const tokens = await tx.customerAccessToken.findMany({
    where: { tokenHash },
    select: {
      id: true,
      ticketId: true,
      customerId: true,
      businessId: true,
      source: true,
    },
  });
  // tokenHash is @unique ⇒ at most one; zero or inconsistent ⇒ corrupt.
  if (tokens.length !== 1) fail(`token count ${tokens.length}`);
  const tok = tokens[0]!;
  if (tok.ticketId !== expected.ticketId) fail("token ticketId mismatch");
  if (tok.customerId !== expected.customerId)
    fail("token customerId mismatch");
  if (tok.businessId !== expected.businessId)
    fail("token businessId mismatch");
  if (tok.source !== expected.tokenSource) fail("token source mismatch");

  return { accessTokenId: tok.id };
}
