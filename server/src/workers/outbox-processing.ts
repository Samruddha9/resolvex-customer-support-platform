/**
 * Phase 7A S2b-2 — outbox event processing: business-lifecycle gate,
 * recipient resolution, idempotent notification fan-out, retry and
 * terminal failure.
 *
 * Runs on top of the S2b-1 claim protocol. Independently testable — no
 * worker entrypoint, polling, email, or Socket.IO lives here (S2c+).
 *
 * Transaction shape (processOutboxClaimTx), all inside ONE transaction:
 *   1. SELECT ... FOR UPDATE on the Business row FIRST (consistent lock
 *      ordering vs the future deactivation transaction: business →
 *      outbox event).
 *   2. SELECT ... FOR UPDATE on the outbox event; revalidate
 *      status=PROCESSING + claimedBy + fencingToken. Failure throws
 *      OutboxClaimLostError → whole tx rolls back.
 *   3. Lifecycle gate: isActive=false OR lifecycleState<>'ACTIVE' →
 *      finalize SUPPRESSED (terminal, never deferred).
 *   4. Resolve recipients at processing time; createMany skipDuplicates
 *      on @@unique([eventId,userId]).
 *   5. Fenced finalize DONE. Any failure rolls back notifications too.
 *
 * TIMESTAMP RULE (mandatory, from the S2b-1 audit): every outbox
 * timestamp write uses SQL now() expressions — nextAttemptAt, processedAt
 * and leaseUntil are NEVER written via Prisma model Date values, and no
 * clock math is done on Prisma-read timestamps. Correctness assumes a
 * consistent database session TimeZone across connections.
 *
 * S2c contract notes: processOutboxClaim returns a result for every
 * expected outcome but MAY THROW on infrastructure failure (e.g. the
 * release update itself failing). A thrown error can leave the event
 * PROCESSING under the caller's claim — lease expiry + reclaim is the
 * designed recovery; the worker must catch per-event errors and
 * continue. Periodic sweepExhaustedOutboxEvents() bounds crash-loops.
 *
 * Business-lifecycle obligations (binding on the future deactivation
 * stage): deactivation must atomically suppress PENDING +
 * expired-PROCESSING outbox events and gate new mutations while
 * inactive; this gate suppresses already-queued events but cannot see
 * events created during an inactive window — that prevention is the
 * lifecycle stage's responsibility.
 */

import { Prisma } from "@prisma/client";
import type { NotificationType, OutboxEventType } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { createActivityEmailDeliveriesTx } from "../lib/activity-emails";
import {
  finalizeOutboxEvent,
  type Db,
  type OutboxClaim,
} from "./outbox-protocols";

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** Thrown inside the processing tx when claim identity no longer holds —
 *  forces rollback of any fan-out performed before detection. */
export class OutboxClaimLostError extends Error {
  constructor() {
    super("outbox claim lost");
    this.name = "OutboxClaimLostError";
  }
}

/** Malformed/unsupported event payload or type — deterministic, never
 *  retried; the event is marked FAILED immediately. */
export class DeterministicEventError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeterministicEventError";
  }
}

// ---------------------------------------------------------------------------
// Result type
// ---------------------------------------------------------------------------

export type OutboxProcessResult =
  | { outcome: "DONE"; notified: number }
  | { outcome: "SUPPRESSED" }
  | { outcome: "RETRY" }
  | { outcome: "FAILED"; cause: "EXHAUSTED" | "DETERMINISTIC" }
  | { outcome: "LOST_OWNERSHIP" }
  | { outcome: "BUSINESS_MISSING" };

// ---------------------------------------------------------------------------
// Payload parsing — deterministic validation
// ---------------------------------------------------------------------------

function reqString(v: unknown, field: string): string {
  if (typeof v !== "string" || v.length === 0) {
    throw new DeterministicEventError(`payload.${field} must be a non-empty string`);
  }
  return v;
}

function optString(v: unknown, field: string): string | null {
  // JSON payloads never contain undefined — absent key === contract
  // violation → deterministic failure. Explicit null is valid.
  if (v === undefined) {
    throw new DeterministicEventError(`payload.${field} is required`);
  }
  if (v === null) return null;
  if (typeof v !== "string") {
    throw new DeterministicEventError(`payload.${field} must be string or null`);
  }
  return v;
}

interface ParsedPayload {
  actorUserId: string | null;
  /** Membership ids to resolve as assignee recipients (processed
   *  differently per event type — see resolveRecipients). */
  assigneeMembershipIds: string[];
  /** TICKET_STATUS_CHANGED transition facts (S3d activity emails). */
  statusFrom?: string;
  statusTo?: string;
}

function parsePayload(
  type: string,
  payload: Prisma.JsonValue
): ParsedPayload {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new DeterministicEventError("payload must be an object");
  }
  const p = payload as Record<string, unknown>;
  switch (type) {
    case "TICKET_CREATED":
      return {
        actorUserId: optString(p.actorUserId, "actorUserId"),
        assigneeMembershipIds: optString(p.assigneeMembershipId, "assigneeMembershipId")
          ? [p.assigneeMembershipId as string]
          : [],
      };
    case "CUSTOMER_MESSAGE_CREATED":
      reqString(p.customerId, "customerId");
      reqString(p.messageId, "messageId");
      return { actorUserId: null, assigneeMembershipIds: [] };
    case "STAFF_MESSAGE_CREATED":
      // S3d: staff reply — no staff notification fan-out; drives the
      // customer-facing CUSTOMER_STAFF_REPLY email delivery only.
      return {
        actorUserId: reqString(p.actorUserId, "actorUserId"),
        assigneeMembershipIds: [],
      };
    case "TICKET_ASSIGNMENT_CHANGED":
      return {
        actorUserId: reqString(p.actorUserId, "actorUserId"),
        assigneeMembershipIds: [
          ...new Set(
            [p.fromAssigneeMembershipId, p.toAssigneeMembershipId]
              .map((v, i) => optString(v, i === 0 ? "fromAssigneeMembershipId" : "toAssigneeMembershipId"))
              .filter((v): v is string => v !== null)
          ),
        ],
      };
    case "TICKET_STATUS_CHANGED":
      reqString(p.actorUserId, "actorUserId");
      reqString(p.from, "from");
      reqString(p.to, "to");
      return {
        actorUserId: p.actorUserId as string,
        assigneeMembershipIds: [],
        statusFrom: p.from as string,
        statusTo: p.to as string,
      };
    default:
      throw new DeterministicEventError(`unknown outbox event type: ${type}`);
  }
}

// ---------------------------------------------------------------------------
// Recipient resolution (processing-time, business-scoped, ACTIVE-only)
// ---------------------------------------------------------------------------

const NOTIFICATION_TYPE: Record<string, NotificationType> = {
  TICKET_CREATED: "TICKET_CREATED",
  CUSTOMER_MESSAGE_CREATED: "CUSTOMER_REPLY",
  TICKET_ASSIGNMENT_CHANGED: "TICKET_ASSIGNED",
  TICKET_STATUS_CHANGED: "TICKET_STATUS_CHANGED",
};

/**
 * Resolves the deduplicated set of staff userIds to notify.
 * - All ACTIVE OWNER memberships of the business.
 * - Assignee(s): payload membership ids for TICKET_CREATED /
 *   TICKET_ASSIGNMENT_CHANGED; the ticket's CURRENT assigneeId for
 *   CUSTOMER_MESSAGE_CREATED / TICKET_STATUS_CHANGED (processing-time,
 *   per the approved matrix).
 * - Memberships must be ACTIVE, role AGENT for assignees, same business.
 * - actorUserId is excluded. Dedup is by userId.
 */
async function resolveRecipients(
  tx: Prisma.TransactionClient,
  args: {
    businessId: string;
    ticketId: string;
    type: string;
    parsed: ParsedPayload;
  }
): Promise<Set<string>> {
  const { businessId, ticketId, type, parsed } = args;
  const userIds = new Set<string>();

  const owners = await tx.membership.findMany({
    where: { businessId, role: "OWNER", status: "ACTIVE" },
    select: { userId: true },
  });
  for (const m of owners) userIds.add(m.userId);

  const membershipIds = new Set(parsed.assigneeMembershipIds);
  if (type === "CUSTOMER_MESSAGE_CREATED" || type === "TICKET_STATUS_CHANGED") {
    const ticket = await tx.ticket.findUnique({
      where: { id: ticketId },
      select: { assigneeId: true },
    });
    if (ticket?.assigneeId) membershipIds.add(ticket.assigneeId);
  }

  for (const membershipId of membershipIds) {
    const m = await tx.membership.findFirst({
      where: {
        id: membershipId,
        businessId,
        role: "AGENT",
        status: "ACTIVE",
      },
      select: { userId: true },
    });
    if (m) userIds.add(m.userId);
  }

  if (parsed.actorUserId) userIds.delete(parsed.actorUserId);
  return userIds;
}

// ---------------------------------------------------------------------------
// Core processing transaction
// ---------------------------------------------------------------------------

interface LockedEvent {
  id: string;
  status: string;
  claimedBy: string | null;
  fencingToken: bigint;
  type: string;
  payload: Prisma.JsonValue;
  ticketId: string;
  businessId: string;
  attempts: number;
  maxAttempts: number;
}

/**
 * Runs the full processing pipeline inside the caller's transaction.
 * Throws OutboxClaimLostError / DeterministicEventError; returns the
 * terminal outcome otherwise. Exported for tests that need to compose
 * the transaction (e.g. lock-ordering proofs).
 */
export async function processOutboxClaimTx(
  tx: Prisma.TransactionClient,
  claim: OutboxClaim
): Promise<OutboxProcessResult> {
  // 1. Business row lock FIRST — fixed lock order business → event,
  //    matching the future deactivation transaction.
  const rows = (q: Prisma.Sql) => tx.$queryRaw<Record<string, unknown>[]>(q);
  const biz = (
    await rows(
      Prisma.sql`SELECT "id","isActive","lifecycleState"
        FROM "Business" WHERE "id"=${claim.businessId} FOR UPDATE`
    )
  )[0] as
    | { isActive: boolean; lifecycleState: string }
    | undefined;
  if (!biz) return { outcome: "BUSINESS_MISSING" };

  // 2. Event row lock + claim revalidation.
  const ev = (
    await rows(
      Prisma.sql`SELECT "id","status","claimedBy","fencingToken","type",
          "payload","ticketId","businessId","attempts","maxAttempts"
        FROM "NotificationOutboxEvent" WHERE "id"=${claim.id}
        FOR UPDATE`
    )
  )[0] as unknown as LockedEvent | undefined;
  if (
    !ev ||
    ev.status !== "PROCESSING" ||
    ev.claimedBy !== claim.claimedBy ||
    ev.fencingToken !== claim.fencingToken
  ) {
    throw new OutboxClaimLostError();
  }

  // 3. Lifecycle gate — suppress, never defer.
  if (!biz.isActive || biz.lifecycleState !== "ACTIVE") {
    const ok = await finalizeOutboxEvent(tx, {
      eventId: ev.id,
      workerId: claim.claimedBy,
      fencingToken: claim.fencingToken,
      outcome: "SUPPRESSED",
    });
    if (!ok) throw new OutboxClaimLostError();
    return { outcome: "SUPPRESSED" };
  }

  // 4. Payload + recipients + idempotent fan-out + fenced finalize.
  const parsed = parsePayload(ev.type, ev.payload);
  const notificationType = NOTIFICATION_TYPE[ev.type];
  // STAFF_MESSAGE_CREATED is a known type with no staff notification
  // mapping — it exists solely to drive the customer email delivery.
  if (!notificationType && ev.type !== "STAFF_MESSAGE_CREATED") {
    throw new DeterministicEventError(`unmapped outbox event type: ${ev.type}`);
  }

  const userIds = notificationType
    ? await resolveRecipients(tx, {
        businessId: ev.businessId,
        ticketId: ev.ticketId,
        type: ev.type,
        parsed,
      })
    : new Set<string>();

  if (userIds.size > 0 && notificationType) {
    await tx.notification.createMany({
      data: [...userIds].map((userId) => ({
        businessId: ev.businessId,
        userId,
        ticketId: ev.ticketId,
        type: notificationType,
        eventId: ev.id,
      })),
      skipDuplicates: true,
    });
  }

  // Phase 7A S3d (D1): activity EmailDelivery rows in the SAME tx —
  // staff kinds reuse the resolved recipient set; customer kinds resolve
  // the ticket's customer. All rows are QUEUED; send-time gates run in
  // the S3b email worker. Idempotency keys are event-scoped.
  const notificationRows = userIds.size
    ? await tx.notification.findMany({
        where: { eventId: ev.id },
        select: { id: true, userId: true },
      })
    : [];
  await createActivityEmailDeliveriesTx(tx, {
    eventId: ev.id,
    type: ev.type as OutboxEventType,
    businessId: ev.businessId,
    ticketId: ev.ticketId,
    statusFrom: parsed.statusFrom,
    statusTo: parsed.statusTo,
    staffUserIds: [...userIds],
    notificationIdByUserId: new Map(
      notificationRows.map((n) => [n.userId, n.id])
    ),
  });

  const done = await finalizeOutboxEvent(tx, {
    eventId: ev.id,
    workerId: claim.claimedBy,
    fencingToken: claim.fencingToken,
    outcome: "DONE",
  });
  if (!done) throw new OutboxClaimLostError();
  return { outcome: "DONE", notified: userIds.size };
}

// ---------------------------------------------------------------------------
// Retry / exhaustion — SQL-time only
// ---------------------------------------------------------------------------

/**
 * Bounded exponential backoff with ±25% jitter:
 *   delay = min(30s * 2^(attempts-1), 900s) * jitter
 * attempts is the post-claim count (S2b-1 increments on every claim).
 * When attempts >= maxAttempts the event is marked FAILED instead.
 * All timestamp writes use SQL now(); delay seconds are computed in JS
 * (a duration, not a timestamp — no clock-domain mixing).
 */
export function outboxRetryDelaySeconds(attempts: number): number {
  const backoff = Math.min(30 * 2 ** Math.max(0, attempts - 1), 900);
  return backoff * (0.75 + Math.random() * 0.5);
}

/**
 * Releases a claim after a transient processing failure: reverts to
 * PENDING with a SQL-time nextAttemptAt, or marks FAILED when attempts
 * are exhausted. Fenced on claim identity — a lost claim updates
 * nothing and returns "LOST_OWNERSHIP".
 */
export async function releaseOutboxClaim(
  db: Db,
  claim: OutboxClaim
): Promise<"RETRY" | "FAILED" | "LOST_OWNERSHIP"> {
  const delaySec = outboxRetryDelaySeconds(claim.attempts);
  const row = (
    await db.$queryRaw<{ status: string }[]>(
      Prisma.sql`
        UPDATE "NotificationOutboxEvent"
        SET "status" = CASE
              WHEN "attempts" >= "maxAttempts" THEN 'FAILED'::"OutboxStatus"
              ELSE 'PENDING'::"OutboxStatus" END,
            "nextAttemptAt" = CASE
              WHEN "attempts" >= "maxAttempts" THEN NULL
              ELSE now() + make_interval(secs => ${delaySec}) END,
            "processedAt" = CASE
              WHEN "attempts" >= "maxAttempts" THEN now() ELSE "processedAt" END,
            "claimedBy" = CASE
              WHEN "attempts" >= "maxAttempts" THEN "claimedBy" ELSE NULL END,
            "leaseUntil" = CASE
              WHEN "attempts" >= "maxAttempts" THEN "leaseUntil" ELSE NULL END
        WHERE "id"=${claim.id}
          AND "status"='PROCESSING'
          AND "claimedBy"=${claim.claimedBy}
          AND "fencingToken"=${claim.fencingToken}
        RETURNING "status"`
    )
  )[0];
  if (!row) return "LOST_OWNERSHIP";
  return row.status === "FAILED" ? "FAILED" : "RETRY";
}

/** Fenced terminal FAILED for deterministic (non-retryable) events. */
async function markDeterministicFailed(
  db: Db,
  claim: OutboxClaim
): Promise<boolean> {
  return finalizeOutboxEvent(db, {
    eventId: claim.id,
    workerId: claim.claimedBy,
    fencingToken: claim.fencingToken,
    outcome: "FAILED",
  });
}

// ---------------------------------------------------------------------------
// Public entry — transaction + error mapping
// ---------------------------------------------------------------------------

/**
 * Processes one claimed outbox event end-to-end. Never throws for
 * expected outcomes; unexpected DB errors are converted into a fenced
 * retry/FAILED release.
 */
export async function processOutboxClaim(
  claim: OutboxClaim
): Promise<OutboxProcessResult> {
  try {
    return await prisma.$transaction((tx) => processOutboxClaimTx(tx, claim));
  } catch (err) {
    if (err instanceof OutboxClaimLostError) {
      return { outcome: "LOST_OWNERSHIP" };
    }
    if (err instanceof DeterministicEventError) {
      const ok = await markDeterministicFailed(prisma, claim);
      return ok
        ? { outcome: "FAILED", cause: "DETERMINISTIC" }
        : { outcome: "LOST_OWNERSHIP" };
    }
    const released = await releaseOutboxClaim(prisma, claim);
    if (released === "RETRY") return { outcome: "RETRY" };
    if (released === "FAILED") return { outcome: "FAILED", cause: "EXHAUSTED" };
    return { outcome: "LOST_OWNERSHIP" };
  }
}
