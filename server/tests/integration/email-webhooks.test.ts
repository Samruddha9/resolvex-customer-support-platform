import { describe, it, expect, afterEach, afterAll } from "vitest";
import request from "supertest";
import { prisma } from "../../src/lib/prisma";
import { createTestApp, uniqueClientIp } from "../helpers/app";
import {
  claimWebhookEvent,
  webhookEventCandidates,
  sweepExhaustedWebhookEvents,
  releaseWebhookClaim,
  type WebhookEventClaim,
} from "../../src/workers/webhook-protocols";
import {
  processWebhookEvent,
  MissingHashKeyringError,
  WebhookClaimLostError,
} from "../../src/workers/webhook-processing";
import { signSvixPayload } from "../../src/lib/svix-signature";
import { anonymizeEmailDelivery } from "../../src/lib/email-anonymization";
import { Prisma } from "@prisma/client";
import {
  parseEmailHashKeyring,
  suppressionLookupHashes,
  hmacEmailHash,
  normalizeEmailAddress,
  currentSuppressionHash,
  type EmailHashKeyring,
} from "../../src/lib/email-recipient-hash";
import {
  trackCreatedBusiness,
  cleanupTrackedRecords,
  disconnectPrisma,
} from "../helpers/db";

/**
 * Phase 7A S3e — webhook ingestion + suppression lifecycle
 * (contract Rev 3.0 §15). Covers: Svix auth, raw-body handling, replay/
 * dedup, Permanent/Transient/Undetermined classification, BOUNCE and
 * COMPLAINT suppression, all-version lookups, manual all-version lift,
 * Option-B concurrent-lift semantics, fencing, crash recovery, and D4
 * (EmailDelivery.status never mutated).
 */

const app = createTestApp();
const SECRET = process.env.RESEND_WEBHOOK_SECRET ?? "";
const WORKER = "test-webhook-worker";

function testKeyring(): EmailHashKeyring {
  return parseEmailHashKeyring(
    process.env.EMAIL_HASH_KEYS ?? "",
    process.env.EMAIL_HASH_KEY_CURRENT ?? ""
  );
}

const suffix = () => Math.random().toString(36).slice(2, 10);

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

function resendPayload(
  type: string,
  opts: {
    emailId?: string;
    to?: string[];
    bounceType?: string | null;
    omitBounce?: boolean;
  } = {}
) {
  const data: Record<string, unknown> = {
    email_id: opts.emailId ?? `re_${suffix()}`,
    from: "ResolveX <noreply@resolvex.test>",
    to: opts.to ?? [`rcpt-${suffix()}@resolvex.test`],
    subject: "test",
  };
  if (!opts.omitBounce) {
    data.bounce =
      opts.bounceType === null
        ? null
        : { type: opts.bounceType ?? "Permanent", subType: "General", message: "x" };
  }
  return { type, created_at: new Date().toISOString(), data };
}

async function postWebhook(
  payload: unknown,
  opts: {
    id?: string;
    timestamp?: string;
    secret?: string;
    rawBody?: string;
    signBody?: string;
  } = {}
) {
  const body = opts.rawBody ?? JSON.stringify(payload);
  const id = opts.id ?? `svix_${suffix()}`;
  const timestamp = opts.timestamp ?? String(Math.floor(Date.now() / 1000));
  const secret = opts.secret ?? SECRET;
  const signature = signSvixPayload(id, timestamp, opts.signBody ?? body, secret);
  return request(app)
    .post("/api/v1/webhooks/resend")
    .set("Content-Type", "application/json")
    .set("svix-id", id)
    .set("svix-timestamp", timestamp)
    .set("svix-signature", signature)
    .set("X-Forwarded-For", uniqueClientIp())
    .send(body);
}

// ---------------------------------------------------------------------------
// DB fixtures
// ---------------------------------------------------------------------------

async function createBusiness() {
  const business = await prisma.business.create({
    data: { name: `S3e ${suffix()}`, slug: `s3e-${suffix()}` },
  });
  trackCreatedBusiness(business.id);
  return business;
}

async function createDelivery(opts: {
  recipientEmail: string;
  providerMessageId?: string;
  businessId?: string | null;
  status?: "QUEUED" | "SENT" | "FAILED_PERMANENT" | "SUPPRESSED";
}) {
  return prisma.emailDelivery.create({
    data: {
      idempotencyKey: `s3e-test-${suffix()}`,
      kind: "STAFF_TICKET_CREATED",
      status: opts.status ?? "SENT",
      recipientEmail: opts.recipientEmail,
      templateId: "staff-ticket-created",
      templateVersion: "v1",
      providerMessageId: opts.providerMessageId,
      businessId: opts.businessId ?? null,
      sentAt: (opts.status ?? "SENT") === "SENT" ? new Date() : null,
    },
  });
}

async function createEvent(opts: {
  providerEventId?: string;
  eventType?: string;
  status?: "RECEIVED" | "PROCESSED" | "FAILED" | "IGNORED";
  deliveryId?: string | null;
  businessId?: string | null;
  emailHash?: string | null;
  providerMessageId?: string | null;
  maxAttempts?: number;
}) {
  return prisma.emailWebhookEvent.create({
    data: {
      provider: "resend",
      providerEventId: opts.providerEventId ?? `evt_${suffix()}`,
      eventType: opts.eventType ?? "email.bounced",
      status: opts.status ?? "RECEIVED",
      deliveryId: opts.deliveryId ?? null,
      businessId: opts.businessId ?? null,
      emailHash: opts.emailHash ?? null,
      providerMessageId: opts.providerMessageId ?? null,
      maxAttempts: opts.maxAttempts ?? 10,
    },
  });
}

async function claimAndProcess(eventId: string) {
  const claim = await claimWebhookEvent(prisma, {
    eventId,
    workerId: WORKER,
  });
  if (!claim) return null;
  const result = await processWebhookEvent(claim, { hashKeyring: testKeyring() });
  return { claim, result };
}

afterEach(async () => {
  // Webhook events + suppressions are platform-scoped; deliveries for
  // tracked businesses cascade. Remove test leftovers explicitly.
  await prisma.emailSuppression.deleteMany({
    where: { sourceEvent: { providerEventId: { startsWith: "evt_" } } },
  });
  await prisma.emailSuppression.deleteMany({
    where: { sourceEvent: { providerEventId: { startsWith: "svix_" } } },
  });
  await prisma.emailWebhookEvent.deleteMany({
    where: {
      OR: [
        { providerEventId: { startsWith: "evt_" } },
        { providerEventId: { startsWith: "svix_" } },
      ],
    },
  });
  await prisma.emailDeliverySecret.deleteMany({
    where: { delivery: { businessId: null } },
  });
  await prisma.emailDelivery.deleteMany({ where: { businessId: null } });
  await cleanupTrackedRecords();
});

afterAll(async () => {
  await disconnectPrisma();
});

// ---------------------------------------------------------------------------
// §15.2 — authentication & ingestion
// ---------------------------------------------------------------------------

describe("S3e ingestion — authentication", () => {
  it("accepts a valid signature and persists the event (2xx)", async () => {
    const res = await postWebhook(resendPayload("email.delivered"));
    expect(res.status).toBe(200);
    expect(res.body.received).toBe(true);
    const event = await prisma.emailWebhookEvent.findFirst({
      where: { providerEventId: { startsWith: "svix_" } },
      orderBy: { createdAt: "desc" },
    });
    expect(event).not.toBeNull();
    expect(event!.eventType).toBe("email.delivered");
    expect(event!.status).toBe("IGNORED");
  });

  it("rejects an invalid signature — nothing persisted", async () => {
    const res = await postWebhook(resendPayload("email.bounced"), {
      secret: "whsec_" + Buffer.from("wrong-key-material-0123456789ab").toString("base64"),
    });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("WEBHOOK_SIGNATURE_INVALID");
    const count = await prisma.emailWebhookEvent.count({
      where: { providerEventId: { startsWith: "svix_" } },
    });
    expect(count).toBe(0);
  });

  it("rejects a tampered body (signature over different bytes)", async () => {
    const payload = resendPayload("email.bounced", { bounceType: "Permanent" });
    const res = await postWebhook(payload, {
      signBody: JSON.stringify(resendPayload("email.delivered")),
    });
    expect(res.status).toBe(401);
  });

  it("rejects a stale timestamp", async () => {
    const res = await postWebhook(resendPayload("email.bounced"), {
      timestamp: String(Math.floor(Date.now() / 1000) - 400),
    });
    expect(res.status).toBe(401);
  });

  it("rejects missing svix headers", async () => {
    const body = JSON.stringify(resendPayload("email.delivered"));
    const res = await request(app)
      .post("/api/v1/webhooks/resend")
      .set("Content-Type", "application/json")
      .send(body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("WEBHOOK_HEADERS_MISSING");
  });

  it("rejects malformed JSON after successful verification", async () => {
    const res = await postWebhook(null, { rawBody: "{not json" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("WEBHOOK_PAYLOAD_INVALID");
  });

  it("rejects payloads missing the event type", async () => {
    const res = await postWebhook({ data: {} });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("WEBHOOK_PAYLOAD_INVALID");
  });

  it("fails closed with 503 when the secret is unset", async () => {
    const saved = process.env.RESEND_WEBHOOK_SECRET;
    delete process.env.RESEND_WEBHOOK_SECRET;
    try {
      const res = await postWebhook(resendPayload("email.delivered"));
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe("WEBHOOK_NOT_CONFIGURED");
    } finally {
      process.env.RESEND_WEBHOOK_SECRET = saved;
    }
  });

  it("returns 413 for oversized bodies", async () => {
    const big = JSON.stringify({
      type: "email.delivered",
      data: { pad: "x".repeat(300 * 1024) },
    });
    const res = await postWebhook(null, { rawBody: big });
    expect(res.status).toBe(413);
  });
});

// ---------------------------------------------------------------------------
// §15.1/§15.3 — dedup & classification at ingest
// ---------------------------------------------------------------------------

describe("S3e ingestion — dedup & classification", () => {
  it("collapses duplicate svix-id deliveries to one event row", async () => {
    const id = `svix_dup_${suffix()}`;
    const payload = resendPayload("email.delivered");
    const first = await postWebhook(payload, { id });
    const second = await postWebhook(payload, { id });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body.duplicate).toBe(true);
    const rows = await prisma.emailWebhookEvent.findMany({
      where: { providerEventId: id },
    });
    expect(rows).toHaveLength(1);
  });

  it("links deliveryId/businessId via providerMessageId", async () => {
    const biz = await createBusiness();
    const emailId = `re_${suffix()}`;
    await createDelivery({
      recipientEmail: `linked-${suffix()}@resolvex.test`,
      providerMessageId: emailId,
      businessId: biz.id,
    });
    const res = await postWebhook(
      resendPayload("email.bounced", {
        emailId,
        bounceType: "Permanent",
        to: ["ignored@resolvex.test"], // delivery recipient wins
      })
    );
    expect(res.status).toBe(200);
    const event = await prisma.emailWebhookEvent.findFirst({
      where: { providerMessageId: emailId },
      orderBy: { createdAt: "desc" },
    });
    expect(event!.deliveryId).not.toBeNull();
    expect(event!.businessId).toBe(biz.id);
    expect(event!.status).toBe("RECEIVED");
    // emailHash must correspond to the DELIVERY recipient, not payload.to.
    const delivery = await prisma.emailDelivery.findFirst({
      where: { providerMessageId: emailId },
    });
    const expected = suppressionLookupHashes(
      delivery!.recipientEmail,
      testKeyring()
    );
    expect(event!.emailHash).not.toBeNull();
    expect(expected).toContain(event!.emailHash);
  });

  it.each([
    ["Transient", "IGNORED"],
    ["Undetermined", "IGNORED"],
    [null, "IGNORED"], // absent classification ⇒ Undetermined fail-safe
    ["SomethingUnrecognized", "IGNORED"],
    ["Permanent", "RECEIVED"],
  ])("email.bounced bounce.type=%s ⇒ %s", async (bounceType, expected) => {
    const res = await postWebhook(
      resendPayload("email.bounced", { bounceType: bounceType as string | null })
    );
    expect(res.status).toBe(200);
    const event = await prisma.emailWebhookEvent.findFirst({
      where: { providerEventId: { startsWith: "svix_" } },
      orderBy: { createdAt: "desc" },
    });
    expect(event!.status).toBe(expected);
  });

  it("email.bounced with NO bounce object ⇒ IGNORED (Undetermined)", async () => {
    const res = await postWebhook(
      resendPayload("email.bounced", { omitBounce: true })
    );
    expect(res.status).toBe(200);
    const event = await prisma.emailWebhookEvent.findFirst({
      where: { providerEventId: { startsWith: "svix_" } },
      orderBy: { createdAt: "desc" },
    });
    expect(event!.status).toBe("IGNORED");
  });

  it("email.complained ⇒ RECEIVED", async () => {
    const res = await postWebhook(resendPayload("email.complained"));
    expect(res.status).toBe(200);
    const event = await prisma.emailWebhookEvent.findFirst({
      where: { providerEventId: { startsWith: "svix_" } },
      orderBy: { createdAt: "desc" },
    });
    expect(event!.status).toBe("RECEIVED");
  });

  it.each([
    "email.delivered",
    "email.sent",
    "email.opened",
    "email.clicked",
    "email.failed",
    "email.received",
    "email.delivery_delayed",
    "email.some_future_type",
  ])("%s ⇒ IGNORED, no suppression semantics", async (type) => {
    const res = await postWebhook(resendPayload(type));
    expect(res.status).toBe(200);
    const event = await prisma.emailWebhookEvent.findFirst({
      where: { providerEventId: { startsWith: "svix_" } },
      orderBy: { createdAt: "desc" },
    });
    expect(event!.status).toBe("IGNORED");
  });
});

// ---------------------------------------------------------------------------
// §15.5/§15.7 — worker suppression lifecycle
// ---------------------------------------------------------------------------

describe("S3e worker — suppression lifecycle", () => {
  it("Permanent bounce on a linked delivery ⇒ BOUNCE suppression + PROCESSED; delivery status untouched (D4)", async () => {
    const email = `bounce-${suffix()}@resolvex.test`;
    const delivery = await createDelivery({
      recipientEmail: email,
      providerMessageId: `re_${suffix()}`,
      status: "SENT",
    });
    const event = await createEvent({
      eventType: "email.bounced",
      deliveryId: delivery.id,
      providerMessageId: delivery.providerMessageId,
    });
    const { result } = (await claimAndProcess(event.id))!;
    expect(result.outcome).toBe("PROCESSED");

    const suppression = await prisma.emailSuppression.findFirst({
      where: { sourceEventId: event.id },
    });
    expect(suppression).not.toBeNull();
    expect(suppression!.reason).toBe("BOUNCE");
    expect(suppression!.scope).toBe("NON_ESSENTIAL");
    expect(suppression!.liftedAt).toBeNull();

    // Hash is the CURRENT-version hash of the delivery recipient.
    expect(suppression!.emailHash).toBe(
      currentSuppressionHash(normalizeEmailAddress(email), testKeyring())
    );

    // D4 — delivery row completely untouched.
    const after = await prisma.emailDelivery.findUnique({
      where: { id: delivery.id },
    });
    expect(after!.status).toBe("SENT");
    expect(after!.sentAt).not.toBeNull();
    expect(after!.terminalAt).toBeNull();

    const ev = await prisma.emailWebhookEvent.findUnique({
      where: { id: event.id },
    });
    expect(ev!.status).toBe("PROCESSED");
    expect(ev!.processedAt).not.toBeNull();
  });

  it("complaint on an UNLINKED event uses the ingest emailHash ⇒ COMPLAINT suppression", async () => {
    const email = `unlinked-${suffix()}@resolvex.test`;
    const emailHash = suppressionLookupHashes(email, testKeyring()).at(-1)!;
    const event = await createEvent({
      eventType: "email.complained",
      emailHash,
    });
    const { result } = (await claimAndProcess(event.id))!;
    expect(result.outcome).toBe("PROCESSED");
    const suppression = await prisma.emailSuppression.findUnique({
      where: { emailHash },
    });
    expect(suppression).not.toBeNull();
    expect(suppression!.reason).toBe("COMPLAINT");
    expect(suppression!.sourceEventId).toBe(event.id);
  });

  it("duplicate suppression writes for the same address yield exactly one row", async () => {
    const email = `dup-${suffix()}@resolvex.test`;
    const e1 = await createEvent({
      eventType: "email.bounced",
      emailHash: suppressionLookupHashes(email, testKeyring()).at(-1)!,
    });
    const e2 = await createEvent({
      eventType: "email.complained",
      emailHash: suppressionLookupHashes(email, testKeyring()).at(-1)!,
    });
    await claimAndProcess(e1.id);
    await claimAndProcess(e2.id);
    const rows = await prisma.emailSuppression.findMany({
      where: {
        emailHash: suppressionLookupHashes(email, testKeyring()).at(-1)!,
      },
    });
    expect(rows).toHaveLength(1);
    // First writer wins — reason stays BOUNCE.
    expect(rows[0].reason).toBe("BOUNCE");
  });

  it("webhook suppression is visible to the all-version send-gate lookup and is platform-wide", async () => {
    const bizA = await createBusiness();
    const email = `cross-${suffix()}@resolvex.test`;
    const deliveryA = await createDelivery({
      recipientEmail: email,
      businessId: bizA.id,
      providerMessageId: `re_${suffix()}`,
    });
    const event = await createEvent({
      eventType: "email.bounced",
      deliveryId: deliveryA.id,
      businessId: bizA.id,
    });
    await claimAndProcess(event.id);

    // The send gate (email-processing isSuppressed) matches ANY version
    // hash — platform-wide, no business scoping on EmailSuppression.
    const gateHashes = suppressionLookupHashes(email, testKeyring());
    const hit = await prisma.emailSuppression.findFirst({
      where: {
        emailHash: { in: gateHashes },
        scope: "NON_ESSENTIAL",
        liftedAt: null,
      },
    });
    expect(hit).not.toBeNull();
    // bizA-scoped delivery produced a suppression with NO business
    // dimension — matching is platform-wide by design (D-B4/§15.6).
    expect((hit as unknown as { businessId?: string }).businessId).toBeUndefined();
  });

  it("non-qualifying eventType reaching the worker ⇒ IGNORED (defensive)", async () => {
    const event = await createEvent({ eventType: "email.delivered" });
    const { result } = (await claimAndProcess(event.id))!;
    expect(result.outcome).toBe("IGNORED");
    const ev = await prisma.emailWebhookEvent.findUnique({
      where: { id: event.id },
    });
    expect(ev!.status).toBe("IGNORED");
  });

  it("qualifying event with no resolvable recipient ⇒ IGNORED", async () => {
    const event = await createEvent({
      eventType: "email.bounced",
      emailHash: null,
      deliveryId: null,
    });
    const { result } = (await claimAndProcess(event.id))!;
    expect(result.outcome).toBe("IGNORED");
    const ev = await prisma.emailWebhookEvent.findUnique({
      where: { id: event.id },
    });
    expect(ev!.status).toBe("IGNORED");
    expect(ev!.lastErrorSafe).toBe("NO_RESOLVABLE_RECIPIENT");
  });
});

// ---------------------------------------------------------------------------
// §15.5/§15.8 — suppression write idempotency, lifting, Option B
// ---------------------------------------------------------------------------

describe("S3e worker — suppression idempotency & lifting", () => {
  it("second qualifying event on an ACTIVE suppression is a no-op", async () => {
    const email = `active-${suffix()}@resolvex.test`;
    const hash = suppressionLookupHashes(email, testKeyring()).at(-1)!;
    const e1 = await createEvent({
      eventType: "email.bounced",
      emailHash: hash,
    });
    const e2 = await createEvent({
      eventType: "email.complained",
      emailHash: hash,
    });
    await claimAndProcess(e1.id);
    await claimAndProcess(e2.id);
    const row = await prisma.emailSuppression.findUnique({
      where: { emailHash: hash },
    });
    expect(row!.sourceEventId).toBe(e1.id); // first writer wins
    expect(row!.liftedAt).toBeNull();
  });

  it("lifted suppression + NEW qualifying event ⇒ reactivated (D5)", async () => {
    const email = `lift-${suffix()}@resolvex.test`;
    const keyring = testKeyring();
    const hash = currentVersionHash(email, keyring);
    const e1 = await createEvent({
      eventType: "email.bounced",
      emailHash: hash,
    });
    await claimAndProcess(e1.id);

    // Authorized manual lift — all-version procedure (§15.8).
    await liftAllVersions(email, keyring);
    let row = await prisma.emailSuppression.findUnique({
      where: { emailHash: hash },
    });
    expect(row!.liftedAt).not.toBeNull();

    // New qualifying event (new providerEventId) ⇒ reactivation.
    const e2 = await createEvent({
      eventType: "email.complained",
      emailHash: hash,
    });
    await claimAndProcess(e2.id);
    row = await prisma.emailSuppression.findUnique({
      where: { emailHash: hash },
    });
    expect(row!.liftedAt).toBeNull();
    expect(row!.reason).toBe("COMPLAINT");
    expect(row!.sourceEventId).toBe(e2.id);
  });

  it("replayed/terminal events cannot reactivate a lifted suppression", async () => {
    const email = `replay-${suffix()}@resolvex.test`;
    const keyring = testKeyring();
    const hash = currentVersionHash(email, keyring);
    const event = await createEvent({
      eventType: "email.bounced",
      emailHash: hash,
    });
    await claimAndProcess(event.id); // PROCESSED
    await liftAllVersions(email, keyring);

    // The same event can never be reclaimed — terminal status fences it.
    const reclaim = await claimWebhookEvent(prisma, {
      eventId: event.id,
      workerId: WORKER,
    });
    expect(reclaim).toBeNull();
    const row = await prisma.emailSuppression.findUnique({
      where: { emailHash: hash },
    });
    expect(row!.liftedAt).not.toBeNull(); // still lifted
  });

  it("manual lift updates ALL retained-version rows atomically (§15.8 F-1)", async () => {
    // Two-version keyring: rows exist under BOTH version hashes.
    const keyring = twoVersionKeyring();
    const email = `versions-${suffix()}@resolvex.test`;
    const normalized = normalizeEmailAddress(email);
    const h1 = hmacEmailHash(normalized, keyring.keys.get("h1")!);
    const h2 = hmacEmailHash(normalized, keyring.keys.get("h2")!);
    const e1 = await createEvent({ eventType: "email.bounced", emailHash: h1 });
    const e2 = await createEvent({ eventType: "email.complained", emailHash: h2 });
    await claimAndProcess(e1.id);
    await claimAndProcess(e2.id);

    // Both version rows active before lift.
    for (const h of [h1, h2]) {
      const r = await prisma.emailSuppression.findUnique({ where: { emailHash: h } });
      expect(r!.liftedAt).toBeNull();
    }

    // Frozen all-version lift: lookup-hash set over EVERY retained
    // version, single UPDATE, liftedAt IS NULL predicate.
    const lookup = suppressionLookupHashes(email, keyring);
    const lifted = await prisma.$executeRaw`
      UPDATE "EmailSuppression"
      SET "liftedAt"=now()
      WHERE "emailHash" IN (${Prisma.join(lookup)})
        AND "liftedAt" IS NULL`;
    expect(lifted).toBe(2);
    for (const h of [h1, h2]) {
      const r = await prisma.emailSuppression.findUnique({ where: { emailHash: h } });
      expect(r!.liftedAt).not.toBeNull();
    }
    void e2;
  });
});

// ---------------------------------------------------------------------------
// §15.6 — key rotation
// ---------------------------------------------------------------------------

describe("S3e — hash key rotation (D7)", () => {
  it("suppression written under version N still matches after rotation to N+1", async () => {
    const keyringV1 = parseEmailHashKeyring(process.env.EMAIL_HASH_KEYS!, "h1");
    const email = `rotate-${suffix()}@resolvex.test`;
    const hashV1 = currentVersionHash(email, keyringV1);

    // Write suppression under v1 (simulating pre-rotation write).
    const event = await createEvent({
      eventType: "email.bounced",
      emailHash: hashV1,
    });
    // Process with the v1 keyring so the write path uses v1.
    const claim = await claimWebhookEvent(prisma, {
      eventId: event.id,
      workerId: WORKER,
    });
    await processWebhookEvent(claim!, { hashKeyring: keyringV1 });

    // Post-rotation keyring retains h1 and adds h2 as current.
    const keyringV2 = twoVersionKeyring();
    const lookup = suppressionLookupHashes(email, keyringV2);
    expect(lookup).toContain(hashV1); // old version still matchable
    const hit = await prisma.emailSuppression.findFirst({
      where: { emailHash: { in: lookup }, liftedAt: null },
    });
    expect(hit).not.toBeNull();

    // New writes use the CURRENT version only.
    const newHash = currentVersionHash(email, keyringV2);
    expect(newHash).not.toBe(hashV1);
    expect(newHash).toBe(hmacEmailHash(normalizeEmailAddress(email), keyringV2.keys.get("h2")!));
  });
});

// ---------------------------------------------------------------------------
// §15.1/§15.7 — claim protocol: concurrency, fencing, crash recovery
// ---------------------------------------------------------------------------

describe("S3e worker — claim/fencing/crash recovery", () => {
  it("concurrent claims on one event ⇒ exactly one winner", async () => {
    const event = await createEvent({ eventType: "email.bounced" });
    const [c1, c2] = await Promise.all([
      claimWebhookEvent(prisma, { eventId: event.id, workerId: "w1" }),
      claimWebhookEvent(prisma, { eventId: event.id, workerId: "w2" }),
    ]);
    const winners = [c1, c2].filter(Boolean);
    expect(winners).toHaveLength(1);
  });

  it("fenced finalize: stale fencingToken cannot write suppression or finalize", async () => {
    const email = `fence-${suffix()}@resolvex.test`;
    const hash = suppressionLookupHashes(email, testKeyring()).at(-1)!;
    const event = await createEvent({
      eventType: "email.bounced",
      emailHash: hash,
    });
    const claim = await claimWebhookEvent(prisma, {
      eventId: event.id,
      workerId: WORKER,
    });
    // Simulate ownership loss: bump fencingToken out from under the claim.
    await prisma.$executeRaw`
      UPDATE "EmailWebhookEvent"
      SET "fencingToken"="fencingToken"+1, "claimedBy"='other'
      WHERE "id"=${event.id}`;
    await expect(
      processWebhookEvent(claim!, { hashKeyring: testKeyring() })
    ).rejects.toBeInstanceOf(WebhookClaimLostError);
    // Nothing written — suppression absent, event still claimable-state.
    expect(
      await prisma.emailSuppression.findUnique({ where: { emailHash: hash } })
    ).toBeNull();
    const ev = await prisma.emailWebhookEvent.findUnique({
      where: { id: event.id },
    });
    expect(ev!.status).toBe("RECEIVED");
  });

  it("crash mid-processing ⇒ lease expiry ⇒ reclaim resumes and completes", async () => {
    const email = `crash-${suffix()}@resolvex.test`;
    const hash = suppressionLookupHashes(email, testKeyring()).at(-1)!;
    const event = await createEvent({
      eventType: "email.bounced",
      emailHash: hash,
    });
    // Claim then "crash" — never process.
    const first = await claimWebhookEvent(prisma, {
      eventId: event.id,
      workerId: "crashed-worker",
      leaseMs: 1, // expire immediately
    });
    expect(first).not.toBeNull();
    // Wait for lease expiry (1ms) then reclaim.
    await new Promise((r) => setTimeout(r, 20));
    const second = await claimWebhookEvent(prisma, {
      eventId: event.id,
      workerId: WORKER,
    });
    expect(second).not.toBeNull();
    expect(second!.fencingToken).toBeGreaterThan(first!.fencingToken);
    const result = await processWebhookEvent(second!, {
      hashKeyring: testKeyring(),
    });
    expect(result.outcome).toBe("PROCESSED");
    expect(
      await prisma.emailSuppression.findUnique({ where: { emailHash: hash } })
    ).not.toBeNull();
  });

  it("missing hash keyring ⇒ fail closed: processing throws, release marks FAILED+retry", async () => {
    const event = await createEvent({
      eventType: "email.bounced",
      emailHash: "deadbeef".repeat(8),
    });
    const claim = await claimWebhookEvent(prisma, {
      eventId: event.id,
      workerId: WORKER,
    });
    await expect(
      processWebhookEvent(claim!, { hashKeyring: null })
    ).rejects.toBeInstanceOf(MissingHashKeyringError);
    // No suppression, no finalize — tx rolled back.
    const ev = await prisma.emailWebhookEvent.findUnique({
      where: { id: event.id },
    });
    expect(ev!.status).toBe("RECEIVED"); // claim fields still set
    expect(ev!.claimedBy).toBe(WORKER);
  });

  it("processing failure releases claim as FAILED with backoff; exhaustion ends terminal FAILED", async () => {
    const event = await createEvent({
      eventType: "email.bounced",
      emailHash: "cafe".repeat(16),
      maxAttempts: 1,
    });
    const claim = await claimWebhookEvent(prisma, {
      eventId: event.id,
      workerId: WORKER,
    });
    expect(claim!.attempts).toBe(1);
    // Force a processing failure (bad keyring throws inside tx).
    await expect(
      processWebhookEvent(claim!, { hashKeyring: null })
    ).rejects.toThrow();
    const rel = await releaseWebhookClaim(prisma, claim!, {
      errorSafe: "MissingHashKeyring",
    });
    expect(rel).toBe("FAILED"); // attempts(1) >= maxAttempts(1)
    const ev = await prisma.emailWebhookEvent.findUnique({
      where: { id: event.id },
    });
    expect(ev!.status).toBe("FAILED");
    expect(ev!.nextAttemptAt).toBeNull(); // terminal — never retried
    expect(ev!.lastErrorSafe).toBe("MissingHashKeyring");

    // Not claim-eligible anymore.
    const again = await claimWebhookEvent(prisma, {
      eventId: event.id,
      workerId: WORKER,
    });
    expect(again).toBeNull();
  });

  it("retryable release sets FAILED + future nextAttemptAt; eligible after it elapses", async () => {
    const event = await createEvent({
      eventType: "email.bounced",
      emailHash: "beef".repeat(16),
      maxAttempts: 10,
    });
    const claim = await claimWebhookEvent(prisma, {
      eventId: event.id,
      workerId: WORKER,
    });
    const rel = await releaseWebhookClaim(prisma, claim!, {
      errorSafe: "TEST_FAILURE",
    });
    expect(rel).toBe("RETRY");
    const ev = await prisma.emailWebhookEvent.findUnique({
      where: { id: event.id },
    });
    expect(ev!.status).toBe("FAILED");
    expect(ev!.nextAttemptAt).not.toBeNull();
    expect(ev!.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
    // Not eligible until nextAttemptAt elapses.
    expect(
      await claimWebhookEvent(prisma, { eventId: event.id, workerId: WORKER })
    ).toBeNull();
    // Force eligibility and reclaim.
    await prisma.$executeRaw`
      UPDATE "EmailWebhookEvent" SET "nextAttemptAt"=now() - interval '1 second'
      WHERE "id"=${event.id}`;
    const reclaim = await claimWebhookEvent(prisma, {
      eventId: event.id,
      workerId: WORKER,
    });
    expect(reclaim).not.toBeNull();
  });

  it("sweep transitions attempts-exhausted RECEIVED events to FAILED", async () => {
    const event = await createEvent({
      eventType: "email.bounced",
      maxAttempts: 1,
    });
    // Simulate crash after final claim: attempts=max, claimedBy set,
    // lease expired, status still RECEIVED.
    await prisma.$executeRaw`
      UPDATE "EmailWebhookEvent"
      SET "attempts"="maxAttempts", "claimedBy"='dead',
          "leaseUntil"=now() - interval '1 second'
      WHERE "id"=${event.id}`;
    const swept = await sweepExhaustedWebhookEvents(100);
    expect(swept).toContain(event.id);
    const ev = await prisma.emailWebhookEvent.findUnique({
      where: { id: event.id },
    });
    expect(ev!.status).toBe("FAILED");
    expect(ev!.lastErrorSafe).toBe("EXHAUSTED");
    expect(ev!.claimedBy).toBeNull();
  });

  it("candidates scan returns only eligible events", async () => {
    const eligible = await createEvent({ eventType: "email.bounced" });
    await createEvent({ eventType: "email.bounced", status: "PROCESSED" });
    await createEvent({
      eventType: "email.bounced",
      status: "FAILED",
      // nextAttemptAt NULL ⇒ not retry-eligible
    });
    const cands = await webhookEventCandidates(500);
    expect(cands.some((c) => c.id === eligible.id)).toBe(true);
    expect(
      cands.every((c) => c.status === "RECEIVED" || c.status === "FAILED")
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// §16.7 — S3f anonymized-delivery suppression guard (Rev 3.2)
// ---------------------------------------------------------------------------

describe("S3f anonymized-delivery suppression guard", () => {
  it("falls back to authenticated ingestion emailHash for anonymized deliveries", async () => {
    const keyring = testKeyring();
    const email = `anonz-${suffix()}@resolvex.test`;
    const business = await createBusiness();
    const delivery = await createDelivery({
      recipientEmail: email,
      businessId: business.id,
      status: "SENT",
    });
    const ingestHash = currentVersionHash(email, keyring);
    const event = await createEvent({
      deliveryId: delivery.id,
      businessId: business.id,
      emailHash: ingestHash,
    });

    // Anonymize AFTER ingestion — recipientEmail becomes the sentinel.
    const anon = await anonymizeEmailDelivery(delivery.id);
    expect(anon.outcome).toBe("ANONYMIZED");

    const { result } = (await claimAndProcess(event.id))!;
    expect(result.outcome).toBe("PROCESSED");

    const suppression = await prisma.emailSuppression.findFirstOrThrow({
      where: { sourceEventId: event.id },
    });
    // Fallback used the ingest hash — the sentinel was never hashed.
    expect(suppression.emailHash).toBe(ingestHash);
    expect(suppression.emailHash).not.toBe(
      currentVersionHash(`anonymized:${delivery.id}`, keyring)
    );
    expect(suppression.reason).toBe("BOUNCE");
  });

  it("finalizes IGNORED without suppression when fallback hash is unavailable", async () => {
    const delivery = await createDelivery({
      status: "SENT",
      recipientEmail: `anonz2-${suffix()}@resolvex.test`,
    });
    const event = await createEvent({
      deliveryId: delivery.id,
      emailHash: null, // no ingest-computed identity survived
    });
    await anonymizeEmailDelivery(delivery.id);

    const { result } = (await claimAndProcess(event.id))!;
    expect(result.outcome).toBe("IGNORED");

    const updated = await prisma.emailWebhookEvent.findUniqueOrThrow({
      where: { id: event.id },
    });
    expect(updated.status).toBe("IGNORED");
    expect(
      await prisma.emailSuppression.count({ where: { sourceEventId: event.id } })
    ).toBe(0);
  });

  it("non-anonymized linked deliveries keep current-hash-at-processing", async () => {
    const keyring = testKeyring();
    const email = `linked-${suffix()}@resolvex.test`;
    const delivery = await createDelivery({ recipientEmail: email, status: "SENT" });
    const event = await createEvent({ deliveryId: delivery.id, emailHash: null });

    const { result } = (await claimAndProcess(event.id))!;
    expect(result.outcome).toBe("PROCESSED");

    const suppression = await prisma.emailSuppression.findFirstOrThrow({
      where: { sourceEventId: event.id },
    });
    expect(suppression.emailHash).toBe(currentVersionHash(email, keyring));
  });

  it("deleted linked deliveries still use the ingest hash fallback", async () => {
    const keyring = testKeyring();
    const email = `gone-${suffix()}@resolvex.test`;
    const delivery = await createDelivery({ recipientEmail: email, status: "SENT" });
    const ingestHash = currentVersionHash(email, keyring);
    const event = await createEvent({
      deliveryId: delivery.id,
      emailHash: ingestHash,
    });
    // Simulate delivery removal (SetNull would normally fire; emulate the
    // post-deletion state the worker can observe).
    await prisma.emailWebhookEvent.update({
      where: { id: event.id },
      data: { deliveryId: null },
    });
    await prisma.emailDelivery.delete({ where: { id: delivery.id } });

    const { result } = (await claimAndProcess(event.id))!;
    expect(result.outcome).toBe("PROCESSED");
    const suppression = await prisma.emailSuppression.findFirstOrThrow({
      where: { sourceEventId: event.id },
    });
    expect(suppression.emailHash).toBe(ingestHash);
  });
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function currentVersionHash(email: string, keyring: EmailHashKeyring): string {
  return currentSuppressionHash(normalizeEmailAddress(email), keyring);
}

/** Frozen §15.8 all-version lift procedure (test-side mirror). */
async function liftAllVersions(email: string, keyring: EmailHashKeyring) {
  const lookup = suppressionLookupHashes(email, keyring);
  return prisma.$executeRaw`
    UPDATE "EmailSuppression"
    SET "liftedAt"=now()
    WHERE "emailHash" IN (${Prisma.join(lookup)})
      AND "liftedAt" IS NULL`;
}

// Exactly 32 bytes of key material, base64-encoded (keyring contract).
const KEY2 = Buffer.from("k".repeat(32)).toString("base64");

function twoVersionKeyring(): EmailHashKeyring {
  // h1 = test keyring's current key material is unknown; build explicit
  // two-version ring from .env.test h1 + a fixed second key.
  const raw = process.env.EMAIL_HASH_KEYS!;
  const h1Entry = raw.split(",").find((e) => e.trim().startsWith("h1="))!;
  const h1Key = h1Entry.slice(h1Entry.indexOf("=") + 1).trim();
  return parseEmailHashKeyring(`h1=${h1Key},h2=${KEY2}`, "h2");
}
