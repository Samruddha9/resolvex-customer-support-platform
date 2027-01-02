import { describe, it, expect, afterEach, afterAll } from "vitest";
import { prisma } from "../../src/lib/prisma";
import {
  emailDeliveryCandidates,
  claimEmailDelivery,
  renewEmailLease,
  releaseEmailClaim,
  sweepExhaustedEmailDeliveries,
  EMAIL_DEFAULT_LEASE_MS,
} from "../../src/workers/email-protocols";
import {
  prepareEmailDeliveryTx,
  finalizeEmailDeliveryTx,
  processEmailDelivery,
  DeliveryClaimLostError,
  type EmailProcessingDeps,
} from "../../src/workers/email-processing";
import {
  parseEmailSecretKeyring,
  encryptEmailSecret,
} from "../../src/lib/email-secret-crypto";
import {
  parseEmailHashKeyring,
  currentSuppressionHash,
  suppressionLookupHashes,
} from "../../src/lib/email-recipient-hash";
import { hashToken, generateToken } from "../../src/lib/tokens";
import { FakeEmailProvider } from "../../src/integrations/email/fake";
import type { EmailProvider, SendEmailInput, SendEmailResult } from "../../src/integrations/email/types";
import {
  trackCreatedBusiness,
  trackCreatedUser,
  cleanupTrackedRecords,
  disconnectPrisma,
} from "../helpers/db";

/**
 * Phase 7A S3b — EmailDelivery engine integration tests.
 * Proves claim/fencing/lease, IN_FLIGHT attempt lifecycle, send gates,
 * retry/backoff, provider outcomes and crash recovery against the
 * dedicated resolvex_test database.
 *
 * TIMESTAMP RULE (inherited, binding): delivery timestamp columns are
 * written/compared via SQL now() — tests set lease/nextAttemptAt with
 * SQL now()±interval, never JS Dates.
 */

const suffix = () => Math.random().toString(36).slice(2, 10);

const secretKeyring = parseEmailSecretKeyring(
  process.env.EMAIL_SECRET_KEYS!,
  process.env.EMAIL_SECRET_KEY_CURRENT!
);
const hashKeyring = parseEmailHashKeyring(
  process.env.EMAIL_HASH_KEYS!,
  process.env.EMAIL_HASH_KEY_CURRENT!
);
const deps: EmailProcessingDeps = { secretKeyring, hashKeyring };

const suppressionIds: string[] = [];

afterEach(async () => {
  if (suppressionIds.length) {
    await prisma.emailSuppression.deleteMany({
      where: { id: { in: suppressionIds.splice(0) } },
    });
  }
  await cleanupTrackedRecords();
});

afterAll(async () => {
  await disconnectPrisma();
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

async function createBusiness(opts: { isActive?: boolean } = {}) {
  const business = await prisma.business.create({
    data: {
      name: `Email ${suffix()}`,
      slug: `email-${suffix()}`,
      isActive: opts.isActive ?? true,
    },
  });
  trackCreatedBusiness(business.id);
  return business;
}

async function createVerifiedCustomer(businessId: string, email?: string) {
  const addr = email ?? `cust-${suffix()}@example.test`;
  return prisma.customer.create({
    data: {
      businessId,
      name: `Customer ${suffix()}`,
      email: addr,
      emailVerifiedEmail: addr,
      emailVerifiedAt: new Date(),
    },
  });
}

async function createUser(opts: { verified?: boolean; email?: string } = {}) {
  const addr = opts.email ?? `user-${suffix()}@example.test`;
  const user = await prisma.user.create({
    data: {
      email: addr,
      name: `User ${suffix()}`,
      passwordHash: "x".repeat(60),
      ...(opts.verified === false
        ? {}
        : { emailVerifiedEmail: addr, emailVerifiedAt: new Date() }),
    },
  });
  trackCreatedUser(user.id);
  return user;
}

async function createTicket(businessId: string, customerId: string) {
  return prisma.ticket.create({
    data: {
      businessId,
      customerId,
      reference: `RX-E-${suffix()}`,
      subject: "Email test",
      description: "Email test",
    },
  });
}

interface DeliveryOpts {
  businessId?: string | null;
  kind?:
    | "PASSWORD_RESET"
    | "TEAM_INVITATION"
    | "STAFF_EMAIL_VERIFICATION"
    | "CUSTOMER_EMAIL_VERIFICATION"
    | "CUSTOMER_ACCESS_LINK"
    | "CUSTOMER_TICKET_CONFIRMATION"
    | "CUSTOMER_STAFF_REPLY"
    | "CUSTOMER_TICKET_RESOLVED"
    | "CUSTOMER_TICKET_REOPENED"
    | "STAFF_TICKET_CREATED"
    | "STAFF_CUSTOMER_REPLY"
    | "STAFF_ASSIGNMENT"
    | "STAFF_STATUS_CHANGE";
  recipientEmail?: string;
  recipientUserId?: string | null;
  recipientCustomerId?: string | null;
  templateId?: string;
  templateVersion?: string;
  templateData?: object;
  orderingKey?: string | null;
  status?: "QUEUED" | "SENDING" | "SENT" | "FAILED_PERMANENT" | "SUPPRESSED";
  attempts?: number;
  maxAttempts?: number;
  nextAttemptAt?: Date | null;
  claimedBy?: string | null;
  leaseUntil?: Date | null;
  fencingToken?: bigint;
}

async function insertDelivery(opts: DeliveryOpts = {}) {
  return prisma.emailDelivery.create({
    data: {
      idempotencyKey: `idem-${suffix()}-${suffix()}`,
      kind: opts.kind ?? "STAFF_TICKET_CREATED",
      status: opts.status ?? "QUEUED",
      businessId: opts.businessId === undefined ? null : opts.businessId,
      recipientEmail: opts.recipientEmail ?? `to-${suffix()}@example.test`,
      recipientUserId: opts.recipientUserId ?? null,
      recipientCustomerId: opts.recipientCustomerId ?? null,
      templateId: opts.templateId ?? "test-fixture-notification",
      templateVersion: opts.templateVersion ?? "v1",
      templateData: opts.templateData ?? {
        heading: "Test",
        body: "Body",
        reference: "RX-1",
      },
      orderingKey: opts.orderingKey ?? null,
      attempts: opts.attempts ?? 0,
      maxAttempts: opts.maxAttempts ?? 5,
      // undefined ⇒ @default(now()) DB-side (TIMESTAMP rule — never a
      // JS Date for columns compared against SQL now()).
      nextAttemptAt: opts.nextAttemptAt,
      claimedBy: opts.claimedBy ?? null,
      leaseUntil: opts.leaseUntil ?? null,
      fencingToken: opts.fencingToken ?? 0n,
    },
  });
}

async function insertSecret(deliveryId: string, plaintext: string) {
  const enc = encryptEmailSecret(plaintext, secretKeyring);
  return prisma.emailDeliverySecret.create({
    data: { deliveryId, ...enc },
  });
}

const leaseLive = (id: string) =>
  prisma.$executeRaw`UPDATE "EmailDelivery"
    SET "leaseUntil" = now() + interval '2 minutes' WHERE "id" = ${id}`;
const leaseExpired = (id: string) =>
  prisma.$executeRaw`UPDATE "EmailDelivery"
    SET "leaseUntil" = now() - interval '1 second' WHERE "id" = ${id}`;
const retryLater = (id: string) =>
  prisma.$executeRaw`UPDATE "EmailDelivery"
    SET "nextAttemptAt" = now() + interval '1 hour' WHERE "id" = ${id}`;

async function deliveryRow(id: string) {
  return prisma.emailDelivery.findUniqueOrThrow({ where: { id } });
}

async function attemptsOf(deliveryId: string) {
  return prisma.emailDeliveryAttempt.findMany({
    where: { deliveryId },
    orderBy: { attemptNo: "asc" },
  });
}

/** Provider wrapper that observes IN_FLIGHT rows during send(). */
class InspectingProvider implements EmailProvider {
  readonly name = "inspect";
  inFlightDuringSend = -1;
  calls = 0;
  async send(_input: SendEmailInput): Promise<SendEmailResult> {
    this.calls += 1;
    this.inFlightDuringSend = await prisma.emailDeliveryAttempt.count({
      where: { outcome: "IN_FLIGHT" },
    });
    return { ok: true, providerMessageId: "inspect-1" };
  }
}

// ---------------------------------------------------------------------------
// Claim protocol
// ---------------------------------------------------------------------------

describe("S3b email claim protocol", () => {
  it("two concurrent claims produce exactly one winner", async () => {
    const d = await insertDelivery();
    const [a, b] = await Promise.all([
      claimEmailDelivery(prisma, { deliveryId: d.id, workerId: "w-a" }),
      claimEmailDelivery(prisma, { deliveryId: d.id, workerId: "w-b" }),
    ]);
    const winners = [a, b].filter((c) => c !== null);
    expect(winners).toHaveLength(1);
    expect(winners[0]!.fencingToken).toBe(1n);
    expect(winners[0]!.attempts).toBe(1);
    expect(winners[0]!.status).toBe("SENDING");
    const row = await deliveryRow(d.id);
    expect(row.fencingToken).toBe(1n);
    expect(row.attempts).toBe(1);
  });

  it("expired lease is reclaimed with fencing + attempts advance", async () => {
    const d = await insertDelivery({
      status: "SENDING",
      claimedBy: "dead",
      fencingToken: 4n,
      attempts: 2,
    });
    await leaseExpired(d.id);
    const claim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w2",
    });
    expect(claim).not.toBeNull();
    expect(claim!.claimedBy).toBe("w2");
    expect(claim!.fencingToken).toBe(5n);
    expect(claim!.attempts).toBe(3);
  });

  it("live SENDING lease is never claimable", async () => {
    const d = await insertDelivery({ status: "SENDING", attempts: 1 });
    await leaseLive(d.id);
    expect(
      await claimEmailDelivery(prisma, { deliveryId: d.id, workerId: "w" })
    ).toBeNull();
    const candidates = await emailDeliveryCandidates(50);
    expect(candidates.map((c) => c.id)).not.toContain(d.id);
  });

  it("QUEUED with future nextAttemptAt is not eligible", async () => {
    const d = await insertDelivery();
    await retryLater(d.id);
    expect(
      await claimEmailDelivery(prisma, { deliveryId: d.id, workerId: "w" })
    ).toBeNull();
  });

  it("orderingKey enforces head-of-line; null keys are independent", async () => {
    const biz = await createBusiness();
    const head = await insertDelivery({
      businessId: biz.id,
      orderingKey: "ord-1",
    });
    const later = await insertDelivery({
      businessId: biz.id,
      orderingKey: "ord-1",
    });
    const independent = await insertDelivery({ businessId: biz.id });

    const candidates = await emailDeliveryCandidates(50);
    const ids = candidates.map((c) => c.id);
    expect(ids).toContain(head.id);
    expect(ids).not.toContain(later.id);
    expect(ids).toContain(independent.id);
    expect(
      await claimEmailDelivery(prisma, { deliveryId: later.id, workerId: "w" })
    ).toBeNull();

    // While head is live-SENDING it still blocks.
    await claimEmailDelivery(prisma, { deliveryId: head.id, workerId: "w" });
    expect(
      await claimEmailDelivery(prisma, { deliveryId: later.id, workerId: "w" })
    ).toBeNull();

    // Terminal head releases the group.
    await prisma.emailDelivery.update({
      where: { id: head.id },
      data: { status: "SUPPRESSED", terminalAt: new Date() },
    });
    expect(
      await claimEmailDelivery(prisma, { deliveryId: later.id, workerId: "w" })
    ).not.toBeNull();
  });

  it("attempts >= maxAttempts is never claimable; sweep fails it permanently", async () => {
    const d = await insertDelivery({ attempts: 5, maxAttempts: 5 });
    expect(
      await claimEmailDelivery(prisma, { deliveryId: d.id, workerId: "w" })
    ).toBeNull();
    const swept = await sweepExhaustedEmailDeliveries(100);
    expect(swept).toContain(d.id);
    expect((await deliveryRow(d.id)).status).toBe("FAILED_PERMANENT");
  });

  it("sweep does not touch live-leased SENDING deliveries", async () => {
    const d = await insertDelivery({
      status: "SENDING",
      attempts: 5,
      maxAttempts: 5,
      claimedBy: "w",
      fencingToken: 5n,
    });
    await leaseLive(d.id);
    const swept = await sweepExhaustedEmailDeliveries(100);
    expect(swept).not.toContain(d.id);
    expect((await deliveryRow(d.id)).status).toBe("SENDING");
  });

  it("release returns QUEUED with backoff, or FAILED_PERMANENT when exhausted", async () => {
    const d = await insertDelivery({ maxAttempts: 3 });
    const claim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w",
    });
    const rel = await releaseEmailClaim(prisma, claim!);
    expect(rel).toBe("RETRY");
    let row = await deliveryRow(d.id);
    expect(row.status).toBe("QUEUED");
    expect(row.claimedBy).toBeNull();
    expect(row.leaseUntil).toBeNull();
    const due = await prisma.$queryRaw<{ future: boolean }[]>`
      SELECT ("nextAttemptAt" > now()) AS future FROM "EmailDelivery"
      WHERE "id" = ${d.id}`;
    expect(due[0]!.future).toBe(true);

    // Second claim + release still retries (attempts=2 < 3).
    const c2 = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w",
    });
    // Force eligibility.
    await prisma.$executeRaw`UPDATE "EmailDelivery"
      SET "nextAttemptAt" = now() - interval '1 second' WHERE "id" = ${d.id}`;
    const c2b = c2 ?? await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w",
    });
    expect(c2b).not.toBeNull();
    expect(await releaseEmailClaim(prisma, c2b!)).toBe("RETRY");

    // Third (final) claim + release exhausts.
    await prisma.$executeRaw`UPDATE "EmailDelivery"
      SET "nextAttemptAt" = now() - interval '1 second' WHERE "id" = ${d.id}`;
    const c3 = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w",
    });
    expect(c3!.attempts).toBe(3);
    expect(await releaseEmailClaim(prisma, c3!)).toBe("FAILED");
    row = await deliveryRow(d.id);
    expect(row.status).toBe("FAILED_PERMANENT");
    expect(row.terminalAt).not.toBeNull();
  });

  it("release honors provider Retry-After as a floor, never earlier", async () => {
    const d = await insertDelivery();
    const claim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w",
    });
    await releaseEmailClaim(prisma, claim!, { minDelaySeconds: 600 });
    const rows = await prisma.$queryRaw<{ ok: boolean }[]>`
      SELECT ("nextAttemptAt" >= now() + interval '590 seconds') AS ok
      FROM "EmailDelivery" WHERE "id" = ${d.id}`;
    expect(rows[0]!.ok).toBe(true);
  });

  it("renew extends only a live lease held by the claim owner", async () => {
    const d = await insertDelivery();
    const claim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w",
      leaseMs: 5_000,
    });
    const renewed = await renewEmailLease(prisma, {
      deliveryId: d.id,
      workerId: "w",
      fencingToken: claim!.fencingToken,
      leaseMs: 60_000,
    });
    expect(renewed).not.toBeNull();
    expect(
      await renewEmailLease(prisma, {
        deliveryId: d.id,
        workerId: "other",
        fencingToken: claim!.fencingToken,
      })
    ).toBeNull();
    await leaseExpired(d.id);
    expect(
      await renewEmailLease(prisma, {
        deliveryId: d.id,
        workerId: "w",
        fencingToken: claim!.fencingToken,
      })
    ).toBeNull();
  });

  it("default lease is bounded (~60s)", () => {
    expect(EMAIL_DEFAULT_LEASE_MS).toBe(60_000);
  });
});

// ---------------------------------------------------------------------------
// Processing — happy path, attempt lifecycle, provider outcomes
// ---------------------------------------------------------------------------

describe("S3b email processing — attempt lifecycle", () => {
  it("IN_FLIGHT attempt is committed before the provider call", async () => {
    const biz = await createBusiness();
    const cust = await createVerifiedCustomer(biz.id);
    const d = await insertDelivery({
      businessId: biz.id,
      recipientCustomerId: cust.id,
      recipientEmail: cust.email!,
    });
    const claim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w",
    });
    const provider = new InspectingProvider();
    const result = await processEmailDelivery(claim!, provider, deps);
    expect(result.outcome).toBe("SENT");
    // During send() an IN_FLIGHT row already existed (committed in Op2).
    expect(provider.inFlightDuringSend).toBeGreaterThanOrEqual(1);

    const row = await deliveryRow(d.id);
    expect(row.status).toBe("SENT");
    expect(row.sentAt).not.toBeNull();
    expect(row.providerMessageId).toBe("inspect-1");
    const attempts = await attemptsOf(d.id);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]!.attemptNo).toBe(1);
    expect(attempts[0]!.outcome).toBe("SENT");
    expect(attempts[0]!.finishedAt).not.toBeNull();
  });

  it("provider receives the delivery idempotencyKey and rendered content", async () => {
    const d = await insertDelivery({
      templateData: { heading: "Hi", body: "There" },
    });
    const claim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w",
    });
    const provider = new FakeEmailProvider();
    await processEmailDelivery(claim!, provider, deps);
    expect(provider.sent).toHaveLength(1);
    const sent = provider.sent[0]!;
    expect(sent.idempotencyKey).toBe(d.idempotencyKey);
    expect(sent.subject).toBe("[ResolveX test] Hi");
    expect(sent.text).toContain("There");
    expect(sent.to).toBe(d.recipientEmail);
  });

  it("claim consumed without provider invocation leaves no attempt row", async () => {
    const d = await insertDelivery();
    const claim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w-crash",
    });
    expect(claim!.attempts).toBe(1);
    // Crash before Op2 — no attempt row, claim still held.
    expect(await attemptsOf(d.id)).toHaveLength(0);
    await leaseExpired(d.id);
    const reclaim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w-recovery",
    });
    expect(reclaim!.attempts).toBe(2);
    expect(reclaim!.fencingToken).toBe(2n);
  });

  it("abandoned IN_FLIGHT intent is preserved, never rewritten", async () => {
    const d = await insertDelivery();
    const claim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w1",
    });
    // Op2 commits, then crash before Op3/Op4.
    const prepared = await prisma.$transaction((tx) =>
      prepareEmailDeliveryTx(tx, claim!, deps)
    );
    expect(prepared.kind).toBe("PREPARED");
    await leaseExpired(d.id);

    const reclaim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w2",
    });
    const provider = new FakeEmailProvider();
    const result = await processEmailDelivery(reclaim!, provider, deps);
    expect(result.outcome).toBe("SENT");
    expect(provider.sent).toHaveLength(1);

    const attempts = await attemptsOf(d.id);
    expect(attempts).toHaveLength(2);
    expect(attempts[0]!.attemptNo).toBe(1);
    expect(attempts[0]!.outcome).toBe("IN_FLIGHT"); // abandoned intent kept
    expect(attempts[0]!.finishedAt).toBeNull();
    expect(attempts[1]!.attemptNo).toBe(2);
    expect(attempts[1]!.outcome).toBe("SENT");
  });

  it("provider-accepted/finalization-lost crash ⇒ at-least-once duplicate", async () => {
    const d = await insertDelivery();
    const claim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w1",
    });
    // Op2 + Op3 succeed; crash before Op4 (finalize never runs).
    await prisma.$transaction((tx) =>
      prepareEmailDeliveryTx(tx, claim!, deps)
    );
    const provider = new FakeEmailProvider();
    await provider.send({
      to: d.recipientEmail,
      subject: "s",
      text: "t",
      idempotencyKey: d.idempotencyKey,
    });
    await leaseExpired(d.id);

    // Reclaim + full reprocess — provider sees the same idempotency key
    // and identical payload; a duplicate send is the documented cost.
    const reclaim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w2",
    });
    const provider2 = new FakeEmailProvider();
    const result = await processEmailDelivery(reclaim!, provider2, deps);
    expect(result.outcome).toBe("SENT");
    expect(provider2.sent).toHaveLength(1);
    expect(provider2.sent[0]!.idempotencyKey).toBe(d.idempotencyKey);

    const attempts = await attemptsOf(d.id);
    expect(attempts.map((a) => a.outcome).sort()).toEqual([
      "IN_FLIGHT",
      "SENT",
    ]);
    expect((await deliveryRow(d.id)).status).toBe("SENT");
  });

  it("PERMANENT provider failure ⇒ FAILED_PERMANENT + attempt PERMANENT", async () => {
    const d = await insertDelivery();
    const claim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w",
    });
    const provider = new FakeEmailProvider().enqueue({
      kind: "failure",
      errorClass: "PERMANENT",
      statusCode: 422,
      safeMessage: "provider rejected",
    });
    const result = await processEmailDelivery(claim!, provider, deps);
    expect(result.outcome).toBe("FAILED_PERMANENT");
    const row = await deliveryRow(d.id);
    expect(row.status).toBe("FAILED_PERMANENT");
    expect(row.terminalAt).not.toBeNull();
    expect(row.lastErrorClass).toBe("PROVIDER_PERMANENT");
    const attempts = await attemptsOf(d.id);
    expect(attempts[0]!.outcome).toBe("PERMANENT");
    expect(attempts[0]!.providerStatusCode).toBe(422);
  });

  it("RETRYABLE provider failure ⇒ QUEUED + backoff + attempt RETRYABLE", async () => {
    const d = await insertDelivery();
    const claim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w",
    });
    const provider = new FakeEmailProvider().enqueue({
      kind: "failure",
      errorClass: "RETRYABLE",
      statusCode: 500,
    });
    const result = await processEmailDelivery(claim!, provider, deps);
    expect(result.outcome).toBe("RETRY");
    const row = await deliveryRow(d.id);
    expect(row.status).toBe("QUEUED");
    expect(row.claimedBy).toBeNull();
    expect(row.leaseUntil).toBeNull();
    const due = await prisma.$queryRaw<{ future: boolean }[]>`
      SELECT ("nextAttemptAt" > now()) AS future FROM "EmailDelivery"
      WHERE "id" = ${d.id}`;
    expect(due[0]!.future).toBe(true);
    const attempts = await attemptsOf(d.id);
    expect(attempts[0]!.outcome).toBe("RETRYABLE");
    expect(attempts[0]!.errorClass).toBe("PROVIDER_RETRYABLE");
  });

  it("TIMEOUT maps to QUEUED retry with RETRYABLE attempt outcome", async () => {
    const d = await insertDelivery();
    const claim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w",
    });
    const provider = new FakeEmailProvider().enqueue({
      kind: "failure",
      errorClass: "TIMEOUT",
    });
    const result = await processEmailDelivery(claim!, provider, deps);
    expect(result.outcome).toBe("RETRY");
    expect((await deliveryRow(d.id)).status).toBe("QUEUED");
    const attempts = await attemptsOf(d.id);
    expect(attempts[0]!.outcome).toBe("RETRYABLE");
    expect(attempts[0]!.errorClass).toBe("PROVIDER_TIMEOUT");
  });

  it("THROTTLED honors Retry-After as nextAttemptAt floor", async () => {
    const d = await insertDelivery();
    const claim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w",
    });
    const provider = new FakeEmailProvider().enqueue({
      kind: "failure",
      errorClass: "THROTTLED",
      statusCode: 429,
      retryAfterSeconds: 300,
    });
    const result = await processEmailDelivery(claim!, provider, deps);
    expect(result.outcome).toBe("RETRY");
    const rows = await prisma.$queryRaw<{ ok: boolean }[]>`
      SELECT ("nextAttemptAt" >= now() + interval '290 seconds') AS ok
      FROM "EmailDelivery" WHERE "id" = ${d.id}`;
    expect(rows[0]!.ok).toBe(true);
    const attempts = await attemptsOf(d.id);
    expect(attempts[0]!.outcome).toBe("THROTTLED");
    expect(attempts[0]!.errorClass).toBe("PROVIDER_THROTTLED");
  });

  it("retryable failure on the final allowed claim terminates FAILED_PERMANENT", async () => {
    const d = await insertDelivery({ maxAttempts: 1 });
    const claim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w",
    });
    expect(claim!.attempts).toBe(1);
    const provider = new FakeEmailProvider().enqueue({
      kind: "failure",
      errorClass: "RETRYABLE",
    });
    await processEmailDelivery(claim!, provider, deps);
    const row = await deliveryRow(d.id);
    expect(row.status).toBe("FAILED_PERMANENT");
    expect(row.terminalAt).not.toBeNull();
  });

  it("deterministic template failure ⇒ FAILED_PERMANENT, no attempt row", async () => {
    const d = await insertDelivery({ templateId: "does-not-exist" });
    const claim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w",
    });
    const provider = new FakeEmailProvider();
    const result = await processEmailDelivery(claim!, provider, deps);
    expect(result.outcome).toBe("FAILED_PERMANENT");
    expect(provider.sent).toHaveLength(0);
    expect(await attemptsOf(d.id)).toHaveLength(0);
    expect((await deliveryRow(d.id)).status).toBe("FAILED_PERMANENT");
  });
});

// ---------------------------------------------------------------------------
// Fencing / stale workers / duplicate finalize
// ---------------------------------------------------------------------------

describe("S3b email fencing", () => {
  it("stale worker cannot prepare or finalize after losing the claim", async () => {
    const d = await insertDelivery();
    const stale = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w-stale",
    });
    await leaseExpired(d.id);
    const fresh = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w-fresh",
    });
    expect(fresh!.fencingToken).toBe(2n);

    // Stale worker's whole pipeline is a no-op.
    const provider = new FakeEmailProvider();
    const result = await processEmailDelivery(stale!, provider, deps);
    expect(result.outcome).toBe("LOST_OWNERSHIP");
    expect(provider.sent).toHaveLength(0);

    // Stale finalize tx throws ClaimLost.
    await expect(
      prisma.$transaction((tx) =>
        finalizeEmailDeliveryTx(tx, stale!, {
          deliveryStatus: "SENT",
          attemptOutcome: "SENT",
          providerMessageId: "x",
        })
      )
    ).rejects.toThrow(DeliveryClaimLostError);
  });

  it("duplicate finalization is a fenced no-op", async () => {
    const d = await insertDelivery();
    const claim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w",
    });
    await prisma.$transaction((tx) =>
      prepareEmailDeliveryTx(tx, claim!, deps)
    );
    const outcome = {
      deliveryStatus: "SENT" as const,
      attemptOutcome: "SENT" as const,
      providerMessageId: "m1",
    };
    const first = await prisma.$transaction((tx) =>
      finalizeEmailDeliveryTx(tx, claim!, outcome)
    );
    expect(first.kind).toBe("FINALIZED");

    const second = await prisma.$transaction((tx) =>
      finalizeEmailDeliveryTx(tx, claim!, {
        ...outcome,
        providerMessageId: "m2",
      })
    );
    expect(second.kind).toBe("DUPLICATE_FINALIZE");
    const row = await deliveryRow(d.id);
    expect(row.status).toBe("SENT");
    expect(row.providerMessageId).toBe("m1"); // first finalize stands
  });

  it("finalization after lease expiry but before reclaim still commits", async () => {
    const d = await insertDelivery();
    const claim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w",
    });
    await prisma.$transaction((tx) =>
      prepareEmailDeliveryTx(tx, claim!, deps)
    );
    // Lease expires; no reclaim has happened — fencing token still owns.
    await leaseExpired(d.id);
    const fin = await prisma.$transaction((tx) =>
      finalizeEmailDeliveryTx(tx, claim!, {
        deliveryStatus: "SENT",
        attemptOutcome: "SENT",
        providerMessageId: "m-expired-lease",
      })
    );
    expect(fin.kind).toBe("FINALIZED");
    expect((await deliveryRow(d.id)).status).toBe("SENT");
  });
});

// ---------------------------------------------------------------------------
// Send gates (contract order)
// ---------------------------------------------------------------------------

describe("S3b email send gates", () => {
  it("inactive business ⇒ SUPPRESSED, no attempt, no provider call", async () => {
    const biz = await createBusiness({ isActive: false });
    const d = await insertDelivery({ businessId: biz.id });
    const claim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w",
    });
    const provider = new FakeEmailProvider();
    const result = await processEmailDelivery(claim!, provider, deps);
    expect(result.outcome).toBe("SUPPRESSED");
    expect(provider.sent).toHaveLength(0);
    expect(await attemptsOf(d.id)).toHaveLength(0);
    const row = await deliveryRow(d.id);
    expect(row.status).toBe("SUPPRESSED");
    expect(row.terminalAt).not.toBeNull();
    expect(row.lastErrorClass).toBe("BUSINESS_INACTIVE");
  });

  it("unverified customer recipient ⇒ SUPPRESSED", async () => {
    const biz = await createBusiness();
    const cust = await prisma.customer.create({
      data: {
        businessId: biz.id,
        name: `Unverified ${suffix()}`,
        email: `unv-${suffix()}@example.test`,
      },
    });
    const d = await insertDelivery({
      businessId: biz.id,
      recipientCustomerId: cust.id,
      recipientEmail: cust.email!,
    });
    const claim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w",
    });
    const provider = new FakeEmailProvider();
    const result = await processEmailDelivery(claim!, provider, deps);
    expect(result.outcome).toBe("SUPPRESSED");
    expect(provider.sent).toHaveLength(0);
    expect((await deliveryRow(d.id)).lastErrorClass).toBe(
      "RECIPIENT_UNVERIFIED"
    );
  });

  it("verified customer recipient passes the verification gate", async () => {
    const biz = await createBusiness();
    const cust = await createVerifiedCustomer(biz.id);
    const d = await insertDelivery({
      businessId: biz.id,
      recipientCustomerId: cust.id,
      recipientEmail: cust.email!,
    });
    const claim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w",
    });
    const result = await processEmailDelivery(
      claim!,
      new FakeEmailProvider(),
      deps
    );
    expect(result.outcome).toBe("SENT");
  });

  it("recipient email mismatch with verified email ⇒ SUPPRESSED", async () => {
    const biz = await createBusiness();
    const cust = await createVerifiedCustomer(biz.id);
    const d = await insertDelivery({
      businessId: biz.id,
      recipientCustomerId: cust.id,
      recipientEmail: `other-${suffix()}@example.test`,
    });
    const claim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w",
    });
    const result = await processEmailDelivery(
      claim!,
      new FakeEmailProvider(),
      deps
    );
    expect(result.outcome).toBe("SUPPRESSED");
  });

  it("suppression hit suppresses NON_ESSENTIAL kinds only", async () => {
    const biz = await createBusiness();
    const email = `supp-${suffix()}@example.test`;
    const hash = currentSuppressionHash(email, hashKeyring);
    const sup = await prisma.emailSuppression.create({
      data: { emailHash: hash, reason: "BOUNCE" },
    });
    suppressionIds.push(sup.id);

    const nonEssential = await insertDelivery({
      businessId: biz.id,
      kind: "CUSTOMER_TICKET_RESOLVED",
      recipientEmail: email,
    });
    const claim1 = await claimEmailDelivery(prisma, {
      deliveryId: nonEssential.id,
      workerId: "w",
    });
    const provider = new FakeEmailProvider();
    const r1 = await processEmailDelivery(claim1!, provider, deps);
    expect(r1.outcome).toBe("SUPPRESSED");
    expect(provider.sent).toHaveLength(0);
    expect((await deliveryRow(nonEssential.id)).lastErrorClass).toBe(
      "SUPPRESSED_LIST"
    );

    // Essential kind bypasses suppression (still subject to other gates).
    const essential = await insertDelivery({
      businessId: biz.id,
      kind: "PASSWORD_RESET",
      recipientEmail: email,
    });
    const claim2 = await claimEmailDelivery(prisma, {
      deliveryId: essential.id,
      workerId: "w",
    });
    const r2 = await processEmailDelivery(claim2!, provider, deps);
    expect(r2.outcome).toBe("SENT");
    expect(provider.sent).toHaveLength(1);
  });

  it("suppression hash written under an old key version still matches", async () => {
    const biz = await createBusiness();
    const email = `oldkey-${suffix()}@example.test`;
    // Simulate a hash stored under a rotated-out version: build a
    // keyring variant whose "old" key differs, hash with it, store.
    const { randomBytes } = await import("node:crypto");
    const oldKey = randomBytes(32).toString("base64");
    const oldRing = parseEmailHashKeyring(`old=${oldKey}`, "old");
    const storedHash = suppressionLookupHashes(email, oldRing)[0]!;
    const sup = await prisma.emailSuppression.create({
      data: { emailHash: storedHash, reason: "COMPLAINT" },
    });
    suppressionIds.push(sup.id);
    // Current keyring does NOT contain the old key → lookup misses.
    // This documents the requirement: old versions must remain in
    // EMAIL_HASH_KEYS. Re-parse a ring containing both versions.
    const dual = parseEmailHashKeyring(
      `old=${oldKey},${process.env.EMAIL_HASH_KEYS!}`, // "h1=<b64>" incl. padding
      "h1"
    );
    const d = await insertDelivery({
      businessId: biz.id,
      kind: "STAFF_ASSIGNMENT",
      recipientEmail: email,
    });
    const claim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w",
    });
    const result = await processEmailDelivery(claim!, new FakeEmailProvider(), {
      ...deps,
      hashKeyring: dual,
    });
    expect(result.outcome).toBe("SUPPRESSED");
  });

  it("CUSTOMER_ACCESS_LINK with revoked token ⇒ SUPPRESSED", async () => {
    const biz = await createBusiness();
    const cust = await createVerifiedCustomer(biz.id);
    const ticket = await createTicket(biz.id, cust.id);
    const rawToken = generateToken();
    await prisma.customerAccessToken.create({
      data: {
        businessId: biz.id,
        ticketId: ticket.id,
        customerId: cust.id,
        tokenHash: hashToken(rawToken),
        status: "REVOKED",
        expiresAt: new Date(Date.now() + 3600_000),
        source: "STAFF_ISSUED",
      },
    });
    const d = await insertDelivery({
      businessId: biz.id,
      kind: "CUSTOMER_ACCESS_LINK",
      recipientCustomerId: cust.id,
      recipientEmail: cust.email!,
      templateId: "test-fixture-access-link",
    });
    await insertSecret(d.id, rawToken);
    const claim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w",
    });
    const provider = new FakeEmailProvider();
    const result = await processEmailDelivery(claim!, provider, deps);
    expect(result.outcome).toBe("SUPPRESSED");
    expect(provider.sent).toHaveLength(0);
    expect((await deliveryRow(d.id)).lastErrorClass).toBe(
      "ACCESS_TOKEN_INVALID"
    );
  });

  it("CUSTOMER_ACCESS_LINK with active unexpired token sends with secret", async () => {
    const biz = await createBusiness();
    const cust = await createVerifiedCustomer(biz.id);
    const ticket = await createTicket(biz.id, cust.id);
    const rawToken = generateToken();
    await prisma.customerAccessToken.create({
      data: {
        businessId: biz.id,
        ticketId: ticket.id,
        customerId: cust.id,
        tokenHash: hashToken(rawToken),
        status: "ACTIVE",
        expiresAt: new Date(Date.now() + 3600_000),
        source: "STAFF_ISSUED",
      },
    });
    const d = await insertDelivery({
      businessId: biz.id,
      kind: "CUSTOMER_ACCESS_LINK",
      recipientCustomerId: cust.id,
      recipientEmail: cust.email!,
      templateId: "test-fixture-access-link",
    });
    await insertSecret(d.id, rawToken);
    const claim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w",
    });
    const provider = new FakeEmailProvider();
    const result = await processEmailDelivery(claim!, provider, deps);
    expect(result.outcome).toBe("SENT");
    expect(provider.sent).toHaveLength(1);
    // Decrypted secret reached the renderer — link contains the token.
    expect(provider.sent[0]!.text).toContain(rawToken);
  });

  it("gate order: inactive business suppresses before recipient check", async () => {
    const biz = await createBusiness({ isActive: false });
    // Unverified customer AND inactive business — business gate wins.
    const cust = await prisma.customer.create({
      data: {
        businessId: biz.id,
        name: `C ${suffix()}`,
        email: `c-${suffix()}@example.test`,
      },
    });
    const d = await insertDelivery({
      businessId: biz.id,
      recipientCustomerId: cust.id,
      recipientEmail: cust.email!,
    });
    const claim = await claimEmailDelivery(prisma, {
      deliveryId: d.id,
      workerId: "w",
    });
    await processEmailDelivery(claim!, new FakeEmailProvider(), deps);
    expect((await deliveryRow(d.id)).lastErrorClass).toBe(
      "BUSINESS_INACTIVE"
    );
  });
});
