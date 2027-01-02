/**
 * Phase 7A S3f — operator-invoked email delivery anonymization
 * (contract Rev 3.2 §16.2/§16.3; D-S3f-1, D-S3f-4; audit constraints A/C).
 *
 * Scope (frozen):
 * - Internal function ONLY — no public endpoint, no tenant-facing UI,
 *   no automatic customer/user deletion integration.
 * - Terminal deliveries only: QUEUED/SENDING are rejected NOT_ELIGIBLE.
 * - legalHold does NOT block anonymization (hold scopes to time-purge).
 * - One atomic transaction: recipientEmail→`anonymized:<deliveryId>`
 *   sentinel, templateData→NULL, EmailDeliverySecret row deleted,
 *   recipientUserId/recipientCustomerId/notificationId→NULL,
 *   anonymizedAt=now().
 * - Safely repeatable: an already-anonymized delivery returns
 *   ALREADY_ANONYMIZED without changes.
 * - The structured audit event is emitted ONLY after commit and carries
 *   safe identifiers (deliveryId, businessId) and the outcome — never
 *   recipient addresses, template data, secrets, or erased PII.
 */

import { prisma } from "./prisma";

export type AnonymizeOutcome =
  | "ANONYMIZED"
  | "ALREADY_ANONYMIZED"
  | "NOT_FOUND"
  | "NOT_ELIGIBLE";

export interface AnonymizeEmailDeliveryResult {
  outcome: AnonymizeOutcome;
  deliveryId: string;
  businessId: string | null;
}

type Db = typeof prisma;

interface LockedDelivery {
  id: string;
  businessId: string | null;
  status: string;
  anonymizedAt: Date | null;
}

/**
 * Anonymize one EmailDelivery's recipient-identifying fields.
 * Exported for operator use (S3f has no endpoint/UI/CLI surface).
 */
export async function anonymizeEmailDelivery(
  deliveryId: string,
  db: Db = prisma
): Promise<AnonymizeEmailDeliveryResult> {
  const result = await db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<LockedDelivery[]>`
      SELECT "id","businessId","status","anonymizedAt"
      FROM "EmailDelivery"
      WHERE "id"=${deliveryId}
      FOR UPDATE`;
    const delivery = rows[0];
    if (!delivery) {
      return { outcome: "NOT_FOUND" as const, deliveryId, businessId: null };
    }
    if (delivery.anonymizedAt !== null) {
      return {
        outcome: "ALREADY_ANONYMIZED" as const,
        deliveryId,
        businessId: delivery.businessId,
      };
    }
    if (delivery.status === "QUEUED" || delivery.status === "SENDING") {
      return {
        outcome: "NOT_ELIGIBLE" as const,
        deliveryId,
        businessId: delivery.businessId,
      };
    }

    // D-S3f-4 sentinel: deterministic, non-email, never hashed into
    // suppression (§16.7 guard makes it unreachable regardless).
    await tx.$executeRaw`
      UPDATE "EmailDelivery"
      SET "recipientEmail" = 'anonymized:' || "id",
          "templateData" = NULL,
          "recipientUserId" = NULL,
          "recipientCustomerId" = NULL,
          "notificationId" = NULL,
          "anonymizedAt" = now()
      WHERE "id" = ${deliveryId}
        AND "anonymizedAt" IS NULL`;
    await tx.$executeRaw`
      DELETE FROM "EmailDeliverySecret" WHERE "deliveryId" = ${deliveryId}`;

    return {
      outcome: "ANONYMIZED" as const,
      deliveryId,
      businessId: delivery.businessId,
    };
  });

  // Post-commit, PII-free operational audit event (constraint C):
  // safe identifiers + outcome only — no recipient data, no secrets.
  if (result.outcome === "ANONYMIZED") {
    console.error(
      JSON.stringify({
        event: "email_delivery_anonymized",
        deliveryId: result.deliveryId,
        businessId: result.businessId,
        ts: new Date().toISOString(),
      })
    );
  }
  return result;
}
