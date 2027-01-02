/**
 * Phase 7A S3d — activity EmailDelivery fan-out (contract Rev 2.7 §14).
 *
 * Called ONLY from processOutboxClaimTx, inside the same transaction as
 * notification fan-out and fenced finalize (owner D1). Deliveries are
 * QUEUED rows — the S3b email worker performs all send-time gates
 * (business lifecycle, recipient verification, suppression, ordering).
 *
 * Recipient rules (frozen):
 * - Staff kinds reuse the notification recipient set exactly (D6):
 *   ACTIVE OWNERs + current assignee, actor excluded — passed in by the
 *   caller; this module never re-resolves membership.
 * - Customer kinds resolve the ticket's customer within the event's
 *   business. recipientCustomerId is always set so the §5
 *   recipientVerified gate applies; customers with email=NULL produce
 *   no delivery row (recipientEmail is non-nullable).
 * - STAFF_MESSAGE_CREATED produces no staff notifications and exactly
 *   one CUSTOMER_STAFF_REPLY delivery.
 *
 * Idempotency: `email:{kind}:{outboxEventId}:{recipientId}` — stable,
 * event-scoped, collision-safe. ON CONFLICT ⇒ skip (the whole tx is
 * atomic, so a conflict means a prior committed processing already
 * wrote the row; never create a second logical delivery).
 *
 * templateData is allowlisted: businessName, businessSlug, reference,
 * ticketId, and status transition facts. Never message bodies, note
 * content, tokens, or secrets.
 */

import type { Prisma } from "@prisma/client";
import type { EmailKind, OutboxEventType } from "@prisma/client";
import { insertEmailDeliveryTx, type Tx } from "./email-deliveries";

// ---------------------------------------------------------------------------
// Kind mapping (contract §14.4 — frozen)
// ---------------------------------------------------------------------------

const STAFF_KIND: Partial<Record<OutboxEventType, EmailKind>> = {
  TICKET_CREATED: "STAFF_TICKET_CREATED",
  CUSTOMER_MESSAGE_CREATED: "STAFF_CUSTOMER_REPLY",
  TICKET_ASSIGNMENT_CHANGED: "STAFF_ASSIGNMENT",
  TICKET_STATUS_CHANGED: "STAFF_STATUS_CHANGE",
};

const CUSTOMER_KINDS: Partial<Record<OutboxEventType, EmailKind[]>> = {
  STAFF_MESSAGE_CREATED: ["CUSTOMER_STAFF_REPLY"],
  // TICKET_STATUS_CHANGED is resolved per-transition in
  // customerKindsForStatusChange — RESOLVED→REOPENED is state-dependent.
};

function statusCustomerKinds(from: string, to: string): EmailKind[] {
  if (to === "RESOLVED") return ["CUSTOMER_TICKET_RESOLVED"];
  if (from === "RESOLVED") return ["CUSTOMER_TICKET_REOPENED"];
  return [];
}

// ---------------------------------------------------------------------------
// Template registry (kind → templateId/templateVersion, D5)
// ---------------------------------------------------------------------------

const TEMPLATE: Record<EmailKind, { id: string; version: string }> = {
  PASSWORD_RESET: { id: "password-reset", version: "v1" },
  TEAM_INVITATION: { id: "team-invitation", version: "v1" },
  STAFF_EMAIL_VERIFICATION: { id: "staff-email-verification", version: "v1" },
  CUSTOMER_EMAIL_VERIFICATION: {
    id: "customer-email-verification",
    version: "v1",
  },
  CUSTOMER_ACCESS_LINK: { id: "customer-access-link", version: "v1" },
  CUSTOMER_TICKET_CONFIRMATION: {
    id: "customer-ticket-confirmation",
    version: "v1",
  },
  CUSTOMER_STAFF_REPLY: { id: "customer-staff-reply", version: "v1" },
  CUSTOMER_TICKET_RESOLVED: {
    id: "customer-ticket-resolved",
    version: "v1",
  },
  CUSTOMER_TICKET_REOPENED: {
    id: "customer-ticket-reopened",
    version: "v1",
  },
  STAFF_TICKET_CREATED: { id: "staff-ticket-created", version: "v1" },
  STAFF_CUSTOMER_REPLY: { id: "staff-customer-reply", version: "v1" },
  STAFF_ASSIGNMENT: { id: "staff-assignment", version: "v1" },
  STAFF_STATUS_CHANGE: { id: "staff-status-change", version: "v1" },
};

// ---------------------------------------------------------------------------
// Writer
// ---------------------------------------------------------------------------

export interface ActivityEmailContext {
  eventId: string;
  type: OutboxEventType;
  businessId: string;
  ticketId: string;
  /** Status transition facts for TICKET_STATUS_CHANGED payloads. */
  statusFrom?: string;
  statusTo?: string;
  /** Resolved staff recipients (notification set, actor already excluded). */
  staffUserIds: string[];
  /** userId → Notification.id for this event (notificationId linkage). */
  notificationIdByUserId: Map<string, string>;
}

/**
 * Creates all EmailDelivery rows owed by one processed outbox event.
 * MUST be called inside processOutboxClaimTx before fenced finalize.
 * Never throws on idempotency conflict — conflicts are skipped.
 */
export async function createActivityEmailDeliveriesTx(
  tx: Tx,
  ctx: ActivityEmailContext
): Promise<{ created: number; skipped: number }> {
  const staffKind = STAFF_KIND[ctx.type];
  let customerKinds = CUSTOMER_KINDS[ctx.type] ?? [];
  if (ctx.type === "TICKET_STATUS_CHANGED") {
    customerKinds = statusCustomerKinds(ctx.statusFrom ?? "", ctx.statusTo ?? "");
  }
  if (!staffKind && customerKinds.length === 0) {
    return { created: 0, skipped: 0 };
  }

  const [ticket, business] = await Promise.all([
    tx.ticket.findUnique({
      where: { id: ctx.ticketId },
      select: { id: true, reference: true, customerId: true, businessId: true },
    }),
    tx.business.findUnique({
      where: { id: ctx.businessId },
      select: { name: true, slug: true },
    }),
  ]);
  if (!ticket || ticket.businessId !== ctx.businessId || !business) {
    // Event references a missing/foreign ticket or business — nothing
    // deliverable; the notification fan-out already ran (or was empty).
    return { created: 0, skipped: 0 };
  }

  const baseData: Prisma.InputJsonObject = {
    businessName: business.name,
    businessSlug: business.slug,
    reference: ticket.reference,
    ticketId: ticket.id,
    ...(ctx.statusFrom !== undefined || ctx.statusTo !== undefined
      ? {
          fromStatus: ctx.statusFrom ?? null,
          toStatus: ctx.statusTo ?? null,
        }
      : {}),
  };
  const orderingKey = `ticket:${ticket.id}`;

  let created = 0;
  let skipped = 0;
  const put = async (d: Parameters<typeof insertEmailDeliveryTx>[1]) => {
    const r = await insertEmailDeliveryTx(tx, d);
    if (r.inserted) created += 1;
    else skipped += 1;
  };

  // --- Staff-facing kinds: one delivery per resolved staff recipient ---
  if (staffKind && ctx.staffUserIds.length > 0) {
    const users = await tx.user.findMany({
      where: { id: { in: ctx.staffUserIds } },
      select: { id: true, email: true },
    });
    const tpl = TEMPLATE[staffKind];
    for (const u of users) {
      await put({
        idempotencyKey: `email:${staffKind}:${ctx.eventId}:${u.id}`,
        kind: staffKind,
        businessId: ctx.businessId,
        ticketId: ticket.id,
        recipientEmail: u.email,
        recipientUserId: u.id,
        notificationId: ctx.notificationIdByUserId.get(u.id) ?? null,
        templateId: tpl.id,
        templateVersion: tpl.version,
        templateData: baseData,
        orderingKey,
      });
    }
  }

  // --- Customer-facing kinds: one delivery to the ticket's customer ---
  if (customerKinds.length > 0) {
    const customer = await tx.customer.findUnique({
      where: { id: ticket.customerId },
      select: { id: true, email: true, businessId: true },
    });
    if (customer && customer.businessId === ctx.businessId && customer.email) {
      for (const kind of customerKinds) {
        const tpl = TEMPLATE[kind];
        await put({
          idempotencyKey: `email:${kind}:${ctx.eventId}:${customer.id}`,
          kind,
          businessId: ctx.businessId,
          ticketId: ticket.id,
          recipientEmail: customer.email,
          recipientCustomerId: customer.id,
          templateId: tpl.id,
          templateVersion: tpl.version,
          templateData: baseData,
          orderingKey,
        });
      }
    }
  }

  return { created, skipped };
}
