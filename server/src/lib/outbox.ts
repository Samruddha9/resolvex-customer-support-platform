import { Prisma } from "@prisma/client";
import type { OutboxEventType, TicketStatus } from "@prisma/client";

/**
 * Stage 7A S2a — transactional notification-outbox writer.
 *
 * Every notification-generating business event is appended inside the SAME
 * Prisma transaction as its originating mutation (Owner Decision 7A-39), so
 * the business change and its outbox row commit or roll back together.
 *
 * Per-ticket ordering (7A-56) is provided by TicketOutboxSequence: a single
 * INSERT ... ON CONFLICT upsert executed on the caller's transaction client.
 * This is the same row-lock pattern as nextTicketReference
 * (lib/ticket-references.ts): the conflicting row is locked until the
 * transaction ends, so concurrent writers on one ticket serialize, the
 * returned seq order matches commit order, and a rollback reverts the
 * increment — leaving no permanent sequence gap.
 *
 * Payloads are typed and minimal: identifiers and transition facts only.
 * They never contain access URLs, bearer/session tokens, message bodies,
 * note content, or unnecessary personal data. Recipient resolution is
 * deferred to the S2b worker, which revalidates current membership state.
 */

export interface TicketCreatedOutboxPayload {
  /** Staff actor user id; null for public (customer) submissions. */
  actorUserId: string | null;
  customerId: string;
  /** Membership id of the initial assignee, if any. */
  assigneeMembershipId: string | null;
}

export interface CustomerMessageCreatedOutboxPayload {
  customerId: string;
  messageId: string;
}

/** Phase 7A S3d — staff public reply; drives CUSTOMER_STAFF_REPLY email
 *  only (no staff notification fan-out). */
export interface StaffMessageCreatedOutboxPayload {
  actorUserId: string;
  messageId: string;
}

export interface TicketAssignmentChangedOutboxPayload {
  actorUserId: string;
  /** Membership id before the change; null when previously unassigned. */
  fromAssigneeMembershipId: string | null;
  /** Membership id after the change; null on unassignment. */
  toAssigneeMembershipId: string | null;
}

export interface TicketStatusChangedOutboxPayload {
  actorUserId: string;
  from: TicketStatus;
  to: TicketStatus;
}

export interface OutboxEventPayloads {
  TICKET_CREATED: TicketCreatedOutboxPayload;
  CUSTOMER_MESSAGE_CREATED: CustomerMessageCreatedOutboxPayload;
  STAFF_MESSAGE_CREATED: StaffMessageCreatedOutboxPayload;
  TICKET_ASSIGNMENT_CHANGED: TicketAssignmentChangedOutboxPayload;
  TICKET_STATUS_CHANGED: TicketStatusChangedOutboxPayload;
}

/**
 * Atomically allocates the next per-ticket outbox sequence inside the
 * caller's transaction. Must be called with the transaction client — never
 * the root Prisma client — so allocation rolls back with the parent unit of
 * work. Returns the allocated seq (first event on a ticket is 1).
 */
export async function nextTicketOutboxSeq(
  tx: Prisma.TransactionClient,
  ticketId: string
): Promise<number> {
  const rows = await tx.$queryRaw<{ lastSeq: number }[]>(Prisma.sql`
    INSERT INTO "TicketOutboxSequence" ("ticketId", "lastSeq")
    VALUES (${ticketId}, 1)
    ON CONFLICT ("ticketId")
    DO UPDATE SET "lastSeq" = "TicketOutboxSequence"."lastSeq" + 1
    RETURNING "lastSeq"
  `);

  const lastSeq = rows[0]?.lastSeq;
  if (typeof lastSeq !== "number") {
    throw new Error("Failed to allocate a ticket outbox sequence value.");
  }
  return lastSeq;
}

/**
 * Allocates the next per-ticket sequence and inserts the
 * NotificationOutboxEvent in the same transaction. Returns the durable
 * event id and seq. Never opens an independent transaction.
 */
export async function appendTicketOutboxEvent<T extends OutboxEventType>(
  tx: Prisma.TransactionClient,
  event: {
    businessId: string;
    ticketId: string;
    type: T;
    payload: OutboxEventPayloads[T];
  }
): Promise<{ id: string; seq: number }> {
  const seq = await nextTicketOutboxSeq(tx, event.ticketId);
  return tx.notificationOutboxEvent.create({
    data: {
      businessId: event.businessId,
      ticketId: event.ticketId,
      type: event.type,
      seq,
      payload: event.payload as unknown as Prisma.InputJsonValue,
    },
    select: { id: true, seq: true },
  });
}
