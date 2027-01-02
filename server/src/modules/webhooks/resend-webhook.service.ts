/**
 * Phase 7A S3e — Resend webhook ingestion service
 * (frozen contract Rev 3.0 §15.1–§15.3).
 *
 * Runs ONLY after Svix signature verification (§15.2) — payload fields
 * are trusted from that point. Responsibilities:
 *
 *   1. Parse the verified JSON payload.
 *   2. Classify the event (§15.3): only Permanent `email.bounced` and
 *      `email.complained` are suppression-qualifying → status RECEIVED
 *      (claimed by the webhook worker). Everything else — Transient /
 *      Undetermined / absent bounce classification, informational
 *      event types, unknown/future types — is recorded terminal
 *      IGNORED at ingest.
 *
 *      NOTE (contract-consistent resolution): §15.3 requires the bounce
 *      classification to be read from the provider payload, while §15.5
 *      freezes "no email/payload columns" and §15.9 permits no new
 *      columns — the payload exists only at ingestion. Classification
 *      is therefore applied here, post-verification, and the DECISION
 *      is persisted via the event's initial status; the worker maps
 *      stored eventType → suppression reason without re-reading the
 *      payload. Every frozen observable outcome is preserved.
 *   3. Resolve deliveryId/businessId via EmailDelivery.providerMessageId
 *      (S3e additive index).
 *   4. Compute emailHash from the resolved recipient — delivery
 *      recipientEmail preferred, else the payload recipient field —
 *      under the CURRENT hash-key version when the keyring is
 *      available (null otherwise; the worker re-derives for linked
 *      deliveries and fails closed for unresolvable identities).
 *   5. Persist one EmailWebhookEvent — providerEventId = svix-id,
 *      ON CONFLICT DO NOTHING dedup (§15.1/§15.7).
 *
 * The endpoint NEVER performs suppression writes (§15.1 D1) and never
 * mutates EmailDelivery.status (D4).
 */

import { prisma } from "../../lib/prisma";
import {
  currentSuppressionHash,
  normalizeEmailAddress,
  parseEmailHashKeyring,
  type EmailHashKeyring,
} from "../../lib/email-recipient-hash";
import type { WebhookEventStatus } from "@prisma/client";

// ---------------------------------------------------------------------------
// Payload shape (Resend/Svix — only fields we consume)
// ---------------------------------------------------------------------------

export interface ResendWebhookPayload {
  type?: unknown;
  data?: {
    email_id?: unknown;
    to?: unknown;
    bounce?: { type?: unknown; subType?: unknown } | null;
  } | null;
}

export interface ResendEventClassification {
  /** Initial persisted status — RECEIVED only for qualifying events. */
  status: Extract<WebhookEventStatus, "RECEIVED" | "IGNORED">;
}

/**
 * §15.3 event policy. Only Permanent bounces and complaints qualify for
 * suppression; every other classification/type is recorded IGNORED.
 * Absent/unrecognized bounce classification ⇒ Undetermined ⇒ no
 * suppression (fail-safe, §15.3 frozen).
 */
export function classifyResendEvent(
  payload: ResendWebhookPayload
): ResendEventClassification {
  const type = typeof payload.type === "string" ? payload.type : "";
  if (type === "email.complained") {
    return { status: "RECEIVED" };
  }
  if (type === "email.bounced") {
    const bounceType = payload.data?.bounce?.type;
    const normalized =
      typeof bounceType === "string" ? bounceType.trim().toLowerCase() : "";
    if (normalized === "permanent") {
      return { status: "RECEIVED" };
    }
    // Transient / Undetermined / absent / unrecognized ⇒ no suppression.
    return { status: "IGNORED" };
  }
  // Informational and unknown/future types — recorded, never acted on.
  return { status: "IGNORED" };
}

/** Extract the provider message id (Resend data.email_id). */
export function resendProviderMessageId(
  payload: ResendWebhookPayload
): string | null {
  const id = payload.data?.email_id;
  return typeof id === "string" && id !== "" ? id : null;
}

/**
 * Extract the recipient address candidate from the payload — Resend
 * sends `data.to` as an array of addresses. Returns the first string
 * entry, or null when absent/malformed. Used ONLY for hashing at
 * ingest; plaintext is never persisted.
 */
export function resendRecipientCandidate(
  payload: ResendWebhookPayload
): string | null {
  const to = payload.data?.to;
  if (typeof to === "string" && to !== "") return to;
  if (Array.isArray(to)) {
    const first = to.find((e): e is string => typeof e === "string" && e !== "");
    return first ?? null;
  }
  return null;
}

/** Parse the hash keyring live; null when unset/malformed (fail-open
 *  for INGEST only — the worker fails closed on writes). */
function ingestHashKeyring(): EmailHashKeyring | null {
  try {
    return parseEmailHashKeyring(
      process.env.EMAIL_HASH_KEYS ?? "",
      process.env.EMAIL_HASH_KEY_CURRENT ?? ""
    );
  } catch {
    return null;
  }
}

export interface PersistResendEventResult {
  /** True when providerEventId already existed (dedup collapse). */
  duplicate: boolean;
  eventId: string | null;
}

/**
 * Persist the verified event. Duplicate svix-id ⇒ duplicate:true
 * (concurrent duplicates collapse on the unique index — §15.1).
 */
export async function persistResendWebhookEvent(params: {
  providerEventId: string;
  payload: ResendWebhookPayload;
}): Promise<PersistResendEventResult> {
  const { providerEventId, payload } = params;
  const eventType =
    typeof payload.type === "string" && payload.type !== ""
      ? payload.type
      : "unknown";
  const classification = classifyResendEvent(payload);
  const providerMessageId = resendProviderMessageId(payload);

  // Resolve delivery linkage + preferred recipient.
  let deliveryId: string | null = null;
  let businessId: string | null = null;
  let recipientEmail: string | null = null;
  if (providerMessageId) {
    const delivery = await prisma.emailDelivery.findFirst({
      where: { providerMessageId },
      orderBy: { createdAt: "desc" },
      select: { id: true, businessId: true, recipientEmail: true },
    });
    if (delivery) {
      deliveryId = delivery.id;
      businessId = delivery.businessId;
      recipientEmail = delivery.recipientEmail;
    }
  }
  if (!recipientEmail) {
    recipientEmail = resendRecipientCandidate(payload);
  }

  // emailHash — current-version keyed hash when keyring + recipient
  // available; null otherwise (worker re-derives for linked deliveries).
  let emailHash: string | null = null;
  const keyring = ingestHashKeyring();
  if (keyring && recipientEmail) {
    try {
      emailHash = currentSuppressionHash(
        normalizeEmailAddress(recipientEmail),
        keyring
      );
    } catch {
      emailHash = null;
    }
  }

  try {
    const event = await prisma.emailWebhookEvent.create({
      data: {
        provider: "resend",
        providerEventId,
        eventType,
        deliveryId,
        businessId,
        emailHash,
        providerMessageId,
        status: classification.status,
      },
      select: { id: true },
    });
    return { duplicate: false, eventId: event.id };
  } catch (err) {
    // Unique-violation on providerEventId ⇒ duplicate delivery collapsed.
    if (
      typeof err === "object" &&
      err !== null &&
      (err as { code?: string }).code === "P2002"
    ) {
      return { duplicate: true, eventId: null };
    }
    throw err;
  }
}
