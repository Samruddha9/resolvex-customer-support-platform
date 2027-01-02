/**
 * Phase 7A S3e — EmailWebhookEvent processing: suppression lifecycle and
 * fenced finalization (frozen contract Rev 3.0 §15.3–§15.7).
 *
 * Transaction shape (single tx — §15.5 step 6 atomicity):
 *
 *   1. EmailWebhookEvent FOR UPDATE + claim revalidation
 *      (claimedBy + fencingToken + status IN CLAIMABLE) → else rollback.
 *   2. Event-type gate: only Permanent-bounce (`email.bounced`) and
 *      `email.complained` events carry suppression semantics — ingest
 *      already filtered to qualifying events, this is the defensive
 *      re-check. Anything else finalizes IGNORED.
 *   3. Recipient resolution (§15.5 step 1): prefer the matched
 *      EmailDelivery.recipientEmail (fresh, current-version hash);
 *      else the ingest-computed EmailWebhookEvent.emailHash — already a
 *      keyed hash under its write version, matched by all-version reads.
 *      No plaintext is ever persisted or re-derived here.
 *   4. Suppression upsert (§15.5 step 3):
 *      - INSERT ... ON CONFLICT (emailHash) DO NOTHING semantics via
 *        Prisma upsert with a no-op update — first committed writer wins.
 *      - Active conflict (liftedAt IS NULL): no-op.
 *      - Lifted conflict: reactivate — clear liftedAt, set reason,
 *        sourceEventId, createdAt=now() (new suppression generation).
 *   5. Fenced finalize: PROCESSED on success, IGNORED for unactionable
 *      qualifying events — same transaction as the suppression write.
 *
 * Failure model: any throw rolls back suppression AND finalize together
 * (§15.5 step 6 — no half-applied state); the caller releases the claim
 * as FAILED + backoff. Missing/malformed hash keyring fails closed
 * (MissingHashKeyringError) — retried per the claim protocol, never
 * writes an unverifiable or plaintext identity (§15.5 step 5).
 *
 * D4: EmailDelivery.status is NEVER mutated here.
 *
 * TIMESTAMP RULE (inherited, binding): event/suppression timestamp
 * writes use SQL now() where the column is an event timestamp;
 * EmailSuppression.createdAt/liftedAt follow the same convention via
 * Prisma's @updatedAt-free explicit now() writes.
 */

import { Prisma } from "@prisma/client";
import type { SuppressionReason } from "@prisma/client";
import { prisma } from "../lib/prisma";
import {
  currentSuppressionHash,
  normalizeEmailAddress,
  type EmailHashKeyring,
} from "../lib/email-recipient-hash";
import type { WebhookEventClaim } from "./webhook-protocols";

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** Claim identity lost inside a transaction — forces rollback. */
export class WebhookClaimLostError extends Error {
  constructor() {
    super("webhook event claim lost");
    this.name = "WebhookClaimLostError";
  }
}

/** Hash keyring missing/malformed — fail closed, retry per §15.5.5. */
export class MissingHashKeyringError extends Error {
  constructor() {
    super("email hash keyring unavailable");
    this.name = "MissingHashKeyringError";
  }
}

// ---------------------------------------------------------------------------
// Result type
// ---------------------------------------------------------------------------

export type WebhookProcessResult =
  | { outcome: "PROCESSED"; suppressionWritten: boolean }
  | { outcome: "IGNORED" }
  | { outcome: "LOST_OWNERSHIP" };

// ---------------------------------------------------------------------------
// Dependencies
// ---------------------------------------------------------------------------

export interface WebhookProcessingDeps {
  /** Recipient-hash keyring — REQUIRED for suppression writes; a null
   *  keyring fails closed (MissingHashKeyringError → FAILED retry). */
  hashKeyring: EmailHashKeyring | null;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

const CLAIMABLE: Prisma.Sql = Prisma.sql`('RECEIVED','FAILED')`;

interface LockedEvent {
  id: string;
  status: string;
  claimedBy: string | null;
  fencingToken: bigint;
  eventType: string;
  deliveryId: string | null;
  emailHash: string | null;
}

async function lockEvent(
  tx: Prisma.TransactionClient,
  claim: WebhookEventClaim
): Promise<LockedEvent | undefined> {
  const evs = await tx.$queryRaw<LockedEvent[]>(
    Prisma.sql`SELECT "id","status","claimedBy","fencingToken","eventType",
        "deliveryId","emailHash"
      FROM "EmailWebhookEvent" WHERE "id"=${claim.id} FOR UPDATE`
  );
  return evs[0];
}

function assertClaim(
  ev: LockedEvent | undefined,
  claim: WebhookEventClaim
): asserts ev is LockedEvent {
  if (
    !ev ||
    !["RECEIVED", "FAILED"].includes(ev.status) ||
    ev.claimedBy !== claim.claimedBy ||
    ev.fencingToken !== claim.fencingToken
  ) {
    throw new WebhookClaimLostError();
  }
}

/** Fenced terminal/ignored transition inside the processing tx. */
async function finalizeInTx(
  tx: Prisma.TransactionClient,
  claim: WebhookEventClaim,
  status: "PROCESSED" | "IGNORED",
  lastErrorSafe: string | null
): Promise<void> {
  const updated = await tx.$executeRaw(
    Prisma.sql`UPDATE "EmailWebhookEvent"
        SET "status"=${status}::"WebhookEventStatus",
            "processedAt"=now(),
            "lastErrorSafe"=${lastErrorSafe},
            "claimedBy"=NULL,
            "leaseUntil"=NULL
      WHERE "id"=${claim.id}
        AND "status" IN ${CLAIMABLE}
        AND "claimedBy"=${claim.claimedBy}
        AND "fencingToken"=${claim.fencingToken}`
  );
  if (updated !== 1) throw new WebhookClaimLostError();
}

/**
 * Suppression reason for a qualifying event type. Ingest already
 * classified the bounce; the worker maps the stored eventType to the
 * frozen reason — defensive IGNORED for anything unexpected.
 */
function suppressionReasonFor(eventType: string): SuppressionReason | null {
  if (eventType === "email.bounced") return "BOUNCE";
  if (eventType === "email.complained") return "COMPLAINT";
  return null;
}

/**
 * Resolve the suppression emailHash (§15.5 steps 1–2).
 * Prefer the matched delivery's recipientEmail → current-version hash.
 * Fall back to the ingest-computed event.emailHash (already keyed).
 * Returns null when no recipient identity is resolvable.
 */
async function resolveSuppressionHash(
  tx: Prisma.TransactionClient,
  ev: LockedEvent,
  keyring: EmailHashKeyring
): Promise<string | null> {
  if (ev.deliveryId) {
    const delivery = await tx.emailDelivery.findUnique({
      where: { id: ev.deliveryId },
      select: { recipientEmail: true, anonymizedAt: true },
    });
    // §16.7 (S3f hardening): an anonymized delivery's recipientEmail is
    // the `anonymized:<id>` sentinel — NEVER hash it. Fall back to the
    // authenticated ingestion-time event.emailHash (F-2 trust boundary);
    // null ⇒ caller finalizes IGNORED without suppression.
    if (delivery?.anonymizedAt === null && delivery?.recipientEmail) {
      return currentSuppressionHash(
        normalizeEmailAddress(delivery.recipientEmail),
        keyring
      );
    }
  }
  // Unlinked (or delivery anonymized/deleted): the ingest-computed hash
  // is the only surviving recipient identity — already keyed, matched
  // by all-version reads (§15.5 step 1 fallback).
  return ev.emailHash;
}

/**
 * §15.5 step 3 — insert-or-reactivate, first committed writer wins.
 * Returns true when a suppression row is active for this hash after
 * the operation (created or reactivated).
 */
async function upsertSuppression(
  tx: Prisma.TransactionClient,
  emailHash: string,
  reason: SuppressionReason,
  sourceEventId: string
): Promise<boolean> {
  // INSERT ... ON CONFLICT DO NOTHING via upsert with a no-op update.
  // The unique index serializes concurrent writers for this hash.
  await tx.emailSuppression.upsert({
    where: { emailHash },
    create: {
      emailHash,
      scope: "NON_ESSENTIAL",
      reason,
      sourceEventId,
    },
    update: {},
  });

  // Re-read under row lock: lifted rows reactivate (new evidence);
  // active rows no-op (first-writer-wins).
  const rows = await tx.$queryRaw<
    { id: string; liftedAt: Date | null; reason: string }[]
  >(
    Prisma.sql`SELECT "id","liftedAt","reason" FROM "EmailSuppression"
      WHERE "emailHash"=${emailHash} FOR UPDATE`
  );
  const row = rows[0];
  if (!row) return false; // unreachable — upsert guarantees a row
  if (row.liftedAt === null) return true; // already active — no-op

  // Reactivation: new suppression generation (D5).
  await tx.$executeRaw(
    Prisma.sql`UPDATE "EmailSuppression"
        SET "liftedAt"=NULL,
            "reason"=${reason}::"SuppressionReason",
            "sourceEventId"=${sourceEventId},
            "createdAt"=now()
      WHERE "id"=${row.id}`
  );
  return true;
}

// ---------------------------------------------------------------------------
// Public entry — called by the worker runtime outside any transaction
// ---------------------------------------------------------------------------

/**
 * Process one claimed webhook event. Runs the suppression write and the
 * fenced finalize in ONE transaction (§15.5 step 6). Throws on
 * infrastructure failure — the caller releases the claim as FAILED.
 */
export async function processWebhookEvent(
  claim: WebhookEventClaim,
  deps: WebhookProcessingDeps,
  db: typeof prisma = prisma
): Promise<WebhookProcessResult> {
  return db.$transaction(async (tx) => {
    const ev = await lockEvent(tx, claim);
    assertClaim(ev, claim);

    const reason = suppressionReasonFor(ev.eventType);
    if (reason === null) {
      // Defensive: ingest only admits qualifying events as RECEIVED;
      // anything else reaching the worker is recorded IGNORED.
      await finalizeInTx(tx, claim, "IGNORED", "NON_QUALIFYING_EVENT");
      return { outcome: "IGNORED" };
    }

    if (!deps.hashKeyring) throw new MissingHashKeyringError();
    const emailHash = await resolveSuppressionHash(
      tx,
      ev,
      deps.hashKeyring
    );
    if (emailHash === null) {
      // Qualifying event with no resolvable recipient identity —
      // deterministic, unactionable; recorded IGNORED for operators.
      await finalizeInTx(tx, claim, "IGNORED", "NO_RESOLVABLE_RECIPIENT");
      return { outcome: "IGNORED" };
    }

    await upsertSuppression(tx, emailHash, reason, ev.id);
    await finalizeInTx(tx, claim, "PROCESSED", null);
    return { outcome: "PROCESSED", suppressionWritten: true };
  });
}
