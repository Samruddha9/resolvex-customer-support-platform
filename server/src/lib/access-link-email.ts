/**
 * Phase 7A S3d — §3.4 staff-issued access-link email wiring.
 *
 * Creates a CUSTOMER_ACCESS_LINK EmailDelivery + encrypted
 * EmailDeliverySecret for staff-issued credentials (STAFF_CREATE,
 * STAFF_ISSUED, STAFF_REISSUED) — ONLY when the customer is verified
 * (same predicate as the §5 send-gate). Unverified customers get no
 * delivery: the staff channel remains legitimate (§3.4) and the
 * verify-time replacement flow (D-E1) covers their tickets.
 *
 * Runs inside the caller's business transaction. Idempotency key
 * reuses the frozen `email:access-link:{tokenId}` namespace; on
 * conflict the existing delivery is validated via the B3 protocol
 * (extended to staff sources) and no credential is recreated.
 */

import type { EmailSecretKeyring } from "./email-secret-crypto";
import { encryptEmailSecret } from "./email-secret-crypto";
import { normalizeEmailAddress } from "./email-recipient-hash";
import {
  insertEmailDeliverySecretTx,
  insertEmailDeliveryTx,
  validateExistingAccessLinkDeliveryTx,
  type Tx,
} from "./email-deliveries";

export interface StaffAccessLinkEmailArgs {
  accessTokenId: string;
  rawToken: string;
  ticketId: string;
  customerId: string;
  businessId: string;
  customerEmail: string | null;
  customerEmailVerifiedEmail: string | null;
  customerEmailVerifiedAt: Date | null;
  businessName: string;
  reference: string;
  secretKeyring: EmailSecretKeyring;
  tokenSource:
    | "STAFF_CREATE"
    | "STAFF_ISSUED"
    | "STAFF_REISSUED";
}

/**
 * Queues the access-link email for a staff-issued token when the
 * customer is verified. No-op for unverified/null-email customers.
 */
export async function queueStaffAccessLinkEmailTx(
  tx: Tx,
  args: StaffAccessLinkEmailArgs
): Promise<void> {
  if (!args.customerEmail || !args.customerEmailVerifiedAt) return;
  // Same predicate as the §5 recipientVerified gate: verified marker
  // present and matching the customer's current normalized email.
  const verified = normalizeEmailAddress(args.customerEmailVerifiedEmail ?? "");
  if (verified !== normalizeEmailAddress(args.customerEmail)) return;

  const delivery = await insertEmailDeliveryTx(tx, {
    idempotencyKey: `email:access-link:${args.accessTokenId}`,
    kind: "CUSTOMER_ACCESS_LINK",
    businessId: args.businessId,
    ticketId: args.ticketId,
    recipientEmail: args.customerEmail,
    recipientCustomerId: args.customerId,
    templateId: "customer-access-link",
    templateVersion: "v1",
    templateData: {
      businessName: args.businessName,
      reference: args.reference,
    },
    orderingKey: `ticket:${args.ticketId}`,
  });

  if (!delivery.inserted) {
    // B3: validate the existing row holistically; never recreate a
    // credential for a conflicting delivery.
    await validateExistingAccessLinkDeliveryTx(
      tx,
      delivery.deliveryId,
      {
        ticketId: args.ticketId,
        customerId: args.customerId,
        businessId: args.businessId,
        recipientEmail: args.customerEmail,
        tokenSource: args.tokenSource,
      },
      args.secretKeyring
    );
    return;
  }

  await insertEmailDeliverySecretTx(
    tx,
    delivery.deliveryId,
    encryptEmailSecret(args.rawToken, args.secretKeyring)
  );
}
