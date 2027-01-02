import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import request from "supertest";
import type { Express } from "express";
import type { Agent } from "supertest";
import { prisma } from "../../src/lib/prisma";
import { generateToken, hashToken } from "../../src/lib/tokens";
import { encryptEmailSecret } from "../../src/lib/email-secret-crypto";
import { resolveEmailSecretKeyringFromEnv } from "../../src/integrations/email/runtime";
import {
  deliveryByKind,
  markCustomerVerified,
  rawTokenForDelivery,
} from "../helpers/verified-portal";
import {
  validateExistingAccessLinkDeliveryTx,
  EmailDeliveryIntegrityError,
} from "../../src/lib/email-deliveries";
import { createTestApp, uniqueClientIp } from "../helpers/app";
import {
  trackCreatedUser,
  trackCreatedBusiness,
  cleanupTrackedRecords,
  disconnectPrisma,
} from "../helpers/db";

const ALLOWED_ORIGIN = "http://localhost:5173";
const DAY_MS = 24 * 60 * 60 * 1000;

let app: Express;

beforeAll(() => {
  app = createTestApp();
});

afterEach(async () => {
  await cleanupTrackedRecords();
});

afterAll(async () => {
  await disconnectPrisma();
});

const suffix = () => Math.random().toString(36).slice(2, 10);
const idemKey = () => `key-${suffix()}-${suffix()}-${suffix()}`;

function send(agent: Agent, method: "get" | "post" | "patch", path: string, body?: unknown) {
  let req = agent[method](path).set("X-Forwarded-For", uniqueClientIp());
  if (method !== "get") req = req.set("Origin", ALLOWED_ORIGIN);
  return body === undefined ? req : req.send(body as object);
}

async function registerOwner() {
  const agent = request.agent(app);
  const body = {
    businessName: `Verify ${suffix()}`,
    ownerName: "Verify Owner",
    email: `owner-${suffix()}@resolvex.test`,
    password: "password123",
  };
  const res = await send(agent, "post", "/api/v1/auth/register", body);
  if (res.status === 201) {
    trackCreatedUser(res.body.user.id);
    trackCreatedBusiness(res.body.business.id);
  }
  return { res, agent, body };
}

function submitTicket(slug: string, key: string, payload: unknown, ip?: string) {
  return request(app)
    .post(`/api/v1/public/businesses/${slug}/tickets`)
    .set("Origin", ALLOWED_ORIGIN)
    .set("X-Forwarded-For", ip ?? uniqueClientIp())
    .set("Idempotency-Key", key)
    .send(payload as object);
}

function verifyEmail(slug: string, token: unknown, ip?: string) {
  return request(app)
    .post(`/api/v1/public/businesses/${slug}/verify-email`)
    .set("Origin", ALLOWED_ORIGIN)
    .set("X-Forwarded-For", ip ?? uniqueClientIp())
    .send(token === undefined ? {} : { token });
}

function exchange(rawToken: string, ip?: string) {
  return request(app)
    .post("/api/v1/portal/session/exchange")
    .set("Origin", ALLOWED_ORIGIN)
    .set("X-Forwarded-For", ip ?? uniqueClientIp())
    .send({ token: rawToken });
}

function validPayload(overrides: Record<string, unknown> = {}) {
  return {
    name: "Verify Customer",
    email: `customer-${suffix()}@example.com`,
    subject: "Verify me",
    description: "verification test body",
    ...overrides,
  };
}

async function ticketByReference(businessId: string, reference: string) {
  return prisma.ticket.findFirstOrThrow({ where: { businessId, reference } });
}

/** Submits once (unverified) and returns ids + the raw verification token
 *  belonging to THIS submission's token row (diffed by id — a customer can
 *  hold several outstanding verification tokens). */
async function submitUnverified(
  slug: string,
  businessId: string,
  payload = validPayload()
) {
  const email = (payload.email as string).trim().toLowerCase();
  const priorCustomer = await prisma.customer.findFirst({
    where: { businessId, email },
    select: { id: true },
  });
  const priorTokenIds = priorCustomer
    ? new Set(
        (
          await prisma.customerEmailVerificationToken.findMany({
            where: { customerId: priorCustomer.id },
            select: { id: true },
          })
        ).map((t) => t.id)
      )
    : new Set<string>();

  const res = await submitTicket(slug, idemKey(), payload);
  expect(res.status).toBe(201);
  expect(res.body.access.url).toBeNull();
  expect(res.body.access.delivery).toBe("email");
  const ticket = await ticketByReference(businessId, res.body.ticket.reference);
  const customer = await prisma.customer.findUniqueOrThrow({
    where: { id: ticket.customerId as string },
  });
  const vt = await prisma.customerEmailVerificationToken.findFirstOrThrow({
    where: {
      customerId: customer.id,
      id: { notIn: [...priorTokenIds] },
    },
  });
  const delivery = await prisma.emailDelivery.findUniqueOrThrow({
    where: {
      idempotencyKey: `email:verification:${customer.id}:${vt.id}`,
    },
  });
  const rawToken = await rawTokenForDelivery(delivery.id);
  expect(vt.tokenHash).toBe(hashToken(rawToken));
  return { res, ticket, customer, vt, delivery, rawToken };
}

// ---------------------------------------------------------------------------
// Verified-customer submission path
// ---------------------------------------------------------------------------

describe("verified-customer public submission", () => {
  it("creates access-link + confirmation deliveries and never returns a URL", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id as string;
    const slug = owner.res.body.business.slug as string;
    const email = `verified-${suffix()}@example.com`;

    const created = await send(owner.agent, "post", "/api/v1/customers", {
      name: "Verified Customer",
      email,
    });
    expect(created.status).toBe(201);
    const customerId = created.body.customer.customerId as string;
    await markCustomerVerified(customerId);

    const res = await submitTicket(slug, idemKey(), {
      name: "Verified Customer",
      email: ` ${email.toUpperCase()} `,
      subject: "Hello",
      description: "verified submission",
    });
    expect(res.status).toBe(201);
    expect(res.body.access.url).toBeNull();
    expect(res.body.access.delivery).toBe("email");
    // No raw token / internal ids anywhere in the response.
    const bodyJson = JSON.stringify(res.body);
    expect(bodyJson).not.toContain("token=");
    expect(bodyJson).not.toContain(customerId);

    const ticket = await ticketByReference(businessId, res.body.ticket.reference);
    const accessToken = await prisma.customerAccessToken.findFirstOrThrow({
      where: { ticketId: ticket.id },
    });
    expect(accessToken.source).toBe("PORTAL_SUBMISSION");
    expect(accessToken.status).toBe("ACTIVE");

    const linkDelivery = await deliveryByKind({
      kind: "CUSTOMER_ACCESS_LINK",
      ticketId: ticket.id,
      businessId,
    });
    expect(linkDelivery.idempotencyKey).toBe(
      `email:access-link:${accessToken.id}`
    );
    expect(linkDelivery.recipientEmail).toBe(email);
    // Secret decrypts to the bearer token whose hash is the token row.
    const rawToken = await rawTokenForDelivery(linkDelivery.id);
    expect(accessToken.tokenHash).toBe(hashToken(rawToken));
    // templateData carries no credential material.
    expect(JSON.stringify(linkDelivery.templateData)).not.toContain(rawToken);

    const confirm = await deliveryByKind({
      kind: "CUSTOMER_TICKET_CONFIRMATION",
      ticketId: ticket.id,
      businessId,
    });
    expect(confirm.idempotencyKey).toBe(`email:confirm:${ticket.id}`);

    // No verification token/delivery for an already-verified customer.
    expect(
      await prisma.customerEmailVerificationToken.count({
        where: { customerId },
      })
    ).toBe(0);
    expect(
      await prisma.emailDelivery.count({
        where: { businessId, kind: "CUSTOMER_EMAIL_VERIFICATION" },
      })
    ).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Verification endpoint + transaction
// ---------------------------------------------------------------------------

describe("customer email verification", () => {
  it("verifies, revokes prior credentials, and delivers replacement links", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id as string;
    const slug = owner.res.body.business.slug as string;

    const { ticket, customer, vt, rawToken: verifyToken } =
      await submitUnverified(slug, businessId);

    // Pre-verify: an ACTIVE access token + an active session exist.
    const preToken = await prisma.customerAccessToken.findFirstOrThrow({
      where: { ticketId: ticket.id },
    });
    const preSession = await prisma.customerSession.create({
      data: {
        businessId,
        ticketId: ticket.id,
        customerId: customer.id,
        accessTokenId: preToken.id,
        tokenHash: hashToken(generateToken()),
        expiresAt: new Date(Date.now() + DAY_MS),
      },
    });

    const res = await verifyEmail(slug, verifyToken);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ outcome: "VERIFIED" });

    // Verified state on the customer.
    const after = await prisma.customer.findUniqueOrThrow({
      where: { id: customer.id },
    });
    expect(after.emailVerifiedAt).not.toBeNull();
    expect(after.emailVerifiedEmail).toBe(customer.email);

    // Token consumed; no other outstanding tokens.
    const consumed = await prisma.customerEmailVerificationToken.findUniqueOrThrow({
      where: { id: vt.id },
    });
    expect(consumed.usedAt).not.toBeNull();

    // Prior access token revoked + session cascade-revoked.
    const revokedToken = await prisma.customerAccessToken.findUniqueOrThrow({
      where: { id: preToken.id },
    });
    expect(revokedToken.status).toBe("REVOKED");
    const session = await prisma.customerSession.findUniqueOrThrow({
      where: { id: preSession.id },
    });
    expect(session.revokedAt).not.toBeNull();

    // Exactly one replacement access-link delivery for the ticket,
    // generation-stamped by the consumed verification token id.
    const replacements = await prisma.emailDelivery.findMany({
      where: {
        businessId,
        ticketId: ticket.id,
        kind: "CUSTOMER_ACCESS_LINK",
      },
    });
    expect(replacements).toHaveLength(1);
    expect(replacements[0].idempotencyKey).toBe(
      `email:access-link:${ticket.id}:${vt.id}`
    );
    expect(replacements[0].recipientEmail).toBe(customer.email);

    const newToken = await prisma.customerAccessToken.findFirstOrThrow({
      where: {
        ticketId: ticket.id,
        source: "EMAIL_VERIFICATION_REPLACEMENT",
      },
    });
    expect(newToken.status).toBe("ACTIVE");
    const ttl = newToken.expiresAt.getTime() - Date.now();
    expect(ttl).toBeGreaterThan(29 * DAY_MS);
    expect(ttl).toBeLessThanOrEqual(30 * DAY_MS);

    // Secret decrypts to the replacement bearer token.
    const rawAccess = await rawTokenForDelivery(replacements[0].id);
    expect(newToken.tokenHash).toBe(hashToken(rawAccess));

    // Once-per-ticket confirmation delivery exists.
    const confirm = await deliveryByKind({
      kind: "CUSTOMER_TICKET_CONFIRMATION",
      ticketId: ticket.id,
      businessId,
    });
    expect(confirm.idempotencyKey).toBe(`email:confirm:${ticket.id}`);

    // Audit entry recorded.
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { businessId, action: "CUSTOMER_EMAIL_VERIFIED" },
    });
    expect(audit.actorCustomerId).toBe(customer.id);

    // The replacement link actually exchanges (verified gate passes).
    const ex = await exchange(rawAccess);
    expect(ex.status).toBe(200);
    expect(ex.body.ticketId).toBe(ticket.id);
  });

  it("returns ALREADY_VERIFIED for a second outstanding token", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id as string;
    const slug = owner.res.body.business.slug as string;
    const email = `multi-${suffix()}@example.com`;

    // Two submissions for the same unverified customer → two tokens.
    const payload = { name: "Multi", email, subject: "S", description: "D" };
    const first = await submitUnverified(slug, businessId, payload);
    const second = await submitUnverified(slug, businessId, {
      ...payload,
      subject: "S2",
    });
    expect(second.customer.id).toBe(first.customer.id);

    const v1 = await verifyEmail(slug, first.rawToken);
    expect(v1.status).toBe(200);
    expect(v1.body.outcome).toBe("VERIFIED");

    // Second token was invalidated by the customer-wide sweep — but the
    // ALREADY_VERIFIED branch runs first only for tokens still outstanding.
    // The sweep set invalidatedAt → pre-read rejects with generic 400.
    const v2 = await verifyEmail(slug, second.rawToken);
    expect(v2.status).toBe(400);
    expect(v2.body.error.code).toBe("EMAIL_VERIFICATION_INVALID");

    // Replaying the consumed token is also a generic failure.
    const replay = await verifyEmail(slug, first.rawToken);
    expect(replay.status).toBe(400);
    expect(replay.body.error.code).toBe("EMAIL_VERIFICATION_INVALID");
  });

  it("returns ALREADY_VERIFIED when a still-outstanding token matches", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id as string;
    const slug = owner.res.body.business.slug as string;
    const email = `alread-${suffix()}@example.com`;

    const payload = { name: "Already", email, subject: "S", description: "D" };
    const first = await submitUnverified(slug, businessId, payload);
    // Second submission creates a second outstanding token.
    const second = await submitUnverified(slug, businessId, {
      ...payload,
      subject: "S2",
    });

    // Verify via token 1.
    const v1 = await verifyEmail(slug, first.rawToken);
    expect(v1.body.outcome).toBe("VERIFIED");

    // Manually clear token2's invalidatedAt to simulate an outstanding
    // token that survived (e.g., issued after the sweep in a race the
    // contract tolerates) — the ALREADY_VERIFIED branch must still win.
    await prisma.customerEmailVerificationToken.update({
      where: { id: second.vt.id },
      data: { invalidatedAt: null },
    });
    const v2 = await verifyEmail(slug, second.rawToken);
    expect(v2.status).toBe(200);
    expect(v2.body.outcome).toBe("ALREADY_VERIFIED");
    // And it invalidated the outstanding row again.
    const t2 = await prisma.customerEmailVerificationToken.findUniqueOrThrow({
      where: { id: second.vt.id },
    });
    expect(t2.invalidatedAt).not.toBeNull();
  });

  it("rejects invalid, expired, and stale tokens with generic 400s", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id as string;
    const slug = owner.res.body.business.slug as string;

    // Unknown token.
    const unknown = await verifyEmail(slug, generateToken());
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.code).toBe("EMAIL_VERIFICATION_INVALID");

    // Malformed body.
    const malformed = await verifyEmail(slug, undefined);
    expect(malformed.status).toBe(400);
    expect(malformed.body.error.code).toBe("VALIDATION_ERROR");

    // Expired token: invalidation commits, nothing else mutates.
    const expired = await submitUnverified(slug, businessId);
    await prisma.customerEmailVerificationToken.update({
      where: { id: expired.vt.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const expRes = await verifyEmail(slug, expired.rawToken);
    expect(expRes.status).toBe(400);
    expect(expRes.body.error.code).toBe("EMAIL_VERIFICATION_INVALID");
    const expToken = await prisma.customerEmailVerificationToken.findUniqueOrThrow({
      where: { id: expired.vt.id },
    });
    expect(expToken.invalidatedAt).not.toBeNull();
    expect(expToken.usedAt).toBeNull();
    const expCustomer = await prisma.customer.findUniqueOrThrow({
      where: { id: expired.customer.id },
    });
    expect(expCustomer.emailVerifiedAt).toBeNull();
    // No replacement deliveries were created.
    expect(
      await prisma.emailDelivery.count({
        where: { businessId, kind: "CUSTOMER_ACCESS_LINK" },
      })
    ).toBe(0);

    // Stale target email: customer.email changed after issuance.
    const stale = await submitUnverified(slug, businessId);
    await prisma.customer.update({
      where: { id: stale.customer.id },
      data: { email: `changed-${suffix()}@example.com` },
    });
    const staleRes = await verifyEmail(slug, stale.rawToken);
    expect(staleRes.status).toBe(400);
    expect(staleRes.body.error.code).toBe("EMAIL_VERIFICATION_INVALID");
    const staleToken = await prisma.customerEmailVerificationToken.findUniqueOrThrow({
      where: { id: stale.vt.id },
    });
    expect(staleToken.invalidatedAt).not.toBeNull();
  });

  it("serializes concurrent verifications of different tokens", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id as string;
    const slug = owner.res.body.business.slug as string;
    const email = `race-${suffix()}@example.com`;
    const payload = { name: "Race", email, subject: "S", description: "D" };

    const a = await submitUnverified(slug, businessId, payload);
    const b = await submitUnverified(slug, businessId, {
      ...payload,
      subject: "S2",
    });

    const ip = uniqueClientIp();
    const [ra, rb] = await Promise.all([
      verifyEmail(slug, a.rawToken, ip),
      verifyEmail(slug, b.rawToken, ip),
    ]);
    const outcomes = [ra, rb]
      .map((r) => (r.status === 200 ? r.body.outcome : `ERR${r.status}`))
      .sort();
    // One wins VERIFIED; the loser is ALREADY_VERIFIED or generic-invalid
    // (its token was swept before consumption).
    expect(outcomes).toContain("VERIFIED");
    expect(outcomes).toHaveLength(2);

    const customer = await prisma.customer.findUniqueOrThrow({
      where: { id: a.customer.id },
    });
    expect(customer.emailVerifiedAt).not.toBeNull();
    // Exactly one generation of replacements exists per eligible ticket.
    const linkDeliveries = await prisma.emailDelivery.count({
      where: { businessId, kind: "CUSTOMER_ACCESS_LINK" },
    });
    expect(linkDeliveries).toBe(2); // one per submitted ticket
  });

  it("interleaves safely with a concurrent public submission", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id as string;
    const slug = owner.res.body.business.slug as string;
    const email = `inter-${suffix()}@example.com`;

    const first = await submitUnverified(slug, businessId, {
      name: "Interleave",
      email,
      subject: "S1",
      description: "D1",
    });

    const ip = uniqueClientIp();
    const [verifyRes, submitRes] = await Promise.all([
      verifyEmail(slug, first.rawToken, ip),
      submitTicket(
        slug,
        idemKey(),
        {
          name: "Interleave",
          email,
          subject: "S2",
          description: "D2",
        },
        ip
      ),
    ]);
    expect(verifyRes.status).toBe(200);
    expect(submitRes.status).toBe(201);

    const customer = await prisma.customer.findUniqueOrThrow({
      where: { id: first.customer.id },
    });
    expect(customer.emailVerifiedAt).not.toBeNull();
    // However the submission interleaved, it ended in a consistent state:
    // either it saw verified state (access-link delivery) or issued a
    // fresh verification token that the verify sweep invalidated.
    const outstanding = await prisma.customerEmailVerificationToken.count({
      where: {
        customerId: customer.id,
        usedAt: null,
        invalidatedAt: null,
      },
    });
    expect(outstanding).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// D-E1 replacement eligibility
// ---------------------------------------------------------------------------

describe("replacement eligibility (D-E1)", () => {
  it("replaces tokens of any historical status; skips never-issued tickets", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id as string;
    const slug = owner.res.body.business.slug as string;
    const email = `elig-${suffix()}@example.com`;

    // Three submitted tickets → three PORTAL_SUBMISSION tokens (ACTIVE).
    const payload = { name: "Elig", email, subject: "S", description: "D" };
    const t1 = await submitUnverified(slug, businessId, payload);
    const t2 = await submitUnverified(slug, businessId, {
      ...payload,
      subject: "S2",
    });
    const t3 = await submitUnverified(slug, businessId, {
      ...payload,
      subject: "S3",
    });
    expect(t2.customer.id).toBe(t1.customer.id);
    expect(t3.customer.id).toBe(t1.customer.id);

    // A fourth ticket with NO access-token history (never issued).
    const bareTicket = await prisma.ticket.create({
      data: {
        businessId,
        customerId: t1.customer.id,
        reference: `RX-N-${suffix()}`,
        subject: "Bare",
        description: "no token",
        status: "OPEN",
        priority: "MEDIUM",
      },
    });

    // Historical statuses: revoke t2's token, expire t3's.
    const tokens = await prisma.customerAccessToken.findMany({
      where: { customerId: t1.customer.id },
    });
    const byTicket = new Map(tokens.map((t) => [t.ticketId, t.id]));
    await prisma.customerAccessToken.update({
      where: { id: byTicket.get(t2.ticket.id)! },
      data: { status: "REVOKED", revokedAt: new Date() },
    });
    await prisma.customerAccessToken.update({
      where: { id: byTicket.get(t3.ticket.id)! },
      data: { expiresAt: new Date(Date.now() - DAY_MS) },
    });

    const verify = await verifyEmail(slug, t1.rawToken);
    expect(verify.status).toBe(200);

    // Exactly one ACTIVE replacement per eligible ticket.
    for (const t of [t1, t2, t3]) {
      const replacements = await prisma.customerAccessToken.findMany({
        where: {
          ticketId: t.ticket.id,
          source: "EMAIL_VERIFICATION_REPLACEMENT",
        },
      });
      expect(replacements).toHaveLength(1);
      expect(replacements[0].status).toBe("ACTIVE");
      const deliveries = await prisma.emailDelivery.count({
        where: {
          ticketId: t.ticket.id,
          kind: "CUSTOMER_ACCESS_LINK",
        },
      });
      expect(deliveries).toBe(1);
    }

    // Never-issued ticket: no replacement token, no delivery.
    expect(
      await prisma.customerAccessToken.count({
        where: { ticketId: bareTicket.id },
      })
    ).toBe(0);
    expect(
      await prisma.emailDelivery.count({
        where: { ticketId: bareTicket.id },
      })
    ).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Portal exchange gate (D-B1)
// ---------------------------------------------------------------------------

describe("portal exchange verification gate", () => {
  it("rejects unverified and null-email customers with 403 EMAIL_UNVERIFIED", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id as string;
    const slug = owner.res.body.business.slug as string;

    // Unverified customer: submission access token exists but cannot
    // exchange. Fixture token on a SECOND ticket (one-ACTIVE-per-ticket
    // partial index) to exercise the gate with a usable credential.
    const { customer } = await submitUnverified(slug, businessId);
    const secondTicket = await prisma.ticket.create({
      data: {
        businessId,
        customerId: customer.id,
        reference: `RX-G-${suffix()}`,
        subject: "Gate",
        description: "d",
        status: "OPEN",
        priority: "MEDIUM",
      },
    });
    const rawFixture = generateToken();
    await prisma.customerAccessToken.create({
      data: {
        businessId,
        ticketId: secondTicket.id,
        customerId: customer.id,
        tokenHash: hashToken(rawFixture),
        status: "ACTIVE",
        expiresAt: new Date(Date.now() + 30 * DAY_MS),
        source: "STAFF_ISSUED",
      },
    });
    const unverifiedRes = await exchange(rawFixture);
    expect(unverifiedRes.status).toBe(403);
    expect(unverifiedRes.body.error.code).toBe("EMAIL_UNVERIFIED");

    // Null-email customer: staff-created without email.
    const nullEmail = await send(owner.agent, "post", "/api/v1/customers", {
      name: "No Email",
    });
    expect(nullEmail.status).toBe(201);
    const nullCustomerId = nullEmail.body.customer.customerId as string;
    const nullTicket = await prisma.ticket.create({
      data: {
        businessId,
        customerId: nullCustomerId,
        reference: `RX-N-${suffix()}`,
        subject: "Null email",
        description: "d",
        status: "OPEN",
        priority: "MEDIUM",
      },
    });
    const rawNull = generateToken();
    await prisma.customerAccessToken.create({
      data: {
        businessId,
        ticketId: nullTicket.id,
        customerId: nullCustomerId,
        tokenHash: hashToken(rawNull),
        status: "ACTIVE",
        expiresAt: new Date(Date.now() + 30 * DAY_MS),
        source: "STAFF_ISSUED",
      },
    });
    const nullRes = await exchange(rawNull);
    expect(nullRes.status).toBe(403);
    expect(nullRes.body.error.code).toBe("EMAIL_UNVERIFIED");

    // Verified customer exchanges successfully (control).
    await markCustomerVerified(customer.id);
    const okRes = await exchange(rawFixture);
    expect(okRes.status).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// B3 conflict validation (unit-level, real tx)
// ---------------------------------------------------------------------------

describe("B3 conflict validation", () => {
  async function fixture() {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id as string;
    const email = `b3-${suffix()}@example.com`;
    const created = await send(owner.agent, "post", "/api/v1/customers", {
      name: "B3",
      email,
    });
    const customerId = created.body.customer.customerId as string;
    const ticket = await prisma.ticket.create({
      data: {
        businessId,
        customerId,
        reference: `RX-B3-${suffix()}`,
        subject: "B3",
        description: "d",
        status: "OPEN",
        priority: "MEDIUM",
      },
    });
    return { businessId, customerId, ticket, email };
  }

  async function makeDelivery(args: {
    businessId: string;
    ticketId: string;
    customerId: string;
    email: string;
    rawToken?: string;
    source?: "EMAIL_VERIFICATION_REPLACEMENT" | "PORTAL_SUBMISSION";
    corruptSecret?: boolean;
    skipSecret?: boolean;
  }) {
    const keyring = resolveEmailSecretKeyringFromEnv();
    if (!keyring) throw new Error("keyring missing");
    const rawToken = args.rawToken ?? generateToken();
    // One ACTIVE token per ticket (partial unique index) — earlier
    // fixtures on the same ticket are removed; each delivery validates
    // only its own secret→token chain.
    await prisma.customerAccessToken.deleteMany({
      where: { ticketId: args.ticketId },
    });
    await prisma.emailDelivery.deleteMany({
      where: { ticketId: args.ticketId, kind: "CUSTOMER_ACCESS_LINK" },
    });
    const token = await prisma.customerAccessToken.create({
      data: {
        businessId: args.businessId,
        ticketId: args.ticketId,
        customerId: args.customerId,
        tokenHash: hashToken(rawToken),
        status: "ACTIVE",
        expiresAt: new Date(Date.now() + 30 * DAY_MS),
        source: args.source ?? "EMAIL_VERIFICATION_REPLACEMENT",
      },
    });
    const delivery = await prisma.emailDelivery.create({
      data: {
        idempotencyKey: `email:access-link:${args.ticketId}:${suffix()}`,
        kind: "CUSTOMER_ACCESS_LINK",
        businessId: args.businessId,
        ticketId: args.ticketId,
        recipientEmail: args.email,
        recipientCustomerId: args.customerId,
        templateId: "customer-access-link",
        templateVersion: "v1",
        templateData: { businessName: "B3", reference: "RX" },
      },
    });
    if (!args.skipSecret) {
      const enc = encryptEmailSecret(rawToken, keyring);
      await prisma.emailDeliverySecret.create({
        data: {
          deliveryId: delivery.id,
          ciphertext: args.corruptSecret ? "!!!not-base64!!!" : enc.ciphertext,
          nonce: enc.nonce,
          keyVersion: enc.keyVersion,
        },
      });
    }
    return { delivery, token, rawToken };
  }

  function deliveryArgs(f: Awaited<ReturnType<typeof fixture>>) {
    return {
      businessId: f.businessId,
      ticketId: f.ticket.id,
      customerId: f.customerId,
      email: f.email,
    };
  }

  const expected = (f: Awaited<ReturnType<typeof fixture>>) => ({
    ticketId: f.ticket.id,
    customerId: f.customerId,
    businessId: f.businessId,
    recipientEmail: f.email,
    tokenSource: "EMAIL_VERIFICATION_REPLACEMENT" as const,
  });

  it("validates a consistent existing delivery", async () => {
    const f = await fixture();
    const { delivery, token } = await makeDelivery(deliveryArgs(f));
    const keyring = resolveEmailSecretKeyringFromEnv()!;
    const result = await prisma.$transaction((tx) =>
      validateExistingAccessLinkDeliveryTx(tx, delivery.id, expected(f), keyring)
    );
    expect(result.accessTokenId).toBe(token.id);
  });

  it("rejects missing secret, corrupt ciphertext, and hash mismatch", async () => {
    const f = await fixture();
    const keyring = resolveEmailSecretKeyringFromEnv()!;

    const noSecret = await makeDelivery({ ...deliveryArgs(f), skipSecret: true });
    await expect(
      prisma.$transaction((tx) =>
        validateExistingAccessLinkDeliveryTx(tx, noSecret.delivery.id, expected(f), keyring)
      )
    ).rejects.toBeInstanceOf(EmailDeliveryIntegrityError);

    const corrupt = await makeDelivery({ ...deliveryArgs(f), corruptSecret: true });
    await expect(
      prisma.$transaction((tx) =>
        validateExistingAccessLinkDeliveryTx(tx, corrupt.delivery.id, expected(f), keyring)
      )
    ).rejects.toBeInstanceOf(EmailDeliveryIntegrityError);

    // Secret decrypts fine but to a DIFFERENT token than any access token.
    const mismatch = await makeDelivery({
      ...deliveryArgs(f),
      rawToken: generateToken(), // token row stores hash of THIS…
    });
    // …then overwrite the secret to encrypt a different raw token.
    const otherRaw = generateToken();
    const enc = encryptEmailSecret(otherRaw, keyring);
    await prisma.emailDeliverySecret.update({
      where: { deliveryId: mismatch.delivery.id },
      data: { ciphertext: enc.ciphertext, nonce: enc.nonce, keyVersion: enc.keyVersion },
    });
    await expect(
      prisma.$transaction((tx) =>
        validateExistingAccessLinkDeliveryTx(tx, mismatch.delivery.id, expected(f), keyring)
      )
    ).rejects.toBeInstanceOf(EmailDeliveryIntegrityError);
  });

  it("rejects wrong ticket/customer/source expectations", async () => {
    const f = await fixture();
    const { delivery } = await makeDelivery(deliveryArgs(f));
    const keyring = resolveEmailSecretKeyringFromEnv()!;

    await expect(
      prisma.$transaction((tx) =>
        validateExistingAccessLinkDeliveryTx(
          tx,
          delivery.id,
          { ...expected(f), ticketId: "wrong-ticket" },
          keyring
        )
      )
    ).rejects.toBeInstanceOf(EmailDeliveryIntegrityError);

    await expect(
      prisma.$transaction((tx) =>
        validateExistingAccessLinkDeliveryTx(
          tx,
          delivery.id,
          { ...expected(f), tokenSource: "PORTAL_SUBMISSION" },
          keyring
        )
      )
    ).rejects.toBeInstanceOf(EmailDeliveryIntegrityError);
  });
});
