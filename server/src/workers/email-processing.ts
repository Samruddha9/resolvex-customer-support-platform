/**
 * Phase 7A S3b — email delivery processing: send gates, IN_FLIGHT attempt
 * lifecycle, provider invocation and fenced finalization
 * (frozen contract §4 Op2–Op4, §5 gate order, §8 lock graph).
 *
 * Transaction shapes:
 *
 *   Op2 PREPARE tx (prepareEmailDeliveryTx):
 *     1. Business FOR UPDATE (only when businessId non-null) — fixed
 *        lock order business → delivery, matching deletion cascade.
 *     2. EmailDelivery FOR UPDATE + claim revalidation
 *        (status=SENDING + claimedBy + fencingToken) → else rollback.
 *     3. Send gates in contract order:
 *        business lifecycle → recipient verification → suppression
 *        (NON_ESSENTIAL only) → access-token ACTIVE+unexpired
 *        (CUSTOMER_ACCESS_LINK only). orderingKey head-of-line is
 *        enforced by the claim predicate (email-protocols.ts).
 *        Gate failure ⇒ delivery SUPPRESSED inside this tx — NO attempt
 *        row (no provider call was intended).
 *     4. Decrypt EmailDeliverySecret (deterministic errors ⇒ rollback).
 *     5. Render pinned template (EmailTemplateError ⇒ rollback).
 *     6. INSERT EmailDeliveryAttempt{attemptNo=claim.attempts,
 *        outcome=IN_FLIGHT} — committed BEFORE any provider call.
 *     7. COMMIT.
 *
 *   Op3 PROVIDE: provider.send() OUTSIDE any transaction. Idempotency key
 *   = EmailDelivery.idempotencyKey (validated ≤256 chars); identical
 *   payload on every retry (templateData/secret are immutable).
 *
 *   Op4 FINALIZE tx (finalizeEmailDeliveryTx):
 *     EmailDelivery FOR UPDATE → claim check → attempt must be IN_FLIGHT
 *     (non-IN_FLIGHT ⇒ duplicate finalize ⇒ no-op rollback) → UPDATE
 *     attempt outcome/provider metadata → UPDATE delivery per outcome →
 *     COMMIT. Fencing token is the sole ownership authority; leaseUntil
 *     is never consulted (contract §4).
 *
 * Crash windows (at-least-once preserved):
 *   post-claim/pre-Op2      → claim consumed, no attempt row.
 *   post-Op2/pre-Op3        → abandoned IN_FLIGHT intent (indeterminate —
 *                             never proof of provider contact, never
 *                             rewritten by later claims).
 *   post-Op3/pre-Op4        → provider may have accepted; reclaim resends
 *                             ⇒ duplicate email possible. Unavoidable —
 *                             no DB transaction can bind an external
 *                             provider (contract §5).
 *
 * TIMESTAMP RULE (inherited, binding): all delivery timestamp writes use
 * SQL now() expressions inside these transactions.
 */

import { Prisma } from "@prisma/client";
import type { EmailAttemptOutcome, EmailKind } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { hashToken } from "../lib/tokens";
import {
  decryptEmailSecret,
  EmailSecretCryptoError,
  type EmailSecretKeyring,
} from "../lib/email-secret-crypto";
import {
  suppressionLookupHashes,
  normalizeEmailAddress,
  type EmailHashKeyring,
} from "../lib/email-recipient-hash";
import {
  emailRetryDelaySeconds,
  releaseEmailClaim,
  type Db,
  type EmailDeliveryClaim,
} from "./email-protocols";
import {
  renderEmailTemplate,
  EmailTemplateError,
  type RenderedEmail,
} from "./email-templates";
import type { EmailProvider, SendEmailResult } from "../integrations/email/types";

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** Claim identity lost inside a transaction — forces rollback. */
export class DeliveryClaimLostError extends Error {
  constructor() {
    super("email delivery claim lost");
    this.name = "DeliveryClaimLostError";
  }
}

/** Malformed delivery/template/secret — deterministic, never retried. */
export class DeterministicDeliveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeterministicDeliveryError";
  }
}

// ---------------------------------------------------------------------------
// Result type
// ---------------------------------------------------------------------------

export type EmailProcessResult =
  | { outcome: "SENT"; providerMessageId: string | null }
  | { outcome: "RETRY"; errorClass: string }
  | { outcome: "FAILED_PERMANENT"; cause: "EXHAUSTED" | "DETERMINISTIC" | "PROVIDER" }
  | { outcome: "SUPPRESSED" }
  | { outcome: "LOST_OWNERSHIP" }
  | { outcome: "BUSINESS_MISSING" };

// ---------------------------------------------------------------------------
// Essentiality (contract §6 — frozen)
// ---------------------------------------------------------------------------

const ESSENTIAL_KINDS: ReadonlySet<string> = new Set<EmailKind>([
  "PASSWORD_RESET",
  "TEAM_INVITATION",
  "STAFF_EMAIL_VERIFICATION",
  "CUSTOMER_EMAIL_VERIFICATION",
  "CUSTOMER_ACCESS_LINK",
]);

// ---------------------------------------------------------------------------
// Dependencies injected into processing (keeps it testable)
// ---------------------------------------------------------------------------

export interface EmailProcessingDeps {
  /** Secret keyring for EmailDeliverySecret decryption (null ⇒ deliveries
   *  with secrets fail deterministically). */
  secretKeyring: EmailSecretKeyring | null;
  /** Recipient-hash keyring for the suppression gate (null ⇒ suppression
   *  gate skipped — only acceptable when suppressions cannot exist). */
  hashKeyring: EmailHashKeyring | null;
}

// ---------------------------------------------------------------------------
// Op2 — prepare transaction
// ---------------------------------------------------------------------------

interface LockedDelivery {
  id: string;
  status: string;
  claimedBy: string | null;
  fencingToken: bigint;
  businessId: string | null;
  kind: string;
  recipientEmail: string;
  recipientUserId: string | null;
  recipientCustomerId: string | null;
  templateId: string;
  templateVersion: string;
  templateData: Prisma.JsonValue;
  idempotencyKey: string;
  maxAttempts: number;
}

export type PrepareResult =
  | { kind: "PREPARED"; rendered: RenderedEmail }
  | { kind: "SUPPRESSED" }
  | { kind: "BUSINESS_MISSING" };

async function lockDelivery(
  tx: Prisma.TransactionClient,
  claim: EmailDeliveryClaim
): Promise<LockedDelivery | undefined> {
  const rows = await tx.$queryRaw<LockedDelivery[]>(
    Prisma.sql`SELECT "id","status","claimedBy","fencingToken","businessId",
        "kind","recipientEmail","recipientUserId","recipientCustomerId",
        "templateId","templateVersion","templateData","idempotencyKey",
        "maxAttempts"
      FROM "EmailDelivery" WHERE "id"=${claim.id} FOR UPDATE`
  );
  return rows[0];
}

function assertClaim(ev: LockedDelivery | undefined, claim: EmailDeliveryClaim): asserts ev is LockedDelivery {
  if (
    !ev ||
    ev.status !== "SENDING" ||
    ev.claimedBy !== claim.claimedBy ||
    ev.fencingToken !== claim.fencingToken
  ) {
    throw new DeliveryClaimLostError();
  }
}

/** Fenced in-transaction terminal transition (used by gates). */
async function suppressInTx(
  tx: Prisma.TransactionClient,
  claim: EmailDeliveryClaim,
  errorClass: string
): Promise<void> {
  const row = await tx.$queryRaw<{ id: string }[]>(
    Prisma.sql`UPDATE "EmailDelivery"
        SET "status"='SUPPRESSED'::"EmailDeliveryStatus",
            "terminalAt"=now(),
            "lastErrorClass"=${errorClass},
            "lastErrorSafe"=${errorClass}
      WHERE "id"=${claim.id}
        AND "status"='SENDING'
        AND "claimedBy"=${claim.claimedBy}
        AND "fencingToken"=${claim.fencingToken}
      RETURNING "id"`
  );
  if (!row[0]) throw new DeliveryClaimLostError();
}

/**
 * Gate 2 — recipient verification. When the delivery names a customer or
 * user recipient, that entity must have a verified email matching both
 * its current email and the delivery recipient (contract §5).
 * Entities without email verification fields are treated per D-B1:
 * unverifiable recipients cannot pass.
 */
async function recipientVerified(
  tx: Prisma.TransactionClient,
  ev: LockedDelivery
): Promise<boolean> {
  const recipient = normalizeEmailAddress(ev.recipientEmail);
  if (ev.recipientCustomerId) {
    const c = await tx.customer.findUnique({
      where: { id: ev.recipientCustomerId },
      select: { email: true, emailVerifiedEmail: true, emailVerifiedAt: true },
    });
    if (!c?.email || !c.emailVerifiedAt || !c.emailVerifiedEmail) return false;
    const verified = normalizeEmailAddress(c.emailVerifiedEmail);
    return (
      verified === normalizeEmailAddress(c.email) && verified === recipient
    );
  }
  if (ev.recipientUserId) {
    const u = await tx.user.findUnique({
      where: { id: ev.recipientUserId },
      select: { email: true, emailVerifiedEmail: true, emailVerifiedAt: true },
    });
    if (!u?.email || !u.emailVerifiedAt || !u.emailVerifiedEmail) return false;
    const verified = normalizeEmailAddress(u.emailVerifiedEmail);
    return (
      verified === normalizeEmailAddress(u.email) && verified === recipient
    );
  }
  // No entity recipient — nothing to verify against; the delivery was
  // created for a bare address (S3d+ concern). Allowed through.
  return true;
}

/** Gate 3 — suppression (NON_ESSENTIAL kinds only; essential never
 *  bypasses verification but DOES bypass suppression per contract §6). */
async function isSuppressed(
  tx: Prisma.TransactionClient,
  ev: LockedDelivery,
  hashKeyring: EmailHashKeyring | null
): Promise<boolean> {
  if (ESSENTIAL_KINDS.has(ev.kind as EmailKind)) return false;
  if (!hashKeyring) return false; // no suppressions can exist without keys
  const hashes = suppressionLookupHashes(ev.recipientEmail, hashKeyring);
  const hit = await tx.emailSuppression.findFirst({
    where: {
      emailHash: { in: hashes },
      scope: "NON_ESSENTIAL",
      liftedAt: null,
    },
    select: { id: true },
  });
  return hit !== null;
}

/**
 * Gate 4 — CUSTOMER_ACCESS_LINK only: the bearer credential carried by
 * the delivery secret must still map to an ACTIVE, unexpired
 * CustomerAccessToken (contract §5). Decrypt → hashToken → tokenHash
 * lookup (tokenHash is @unique ⇒ at most one match).
 */
async function accessTokenValid(
  tx: Prisma.TransactionClient,
  ev: LockedDelivery,
  secretKeyring: EmailSecretKeyring | null
): Promise<boolean> {
  if (ev.kind !== "CUSTOMER_ACCESS_LINK") return true;
  const secret = await tx.emailDeliverySecret.findUnique({
    where: { deliveryId: ev.id },
    select: { ciphertext: true, nonce: true, keyVersion: true },
  });
  if (!secret || !secretKeyring) {
    throw new DeterministicDeliveryError(
      "access-link delivery missing secret or keyring"
    );
  }
  let rawToken: string;
  try {
    rawToken = decryptEmailSecret(secret, secretKeyring);
  } catch (err) {
    if (err instanceof EmailSecretCryptoError) {
      throw new DeterministicDeliveryError(
        `access-link secret undecryptable: ${err.code}`
      );
    }
    throw err;
  }
  const token = await tx.customerAccessToken.findUnique({
    where: { tokenHash: hashToken(rawToken) },
    select: { status: true, expiresAt: true },
  });
  if (!token) return false;
  return token.status === "ACTIVE" && token.expiresAt.getTime() > Date.now();
}

/**
 * Op2 — prepare transaction. Returns PREPARED with rendered content,
 * SUPPRESSED (terminal, committed), or BUSINESS_MISSING.
 * Throws DeliveryClaimLostError / DeterministicDeliveryError.
 */
export async function prepareEmailDeliveryTx(
  tx: Prisma.TransactionClient,
  claim: EmailDeliveryClaim,
  deps: EmailProcessingDeps
): Promise<PrepareResult> {
  // 1. Business lifecycle gate — Business FOR UPDATE first (lock order).
  //    businessId NULL ⇒ platform-level delivery, no business gate.
  if (claim.businessId !== null) {
    const biz = (
      await tx.$queryRaw<
        { isActive: boolean; lifecycleState: string }[]
      >(
        Prisma.sql`SELECT "isActive","lifecycleState" FROM "Business"
          WHERE "id"=${claim.businessId} FOR UPDATE`
      )
    )[0];
    if (!biz) return { kind: "BUSINESS_MISSING" };
    if (!biz.isActive || biz.lifecycleState !== "ACTIVE") {
      // Delivery row not yet locked — lock it before the fenced update.
      const ev0 = await lockDelivery(tx, claim);
      assertClaim(ev0, claim);
      await suppressInTx(tx, claim, "BUSINESS_INACTIVE");
      return { kind: "SUPPRESSED" };
    }
  }

  // 2. Delivery row lock + claim revalidation.
  const ev = await lockDelivery(tx, claim);
  assertClaim(ev, claim);

  // 3a. Recipient verification gate.
  if (!(await recipientVerified(tx, ev))) {
    await suppressInTx(tx, claim, "RECIPIENT_UNVERIFIED");
    return { kind: "SUPPRESSED" };
  }

  // 3b. Suppression gate (non-essential only).
  if (await isSuppressed(tx, ev, deps.hashKeyring)) {
    await suppressInTx(tx, claim, "SUPPRESSED_LIST");
    return { kind: "SUPPRESSED" };
  }

  // 3c. Access-token gate (CUSTOMER_ACCESS_LINK only).
  if (!(await accessTokenValid(tx, ev, deps.secretKeyring))) {
    await suppressInTx(tx, claim, "ACCESS_TOKEN_INVALID");
    return { kind: "SUPPRESSED" };
  }

  // 4. Provider idempotency key bound (Resend ≤256 chars — S3a contract).
  if (ev.idempotencyKey.length > 256) {
    throw new DeterministicDeliveryError(
      "idempotencyKey exceeds provider 256-char limit"
    );
  }

  // 5. Decrypt secret (null when the delivery carries none).
  let secretPlaintext: string | null = null;
  const secretRow = await tx.emailDeliverySecret.findUnique({
    where: { deliveryId: ev.id },
    select: { ciphertext: true, nonce: true, keyVersion: true },
  });
  if (secretRow) {
    if (!deps.secretKeyring) {
      throw new DeterministicDeliveryError(
        "delivery has secret but no keyring configured"
      );
    }
    try {
      secretPlaintext = decryptEmailSecret(secretRow, deps.secretKeyring);
    } catch (err) {
      if (err instanceof EmailSecretCryptoError) {
        throw new DeterministicDeliveryError(
          `delivery secret undecryptable: ${err.code}`
        );
      }
      throw err;
    }
  }

  // 6. Render pinned template.
  let rendered: RenderedEmail;
  try {
    rendered = renderEmailTemplate(
      ev.templateId,
      ev.templateVersion,
      ev.templateData,
      secretPlaintext
    ).rendered;
  } catch (err) {
    if (err instanceof EmailTemplateError) {
      throw new DeterministicDeliveryError(err.message);
    }
    throw err;
  }

  // 7. IN_FLIGHT attempt intent — committed before any provider call.
  //    attemptNo = claim.attempts (@@unique([deliveryId,attemptNo])).
  await tx.emailDeliveryAttempt.create({
    data: {
      deliveryId: ev.id,
      attemptNo: claim.attempts,
      outcome: "IN_FLIGHT",
    },
  });

  return { kind: "PREPARED", rendered };
}

// ---------------------------------------------------------------------------
// Op4 — fenced finalization transaction
// ---------------------------------------------------------------------------

export type FinalizeOutcome =
  | {
      deliveryStatus: "SENT";
      attemptOutcome: "SENT";
      providerMessageId: string | null;
      providerStatusCode?: number;
    }
  | {
      deliveryStatus: "FAILED_PERMANENT";
      attemptOutcome: "PERMANENT";
      errorClass: string;
      errorSafe: string;
      providerStatusCode?: number;
    }
  | {
      deliveryStatus: "QUEUED";
      attemptOutcome: EmailAttemptOutcome;
      errorClass: string;
      errorSafe: string;
      /** Provider Retry-After floor in seconds (THROTTLED only). */
      retryAfterSeconds?: number;
      providerStatusCode?: number;
    };

export type FinalizeResult =
  | { kind: "FINALIZED" }
  | { kind: "DUPLICATE_FINALIZE" }
  | { kind: "LOST_OWNERSHIP" };

/**
 * Op4 — fenced finalization. The delivery row is locked FOR UPDATE;
 * claim identity is revalidated; the attempt must still be IN_FLIGHT
 * (a previously finalized attempt NEVER authorizes another delivery
 * transition — contract §4 duplicate-finalize rule).
 */
export async function finalizeEmailDeliveryTx(
  tx: Prisma.TransactionClient,
  claim: EmailDeliveryClaim,
  outcome: FinalizeOutcome
): Promise<FinalizeResult> {
  const ev = await lockDelivery(tx, claim);
  if (
    !ev ||
    ev.claimedBy !== claim.claimedBy ||
    ev.fencingToken !== claim.fencingToken
  ) {
    throw new DeliveryClaimLostError();
  }

  const attempt = await tx.emailDeliveryAttempt.findUnique({
    where: {
      deliveryId_attemptNo: {
        deliveryId: claim.id,
        attemptNo: claim.attempts,
      },
    },
    select: { id: true, outcome: true },
  });
  if (!attempt) {
    // No IN_FLIGHT intent exists — cannot finalize a provider result
    // that was never prepared. Treat as lost/corrupt, rollback.
    throw new DeliveryClaimLostError();
  }
  if (attempt.outcome !== "IN_FLIGHT") {
    // Duplicate finalization — fenced no-op; the committed transition
    // from the first finalize stands. Nothing is written. Checked
    // BEFORE the status guard so a repeated finalize after a terminal
    // transition is still a clean no-op (contract §4).
    return { kind: "DUPLICATE_FINALIZE" };
  }
  if (ev.status !== "SENDING") {
    // IN_FLIGHT intent exists but the delivery already went terminal
    // (e.g. exhaustion sweep) — finalizing would resurrect it.
    throw new DeliveryClaimLostError();
  }

  // Attempt outcome update.
  await tx.emailDeliveryAttempt.update({
    where: { id: attempt.id },
    data: {
      outcome: outcome.attemptOutcome,
      providerStatusCode: outcome.providerStatusCode,
      providerMessageId:
        outcome.deliveryStatus === "SENT"
          ? outcome.providerMessageId
          : undefined,
      errorClass:
        outcome.deliveryStatus === "SENT" ? undefined : outcome.errorClass,
      errorSafe:
        outcome.deliveryStatus === "SENT" ? undefined : outcome.errorSafe,
      finishedAt: new Date(),
    },
  });

  // Delivery state update — all timestamp writes SQL now() where the
  // column is a delivery timestamp; finishedAt on the attempt uses the
  // application clock consistently with startedAt (same domain).
  if (outcome.deliveryStatus === "SENT") {
    await tx.$executeRaw(
      Prisma.sql`UPDATE "EmailDelivery"
        SET "status"='SENT'::"EmailDeliveryStatus",
            "sentAt"=now(), "terminalAt"=now(),
            "providerMessageId"=${outcome.providerMessageId},
            "lastErrorClass"=NULL, "lastErrorSafe"=NULL
        WHERE "id"=${claim.id}`
    );
  } else if (outcome.deliveryStatus === "FAILED_PERMANENT") {
    await tx.$executeRaw(
      Prisma.sql`UPDATE "EmailDelivery"
        SET "status"='FAILED_PERMANENT'::"EmailDeliveryStatus",
            "terminalAt"=now(),
            "lastErrorClass"=${outcome.errorClass},
            "lastErrorSafe"=${outcome.errorSafe}
        WHERE "id"=${claim.id}`
    );
  } else if (claim.attempts >= ev.maxAttempts) {
    // Retry budget exhausted on the final allowed claim — terminate
    // instead of re-queueing (mirrors releaseEmailClaim CASE logic).
    await tx.$executeRaw(
      Prisma.sql`UPDATE "EmailDelivery"
        SET "status"='FAILED_PERMANENT'::"EmailDeliveryStatus",
            "terminalAt"=now(),
            "lastErrorClass"=${outcome.errorClass},
            "lastErrorSafe"=${outcome.errorSafe}
        WHERE "id"=${claim.id}`
    );
  } else {
    // QUEUED retry — backoff with provider Retry-After floor (D2).
    const backoff = emailRetryDelaySeconds(claim.attempts);
    const floor = outcome.retryAfterSeconds ?? 0;
    await tx.$executeRaw(
      Prisma.sql`UPDATE "EmailDelivery"
        SET "status"='QUEUED'::"EmailDeliveryStatus",
            "nextAttemptAt"=now() + make_interval(secs => GREATEST(${backoff}, ${Math.max(0, floor)})),
            "lastErrorClass"=${outcome.errorClass},
            "lastErrorSafe"=${outcome.errorSafe},
            "claimedBy"=NULL, "leaseUntil"=NULL
        WHERE "id"=${claim.id}`
    );
  }
  return { kind: "FINALIZED" };
}

// ---------------------------------------------------------------------------
// Public entry — Op2 → Op3 → Op4 orchestration + error mapping
// ---------------------------------------------------------------------------

function mapProviderResult(
  result: SendEmailResult
): FinalizeOutcome {
  if (result.ok) {
    return {
      deliveryStatus: "SENT",
      attemptOutcome: "SENT",
      providerMessageId: result.providerMessageId,
    };
  }
  const safe = result.safeMessage.slice(0, 200);
  const statusCode = result.statusCode;
  switch (result.errorClass) {
    case "PERMANENT":
      return {
        deliveryStatus: "FAILED_PERMANENT",
        attemptOutcome: "PERMANENT",
        errorClass: "PROVIDER_PERMANENT",
        errorSafe: safe,
        providerStatusCode: statusCode,
      };
    case "THROTTLED":
      return {
        deliveryStatus: "QUEUED",
        attemptOutcome: "THROTTLED",
        errorClass: "PROVIDER_THROTTLED",
        errorSafe: safe,
        retryAfterSeconds: result.retryAfterSeconds,
        providerStatusCode: statusCode,
      };
    case "TIMEOUT":
      return {
        deliveryStatus: "QUEUED",
        attemptOutcome: "RETRYABLE",
        errorClass: "PROVIDER_TIMEOUT",
        errorSafe: safe,
        providerStatusCode: statusCode,
      };
    default:
      return {
        deliveryStatus: "QUEUED",
        attemptOutcome: "RETRYABLE",
        errorClass: "PROVIDER_RETRYABLE",
        errorSafe: safe,
        providerStatusCode: statusCode,
      };
  }
}

/**
 * Processes one claimed delivery end-to-end: Op2 prepare tx → Op3
 * provider call (no tx) → Op4 fenced finalize tx. Expected outcomes are
 * returned, never thrown; infrastructure errors convert into a fenced
 * release (lease-expiry reclaim is the crash recovery path).
 */
export async function processEmailDelivery(
  claim: EmailDeliveryClaim,
  provider: EmailProvider,
  deps: EmailProcessingDeps
): Promise<EmailProcessResult> {
  // ---- Op2: prepare tx ----
  let prepared: PrepareResult;
  try {
    prepared = await prisma.$transaction((tx) =>
      prepareEmailDeliveryTx(tx, claim, deps)
    );
  } catch (err) {
    if (err instanceof DeliveryClaimLostError) {
      return { outcome: "LOST_OWNERSHIP" };
    }
    if (err instanceof DeterministicDeliveryError) {
      const ok = await markDeterministicFailed(prisma, claim);
      return ok
        ? { outcome: "FAILED_PERMANENT", cause: "DETERMINISTIC" }
        : { outcome: "LOST_OWNERSHIP" };
    }
    const released = await releaseEmailClaim(prisma, claim);
    if (released === "RETRY") return { outcome: "RETRY", errorClass: "INFRA" };
    if (released === "FAILED")
      return { outcome: "FAILED_PERMANENT", cause: "EXHAUSTED" };
    return { outcome: "LOST_OWNERSHIP" };
  }

  if (prepared.kind === "SUPPRESSED") return { outcome: "SUPPRESSED" };
  if (prepared.kind === "BUSINESS_MISSING") return { outcome: "BUSINESS_MISSING" };

  // ---- Op3: provider call, NO transaction ----
  const sendResult = await provider.send({
    to: claim.recipientEmail,
    subject: prepared.rendered.subject,
    html: prepared.rendered.html,
    text: prepared.rendered.text,
    idempotencyKey: claim.idempotencyKey,
  });

  // ---- Op4: fenced finalize tx ----
  const finalizeOutcome = mapProviderResult(sendResult);
  try {
    const fin = await prisma.$transaction((tx) =>
      finalizeEmailDeliveryTx(tx, claim, finalizeOutcome)
    );
    if (fin.kind === "DUPLICATE_FINALIZE") {
      // Attempt already finalized — committed transition stands.
      return { outcome: "LOST_OWNERSHIP" };
    }
    if (fin.kind === "LOST_OWNERSHIP") return { outcome: "LOST_OWNERSHIP" };
  } catch (err) {
    if (err instanceof DeliveryClaimLostError) {
      return { outcome: "LOST_OWNERSHIP" };
    }
    // Finalize tx failed — claim still held; release for reclaim-safe retry.
    const released = await releaseEmailClaim(prisma, claim, {
      minDelaySeconds:
        !sendResult.ok && sendResult.errorClass === "THROTTLED"
          ? sendResult.retryAfterSeconds
          : undefined,
    });
    if (released === "RETRY") {
      return {
        outcome: "RETRY",
        errorClass: sendResult.ok ? "FINALIZE_INFRA" : sendResult.errorClass,
      };
    }
    if (released === "FAILED")
      return { outcome: "FAILED_PERMANENT", cause: "EXHAUSTED" };
    return { outcome: "LOST_OWNERSHIP" };
  }

  // Report the provider outcome.
  if (sendResult.ok) {
    return { outcome: "SENT", providerMessageId: sendResult.providerMessageId };
  }
  if (sendResult.errorClass === "PERMANENT") {
    return { outcome: "FAILED_PERMANENT", cause: "PROVIDER" };
  }
  return {
    outcome: "RETRY",
    errorClass:
      sendResult.errorClass === "THROTTLED"
        ? "PROVIDER_THROTTLED"
        : sendResult.errorClass === "TIMEOUT"
          ? "PROVIDER_TIMEOUT"
          : "PROVIDER_RETRYABLE",
  };
}

/** Fenced terminal FAILED_PERMANENT for deterministic (non-retryable)
 *  prepare failures — no attempt row exists yet (Op2 rolled back). */
async function markDeterministicFailed(
  db: Db,
  claim: EmailDeliveryClaim
): Promise<boolean> {
  const row = await db.$queryRaw<{ id: string }[]>(
    Prisma.sql`UPDATE "EmailDelivery"
      SET "status"='FAILED_PERMANENT'::"EmailDeliveryStatus",
          "terminalAt"=now(),
          "lastErrorClass"='DETERMINISTIC',
          "lastErrorSafe"='DETERMINISTIC'
      WHERE "id"=${claim.id}
        AND "status"='SENDING'
        AND "claimedBy"=${claim.claimedBy}
        AND "fencingToken"=${claim.fencingToken}
      RETURNING "id"`
  );
  return row[0] !== undefined;
}
