import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import request from "supertest";
import type { Express } from "express";
import type { Agent } from "supertest";
import { prisma } from "../../src/lib/prisma";
import { hashToken } from "../../src/lib/tokens";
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

async function registerOwner(overrides: Record<string, unknown> = {}) {
  const agent = request.agent(app);
  const body = {
    businessName: `Public Submit ${suffix()}`,
    ownerName: "Public Owner",
    email: `owner-${suffix()}@resolvex.test`,
    password: "password123",
    ...overrides,
  };
  const res = await send(agent, "post", "/api/v1/auth/register", body);
  if (res.status === 201) {
    trackCreatedUser(res.body.user.id);
    trackCreatedBusiness(res.body.business.id);
  }
  return { res, agent, body };
}

function submitTicket(
  slug: string,
  key: string,
  payload: unknown,
  ip?: string
) {
  let req = request(app)
    .post(`/api/v1/public/businesses/${slug}/tickets`)
    .set("Origin", ALLOWED_ORIGIN)
    .set("X-Forwarded-For", ip ?? uniqueClientIp())
    .set("Idempotency-Key", key);
  return req.send(payload as object);
}

function validPayload(overrides: Record<string, unknown> = {}): {
  name: string;
  email: string;
  subject: string;
  description: string;
  [key: string]: unknown;
} {
  return {
    name: "Public Customer",
    email: `customer-${suffix()}@example.com`,
    subject: "Need help",
    description: "Something is broken",
    ...overrides,
  };
}


async function ticketByReference(businessId: string, reference: string) {
  return prisma.ticket.findFirstOrThrow({ where: { businessId, reference } });
}

describe("public ticket submission", () => {
  it("creates customer, ticket, message, access token, audits and idempotency atomically", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id as string;
    const slug = owner.res.body.business.slug as string;
    const key = idemKey();
    const payload = validPayload({ email: `  Mixed@Example.COM `, category: "TECHNICAL" });

    const res = await submitTicket(slug, key, payload);
    expect(res.status).toBe(201);

    const ticketDto = res.body.ticket;
    expect(Object.keys(ticketDto).sort()).toEqual(
      ["category", "createdAt", "reference", "status", "subject", "updatedAt"].sort()
    );
    expect(ticketDto.reference).toMatch(/^RX-\d+$/);
    expect(ticketDto.subject).toBe("Need help");
    expect(ticketDto.category).toBe("TECHNICAL");
    expect(ticketDto.status).toBe("OPEN");
    // Phase 7A S3c (D-C2): the usable credential is never returned —
    // url is always null and delivery is exclusively "email".
    expect(res.body.access.url).toBeNull();
    expect(res.body.access.delivery).toBe("email");
    expect(Object.keys(res.body.access).sort()).toEqual(
      ["delivery", "expiresAt", "url"].sort()
    );
    const accessExpires = new Date(res.body.access.expiresAt as string).getTime();
    expect(accessExpires).toBeGreaterThan(Date.now() + 29 * DAY_MS);
    expect(accessExpires).toBeLessThan(Date.now() + 31 * DAY_MS);

    const responseJson = JSON.stringify(res.body);
    expect(responseJson).not.toContain("ticketId");
    expect(responseJson).not.toContain("businessId");
    expect(responseJson).not.toContain("customerId");
    expect(responseJson).not.toContain("priority");
    expect(responseJson).not.toContain("assignee");

    const ticket = await ticketByReference(businessId, ticketDto.reference);
    expect(ticket.priority).toBe("MEDIUM");
    expect(ticket.status).toBe("OPEN");
    expect(ticket.assigneeId).toBeNull();
    expect(ticket.createdByUserId).toBeNull();
    expect(ticket.description).toBe("Something is broken");

    const customer = await prisma.customer.findFirstOrThrow({
      where: { businessId, email: "mixed@example.com" },
    });
    expect(customer.name).toBe("Public Customer");
    expect(ticket.customerId).toBe(customer.id);

    const message = await prisma.message.findFirstOrThrow({
      where: { ticketId: ticket.id },
    });
    expect(message.senderType).toBe("CUSTOMER");
    expect(message.customerId).toBe(customer.id);
    expect(message.userId).toBeNull();
    expect(message.body).toBe("Something is broken");

    const accessToken = await prisma.customerAccessToken.findFirstOrThrow({
      where: { ticketId: ticket.id },
    });
    // The raw token was never disclosed — only its hash is persisted.
    expect(accessToken.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(accessToken.status).toBe("ACTIVE");
    expect(accessToken.source).toBe("PORTAL_SUBMISSION");
    expect(accessToken.customerId).toBe(customer.id);
    expect(accessToken.createdByUserId).toBeNull();
    expect(accessToken.expiresAt.getTime()).toBeGreaterThan(
      Date.now() + 29 * DAY_MS
    );
    expect(accessToken.expiresAt.getTime()).toBeLessThan(
      Date.now() + 31 * DAY_MS
    );

    const audits = await prisma.auditLog.findMany({
      where: { businessId, targetId: ticket.id },
      orderBy: { createdAt: "asc" },
    });
    expect(audits.map((a) => a.action)).toEqual([
      "TICKET_CREATED",
      "CUSTOMER_ACCESS_ISSUED",
    ]);
    for (const audit of audits) {
      expect(audit.actorCustomerId).toBe(customer.id);
      expect(audit.actorUserId).toBeNull();
    }
    const auditJson = JSON.stringify(audits.map((a) => a.metadata));
    expect(auditJson).not.toContain(accessToken.tokenHash);

    // S3c unverified path: verification token + delivery + encrypted
    // secret exist; NO access-link or confirmation delivery was created.
    const verificationToken =
      await prisma.customerEmailVerificationToken.findFirstOrThrow({
        where: { customerId: customer.id, businessId },
      });
    expect(verificationToken.targetEmail).toBe("mixed@example.com");
    expect(verificationToken.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(verificationToken.usedAt).toBeNull();
    expect(verificationToken.invalidatedAt).toBeNull();

    const deliveries = await prisma.emailDelivery.findMany({
      where: { businessId },
      select: {
        id: true,
        kind: true,
        idempotencyKey: true,
        ticketId: true,
        templateData: true,
      },
    });
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].kind).toBe("CUSTOMER_EMAIL_VERIFICATION");
    expect(deliveries[0].idempotencyKey).toBe(
      `email:verification:${customer.id}:${verificationToken.id}`
    );
    expect(deliveries[0].ticketId).toBeNull();
    const secret = await prisma.emailDeliverySecret.findUniqueOrThrow({
      where: { deliveryId: deliveries[0].id },
    });
    expect(secret.ciphertext.length).toBeGreaterThan(0);
    // The raw verification token must not appear anywhere in templateData.
    expect(JSON.stringify(deliveries[0].templateData)).not.toContain(
      verificationToken.tokenHash
    );

    const idempotency = await prisma.publicSubmissionIdempotency.findFirstOrThrow({
      where: { businessId, keyHash: hashToken(key) },
    });
    expect(idempotency.ticketId).toBe(ticket.id);
    expect(idempotency.keyHash).not.toBe(key);
    expect(idempotency.requestHash).toMatch(/^[0-9a-f]{64}$/);
    expect(idempotency.expiresAt.getTime()).toBeGreaterThan(Date.now() + 23 * 60 * 60 * 1000);
    expect(idempotency.expiresAt.getTime()).toBeLessThan(Date.now() + 25 * 60 * 60 * 1000);

    // Submission must not create a customer session.
    expect(
      await prisma.customerSession.count({ where: { businessId } })
    ).toBe(0);
  });

  it("replays the same key and payload with 200 and no access URL", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id as string;
    const slug = owner.res.body.business.slug as string;
    const key = idemKey();
    const payload = validPayload();

    const first = await submitTicket(slug, key, payload);
    expect(first.status).toBe(201);

    const replay = await submitTicket(slug, key, payload);
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual({
      duplicate: true,
      message: "This submission has already been processed.",
    });

    expect(await prisma.ticket.count({ where: { businessId } })).toBe(1);
    expect(await prisma.customer.count({ where: { businessId } })).toBe(1);
    expect(await prisma.message.count({ where: { ticket: { businessId } } })).toBe(1);
    expect(
      await prisma.customerAccessToken.count({ where: { businessId } })
    ).toBe(1);
    expect(
      await prisma.publicSubmissionIdempotency.count({ where: { businessId } })
    ).toBe(1);
  });

  it("returns 409 for the same key with a different payload", async () => {
    const owner = await registerOwner();
    const slug = owner.res.body.business.slug as string;
    const key = idemKey();
    const payload = validPayload();

    const first = await submitTicket(slug, key, payload);
    expect(first.status).toBe(201);

    const conflict = await submitTicket(slug, key, { ...payload, subject: "Changed" });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.message).toBe(
      "This submission conflicts with an existing request."
    );

    // Case/whitespace differences in email normalize to the same payload and
    // must replay as duplicates; a genuinely different normalized payload
    // conflicts instead.
    const normalizedSame = await submitTicket(slug, key, {
      ...payload,
      email: ` ${payload.email.toUpperCase()} `,
    });
    expect(normalizedSame.status).toBe(200);

    const conflictEmail = await submitTicket(slug, key, {
      ...payload,
      email: `other-${suffix()}@example.com`,
    });
    expect(conflictEmail.status).toBe(409);
  });

  it("validates the Idempotency-Key header and request body", async () => {
    const owner = await registerOwner();
    const slug = owner.res.body.business.slug as string;
    const path = `/api/v1/public/businesses/${slug}/tickets`;

    const missing = await request(app)
      .post(path)
      .set("Origin", ALLOWED_ORIGIN)
      .set("X-Forwarded-For", uniqueClientIp())
      .send(validPayload());
    expect(missing.status).toBe(400);

    const spaced = await request(app)
      .post(path)
      .set("Origin", ALLOWED_ORIGIN)
      .set("X-Forwarded-For", uniqueClientIp())
      .set("Idempotency-Key", " padded ")
      .send(validPayload());
    expect(spaced.status).toBe(400);

    const invalidBody = await submitTicket(slug, idemKey(), {
      ...validPayload(),
      priority: "URGENT",
    });
    expect(invalidBody.status).toBe(400);
    expect(invalidBody.body.error.code).toBe("VALIDATION_ERROR");

    const missingField = await submitTicket(slug, idemKey(), {
      name: "No Subject",
      email: "x@example.com",
    });
    expect(missingField.status).toBe(400);
  });

  it("returns the generic 404 for unknown and inactive businesses", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id as string;
    const slug = owner.res.body.business.slug as string;
    const payload = validPayload();

    const unknown = await submitTicket("no-such-business", idemKey(), payload);
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.message).toBe("This business is unavailable.");

    await prisma.business.update({
      where: { id: businessId },
      data: { isActive: false },
    });
    const inactive = await submitTicket(slug, idemKey(), payload);
    expect(inactive.status).toBe(404);
    expect(inactive.body.error.message).toBe("This business is unavailable.");
    expect(inactive.body.error.message).toBe(unknown.body.error.message);

    expect(await prisma.ticket.count({ where: { businessId } })).toBe(0);
  });

  it("rejects archived customers with the generic 400", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id as string;
    const slug = owner.res.body.business.slug as string;
    const email = `archived-${suffix()}@example.com`;

    const created = await send(owner.agent, "post", "/api/v1/customers", {
      name: "Archived Customer",
      email,
    });
    expect(created.status).toBe(201);
    const customerId = created.body.customer.customerId as string;
    const archived = await send(owner.agent, "post", `/api/v1/customers/${customerId}/archive`);
    expect(archived.status).toBe(200);

    const res = await submitTicket(slug, idemKey(), {
      name: "Archived Customer",
      email: ` ${email.toUpperCase()} `,
      subject: "Help",
      description: "Please help",
    });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe("Unable to process this submission.");
    expect(await prisma.ticket.count({ where: { businessId } })).toBe(0);
  });

  it("matches an existing active customer by normalized email within the business", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id as string;
    const slug = owner.res.body.business.slug as string;
    const email = `match-${suffix()}@example.com`;

    const created = await send(owner.agent, "post", "/api/v1/customers", {
      name: "Existing Customer",
      email: email.toUpperCase(),
    });
    expect(created.status).toBe(201);
    const customerId = created.body.customer.customerId as string;

    const first = await submitTicket(slug, idemKey(), {
      name: "Possibly Different Name",
      email: ` ${email.toUpperCase()} `,
      subject: "First",
      description: "First body",
    });
    expect(first.status).toBe(201);
    const firstTicket = await ticketByReference(businessId, first.body.ticket.reference);
    expect(firstTicket.customerId).toBe(customerId);

    const second = await submitTicket(slug, idemKey(), {
      name: "Existing Customer",
      email,
      subject: "Second",
      description: "Second body",
    });
    expect(second.status).toBe(201);
    const secondTicket = await ticketByReference(businessId, second.body.ticket.reference);
    expect(secondTicket.customerId).toBe(customerId);
    expect(await prisma.customer.count({ where: { businessId } })).toBe(1);
  });

  it("serializes concurrent identical submissions into one ticket", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id as string;
    const slug = owner.res.body.business.slug as string;
    const key = idemKey();
    const payload = validPayload();
    const ip = uniqueClientIp();

    const [a, b] = await Promise.all([
      submitTicket(slug, key, payload, ip),
      submitTicket(slug, key, payload, ip),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);

    const winner = a.status === 201 ? a : b;
    const loser = a.status === 201 ? b : a;
    expect(loser.body).toEqual({
      duplicate: true,
      message: "This submission has already been processed.",
    });

    const onlyTicket = await prisma.ticket.findFirstOrThrow({
      where: { businessId },
    });
    expect(winner.body.ticket.reference).toBe(onlyTicket.reference);
    expect(await prisma.ticket.count({ where: { businessId } })).toBe(1);
    expect(await prisma.customer.count({ where: { businessId } })).toBe(1);
    expect(
      await prisma.publicSubmissionIdempotency.count({ where: { businessId } })
    ).toBe(1);
    expect(
      await prisma.customerAccessToken.count({ where: { businessId } })
    ).toBe(1);
  });

  it("reuses an expired idempotency record for a fresh submission", async () => {
    const owner = await registerOwner();
    const businessId = owner.res.body.business.id as string;
    const slug = owner.res.body.business.slug as string;
    const key = idemKey();
    const payload = validPayload();

    const first = await submitTicket(slug, key, payload);
    expect(first.status).toBe(201);
    const firstReference = first.body.ticket.reference as string;

    await prisma.publicSubmissionIdempotency.updateMany({
      where: { businessId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const second = await submitTicket(slug, key, payload);
    expect(second.status).toBe(201);
    expect(second.body.ticket.reference).not.toBe(firstReference);
    expect("access" in second.body).toBe(true);
    expect(second.body.access.url).toBeNull();
    expect(second.body.access.delivery).toBe("email");

    const rows = await prisma.publicSubmissionIdempotency.findMany({
      where: { businessId },
    });
    expect(rows).toHaveLength(1);
    const secondTicket = await ticketByReference(
      businessId,
      second.body.ticket.reference
    );
    expect(rows[0].ticketId).toBe(secondTicket.id);
    expect(await prisma.ticket.count({ where: { businessId } })).toBe(2);
  });

  it("rate limits public submissions to 10 per 15 minutes per IP", async () => {
    const owner = await registerOwner();
    const slug = owner.res.body.business.slug as string;
    const ip = uniqueClientIp();

    for (let i = 0; i < 10; i += 1) {
      const res = await submitTicket(slug, idemKey(), validPayload(), ip);
      expect(res.status).toBe(201);
    }
    const limited = await submitTicket(slug, idemKey(), validPayload(), ip);
    expect(limited.status).toBe(429);
  });
});
