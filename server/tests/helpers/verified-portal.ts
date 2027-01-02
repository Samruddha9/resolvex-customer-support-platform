import type { Express } from "express";
import request from "supertest";
import { prisma } from "../../src/lib/prisma";
import { decryptEmailSecret } from "../../src/lib/email-secret-crypto";
import { resolveEmailSecretKeyringFromEnv } from "../../src/integrations/email/runtime";
import { normalizeEmailAddress } from "../../src/lib/email-recipient-hash";

/**
 * Phase 7A S3c test helpers — the public access URL is gone (D-C2), so
 * tests recover bearer tokens the same way the mail pipeline does:
 * decrypt the EmailDeliverySecret row. The verify → access-link →
 * exchange chain mirrors the real customer journey end-to-end.
 */

const ALLOWED_ORIGIN = "http://localhost:5173";
const EXCHANGE_PATH = "/api/v1/portal/session/exchange";

function keyring() {
  const k = resolveEmailSecretKeyringFromEnv();
  if (!k) throw new Error("EMAIL_SECRET_KEYS not configured for tests");
  return k;
}

/** Decrypts the single EmailDeliverySecret for a delivery → raw token. */
export async function rawTokenForDelivery(deliveryId: string): Promise<string> {
  const secret = await prisma.emailDeliverySecret.findUniqueOrThrow({
    where: { deliveryId },
  });
  return decryptEmailSecret(secret, keyring());
}

export async function deliveryByKind(args: {
  kind: string;
  ticketId?: string;
  customerId?: string;
  businessId?: string;
}) {
  return prisma.emailDelivery.findFirstOrThrow({
    where: {
      kind: args.kind as never,
      ...(args.ticketId ? { ticketId: args.ticketId } : {}),
      ...(args.customerId ? { recipientCustomerId: args.customerId } : {}),
      ...(args.businessId ? { businessId: args.businessId } : {}),
    },
    orderBy: { createdAt: "desc" },
  });
}

/**
 * Marks a customer verified for their CURRENT email — fixture shortcut
 * for tests that exercise staff-issued links or session guards rather
 * than the verification flow itself.
 */
export async function markCustomerVerified(customerId: string): Promise<void> {
  const customer = await prisma.customer.findUniqueOrThrow({
    where: { id: customerId },
    select: { email: true },
  });
  if (!customer.email) throw new Error("cannot verify a null-email customer");
  await prisma.customer.update({
    where: { id: customerId },
    data: {
      emailVerifiedEmail: normalizeEmailAddress(customer.email),
      emailVerifiedAt: new Date(),
    },
  });
}

/**
 * Full S3c customer journey: public submission (unverified) → decrypt the
 * verification delivery secret → POST verify-email → decrypt the
 * replacement access-link secret → POST exchange. Returns every response
 * so callers can assert on whichever stage they need.
 */
export async function submitVerifyAndExchange(
  app: Express,
  args: {
    slug: string;
    payload: Record<string, unknown>;
    idempotencyKey: string;
    ip?: string;
  }
): Promise<{
  submit: request.Response;
  verify: request.Response;
  exchange: request.Response;
  ticketId: string;
  customerId: string;
  businessId: string;
}> {
  const submit = await request(app)
    .post(`/api/v1/public/businesses/${args.slug}/tickets`)
    .set("Origin", ALLOWED_ORIGIN)
    .set("X-Forwarded-For", args.ip ?? `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`)
    .set("Idempotency-Key", args.idempotencyKey)
    .send(args.payload);
  if (submit.status !== 201) {
    throw new Error(`submission failed: ${submit.status} ${JSON.stringify(submit.body)}`);
  }

  const business = await prisma.business.findUniqueOrThrow({
    where: { slug: args.slug },
    select: { id: true },
  });
  const ticket = await prisma.ticket.findFirstOrThrow({
    where: { businessId: business.id, reference: submit.body.ticket.reference },
  });
  const customerId = ticket.customerId as string;

  const verificationDelivery = await deliveryByKind({
    kind: "CUSTOMER_EMAIL_VERIFICATION",
    customerId,
    businessId: business.id,
  });
  const verifyToken = await rawTokenForDelivery(verificationDelivery.id);
  const verify = await request(app)
    .post(`/api/v1/public/businesses/${args.slug}/verify-email`)
    .set("Origin", ALLOWED_ORIGIN)
    .set("X-Forwarded-For", args.ip ?? `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`)
    .send({ token: verifyToken });
  if (verify.status !== 200) {
    throw new Error(`verify failed: ${verify.status} ${JSON.stringify(verify.body)}`);
  }

  const linkDelivery = await deliveryByKind({
    kind: "CUSTOMER_ACCESS_LINK",
    ticketId: ticket.id,
    businessId: business.id,
  });
  const accessToken = await rawTokenForDelivery(linkDelivery.id);
  const exchange = await request(app)
    .post(EXCHANGE_PATH)
    .set("Origin", ALLOWED_ORIGIN)
    .set("X-Forwarded-For", args.ip ?? `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`)
    .send({ token: accessToken });

  return {
    submit,
    verify,
    exchange,
    ticketId: ticket.id,
    customerId,
    businessId: business.id,
  };
}
