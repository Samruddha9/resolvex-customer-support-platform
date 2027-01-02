import { describe, it, expect, afterEach, afterAll, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "../../src/lib/prisma";
import {
  anonymizeEmailDelivery,
} from "../../src/lib/email-anonymization";
import {
  runEmailRetentionSweepOnce,
  deleteExpiredEmailDeliveryBatch,
  deleteExpiredWebhookEventBatch,
  deleteExpiredEmailAttemptBatch,
  EMAIL_RETENTION_LOCK_KEY,
} from "../../src/modules/email/retention-sweeper";
import {
  trackCreatedBusiness,
  cleanupTrackedRecords,
  disconnectPrisma,
} from "../helpers/db";

/**
 * Phase 7A S3f — retention sweeper + operator anonymization
 * (contract Rev 3.2 §16; D-S3f-1..6 + mandatory audit constraints).
 *
 * Backdating writes createdAt/receivedAt in the SAME UTC wall-digit
 * domain Prisma uses (@default(now()) client-side), matching the S2d
 * retention tests — a wrong domain would shift the 90-day boundary by
 * the session-TZ offset and fail the boundary assertions.
 * leaseUntil is written via SQL now() (worker claim domain), so live/
 * expired lease fixtures also use SQL now()±interval.
 */

const suffix = () => Math.random().toString(36).slice(2, 10);

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

async function createBusiness() {
  const business = await prisma.business.create({
    data: { name: `S3f ${suffix()}`, slug: `s3f-${suffix()}` },
  });
  trackCreatedBusiness(business.id);
  return business;
}

async function createDelivery(opts: {
  status?: "QUEUED" | "SENDING" | "SENT" | "FAILED_PERMANENT" | "SUPPRESSED";
  businessId?: string | null;
  legalHold?: boolean;
  recipientEmail?: string;
  templateData?: object | null;
  withSecret?: boolean;
  withRecipientRefs?: boolean;
} = {}) {
  const status = opts.status ?? "SENT";
  const delivery = await prisma.emailDelivery.create({
    data: {
      idempotencyKey: `s3f-${suffix()}`,
      kind: "STAFF_TICKET_CREATED",
      status,
      recipientEmail: opts.recipientEmail ?? `rcpt-${suffix()}@resolvex.test`,
      templateId: "staff-ticket-created",
      templateVersion: "v1",
      templateData: opts.templateData === undefined ? { k: "v" } : opts.templateData,
      businessId: opts.businessId ?? null,
      legalHold: opts.legalHold ?? false,
      sentAt: status === "SENT" || status === "FAILED_PERMANENT" || status === "SUPPRESSED" ? new Date() : null,
      terminalAt: ["SENT", "FAILED_PERMANENT", "SUPPRESSED"].includes(status) ? new Date() : null,
      recipientUserId: opts.withRecipientRefs ? `user-${suffix()}` : null,
      recipientCustomerId: opts.withRecipientRefs ? `cust-${suffix()}` : null,
      notificationId: opts.withRecipientRefs ? `notif-${suffix()}` : null,
    },
  });
  if (opts.withSecret ?? true) {
    await prisma.emailDeliverySecret.create({
      data: {
        deliveryId: delivery.id,
        ciphertext: "ct",
        nonce: "nn",
        keyVersion: "v1",
      },
    });
  }
  return delivery;
}

async function createAttempt(deliveryId: string, attemptNo = 1) {
  return prisma.emailDeliveryAttempt.create({
    data: {
      deliveryId,
      attemptNo,
      outcome: "SENT",
      startedAt: new Date(),
      finishedAt: new Date(),
    },
  });
}

async function createEvent(opts: {
  status?: "RECEIVED" | "PROCESSED" | "FAILED" | "IGNORED";
  eventType?: string;
  deliveryId?: string | null;
  businessId?: string | null;
}) {
  return prisma.emailWebhookEvent.create({
    data: {
      provider: "resend",
      providerEventId: `s3f-${suffix()}`,
      eventType: opts.eventType ?? "email.bounced",
      status: opts.status ?? "PROCESSED",
      deliveryId: opts.deliveryId ?? null,
      businessId: opts.businessId ?? null,
    },
  });
}

// ---------------------------------------------------------------------------
// Bulk fixtures for batch-budget proofs (createMany + single backdate)
// ---------------------------------------------------------------------------

/** Inserts n purge-eligible SENT deliveries backdated 100 days. */
async function bulkDeliveries(n: number, tok: string) {
  await prisma.emailDelivery.createMany({
    data: Array.from({ length: n }, (_, i) => ({
      idempotencyKey: `s3f-bulk-${tok}-d-${i}`,
      kind: "STAFF_TICKET_CREATED" as const,
      status: "SENT" as const,
      recipientEmail: `bulk-${tok}-${i}@resolvex.test`,
      templateId: "staff-ticket-created",
      templateVersion: "v1",
    })),
  });
  await prisma.$executeRaw`
    UPDATE "EmailDelivery"
    SET "createdAt" = (now() AT TIME ZONE 'UTC')::timestamp - interval '100 days'
    WHERE "idempotencyKey" LIKE ${`s3f-bulk-${tok}-d-%`}`;
}

/** Inserts n purge-eligible attempts (100 days old) under one delivery. */
async function bulkAttempts(deliveryId: string, n: number) {
  await prisma.emailDeliveryAttempt.createMany({
    data: Array.from({ length: n }, (_, i) => ({
      deliveryId,
      attemptNo: i + 1,
      outcome: "SENT" as const,
    })),
  });
  await prisma.$executeRaw`
    UPDATE "EmailDeliveryAttempt"
    SET "createdAt" = (now() AT TIME ZONE 'UTC')::timestamp - interval '100 days'
    WHERE "deliveryId" = ${deliveryId}`;
}

/** Inserts n purge-eligible webhook events backdated 100 days. */
async function bulkEvents(n: number, tok: string) {
  await prisma.emailWebhookEvent.createMany({
    data: Array.from({ length: n }, (_, i) => ({
      provider: "resend",
      providerEventId: `s3f-bulk-${tok}-e-${i}`,
      eventType: "email.bounced",
      status: "PROCESSED" as const,
    })),
  });
  await prisma.$executeRaw`
    UPDATE "EmailWebhookEvent"
    SET "receivedAt" = (now() AT TIME ZONE 'UTC')::timestamp - interval '100 days'
    WHERE "providerEventId" LIKE ${`s3f-bulk-${tok}-e-%`}`;
}

// ---------------------------------------------------------------------------
// Backdating helpers — UTC wall-digit domain for Prisma-written columns;
// SQL now() domain for leaseUntil (worker claim convention).
// ---------------------------------------------------------------------------

type AgeTable = "EmailDelivery" | "EmailWebhookEvent" | "EmailDeliveryAttempt";

async function backdate(
  table: AgeTable,
  id: string,
  column: "createdAt" | "receivedAt",
  intervalSql: string
) {
  const sql =
    table === "EmailDelivery"
      ? prisma.$executeRaw`UPDATE "EmailDelivery" SET ${column === "createdAt" ? Prisma.raw('"createdAt"') : Prisma.raw('"receivedAt"')} = (now() AT TIME ZONE 'UTC')::timestamp - (${intervalSql})::interval WHERE "id" = ${id}`
      : table === "EmailWebhookEvent"
        ? prisma.$executeRaw`UPDATE "EmailWebhookEvent" SET ${column === "createdAt" ? Prisma.raw('"createdAt"') : Prisma.raw('"receivedAt"')} = (now() AT TIME ZONE 'UTC')::timestamp - (${intervalSql})::interval WHERE "id" = ${id}`
        : prisma.$executeRaw`UPDATE "EmailDeliveryAttempt" SET "createdAt" = (now() AT TIME ZONE 'UTC')::timestamp - (${intervalSql})::interval WHERE "id" = ${id}`;
  return sql;
}

/** createdAt/receivedAt = UTC-now − 90d + deltaSeconds (boundary precision). */
async function boundaryAge(
  table: AgeTable,
  id: string,
  column: "createdAt" | "receivedAt",
  deltaSeconds: number
) {
  return prisma.$executeRaw`
    UPDATE ${Prisma.raw(`"${table}"`)}
    SET ${Prisma.raw(`"${column}"`)} =
      (now() AT TIME ZONE 'UTC')::timestamp
      - interval '90 days'
      + (${deltaSeconds})::float8 * interval '1 second'
    WHERE "id" = ${id}`;
}

/**
 * Sets claimedBy + leaseUntil in the workers' SQL-now() clock domain.
 * hoursFromNow > 0 ⇒ live lease; < 0 ⇒ expired; null ⇒ claimedBy set
 * with leaseUntil NULL (not actively held).
 */
async function setLease(
  table: "EmailDelivery" | "EmailWebhookEvent",
  id: string,
  hoursFromNow: number | null
) {
  if (hoursFromNow === null) {
    return prisma.$executeRaw`
      UPDATE ${Prisma.raw(`"${table}"`)}
      SET "claimedBy" = 's3f-worker', "leaseUntil" = NULL
      WHERE "id" = ${id}`;
  }
  return prisma.$executeRaw`
    UPDATE ${Prisma.raw(`"${table}"`)}
    SET "claimedBy" = 's3f-worker',
        "leaseUntil" = now() + (${hoursFromNow})::float8 * interval '1 hour'
    WHERE "id" = ${id}`;
}

// ---------------------------------------------------------------------------
// Cleanup
// ---------------------------------------------------------------------------

afterEach(async () => {
  await prisma.emailSuppression.deleteMany({
    where: {
      OR: [
        { sourceEvent: { providerEventId: { startsWith: "s3f-" } } },
        { emailHash: { startsWith: "s3f-" } },
      ],
    },
  });
  await prisma.emailWebhookEvent.deleteMany({
    where: { providerEventId: { startsWith: "s3f-" } },
  });
  await prisma.emailDeliveryAttempt.deleteMany({
    where: { delivery: { businessId: null } },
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
// §16.2/§16.3 — anonymization (D-S3f-1, D-S3f-4; constraints A/C)
// ---------------------------------------------------------------------------

describe("S3f anonymization", () => {
  it("anonymizes a terminal delivery atomically with the exact sentinel", async () => {
    const d = await createDelivery({ withRecipientRefs: true });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await anonymizeEmailDelivery(d.id);
      expect(res.outcome).toBe("ANONYMIZED");

      const after = await prisma.emailDelivery.findUniqueOrThrow({
        where: { id: d.id },
      });
      expect(after.recipientEmail).toBe(`anonymized:${d.id}`);
      expect(after.templateData).toBeNull();
      expect(after.recipientUserId).toBeNull();
      expect(after.recipientCustomerId).toBeNull();
      expect(after.notificationId).toBeNull();
      expect(after.anonymizedAt).not.toBeNull();
      // Non-PII fields preserved.
      expect(after.status).toBe("SENT");
      expect(after.templateId).toBe("staff-ticket-created");
      expect(after.idempotencyKey).toBe(d.idempotencyKey);
      expect(
        await prisma.emailDeliverySecret.findUnique({
          where: { deliveryId: d.id },
        })
      ).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it("emits a structured PII-free audit event only after commit", async () => {
    const d = await createDelivery({
      recipientEmail: `secret-${suffix()}@resolvex.test`,
    });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await anonymizeEmailDelivery(d.id);
      const auditCalls = spy.mock.calls
        .map((c) => String(c[0]))
        .filter((s) => s.includes("email_delivery_anonymized"));
      expect(auditCalls).toHaveLength(1);
      const evt = JSON.parse(auditCalls[0]);
      expect(evt.deliveryId).toBe(d.id);
      expect(evt.businessId).toBeNull();
      // Constraint C/D: no recipient address or erased PII anywhere.
      expect(auditCalls[0]).not.toContain("resolvex.test");
      expect(auditCalls[0]).not.toContain(d.recipientEmail);
    } finally {
      spy.mockRestore();
    }
  });

  it("is safely repeatable — second call is a no-op", async () => {
    const d = await createDelivery();
    const first = await anonymizeEmailDelivery(d.id);
    const second = await anonymizeEmailDelivery(d.id);
    expect(first.outcome).toBe("ANONYMIZED");
    expect(second.outcome).toBe("ALREADY_ANONYMIZED");
    const after = await prisma.emailDelivery.findUniqueOrThrow({
      where: { id: d.id },
    });
    expect(after.recipientEmail).toBe(`anonymized:${d.id}`);
  });

  it("serializes concurrent invocations — exactly one ANONYMIZED", async () => {
    const d = await createDelivery();
    const [a, b] = await Promise.all([
      anonymizeEmailDelivery(d.id),
      anonymizeEmailDelivery(d.id),
    ]);
    const outcomes = [a.outcome, b.outcome].sort();
    expect(outcomes).toEqual(["ALREADY_ANONYMIZED", "ANONYMIZED"]);
  });

  it("rejects QUEUED and SENDING deliveries with NOT_ELIGIBLE", async () => {
    const q = await createDelivery({ status: "QUEUED" });
    const s = await createDelivery({ status: "SENDING" });
    expect((await anonymizeEmailDelivery(q.id)).outcome).toBe("NOT_ELIGIBLE");
    expect((await anonymizeEmailDelivery(s.id)).outcome).toBe("NOT_ELIGIBLE");
    for (const d of [q, s]) {
      const after = await prisma.emailDelivery.findUniqueOrThrow({
        where: { id: d.id },
      });
      expect(after.anonymizedAt).toBeNull();
      expect(after.recipientEmail).not.toContain("anonymized:");
      expect(
        await prisma.emailDeliverySecret.findUnique({
          where: { deliveryId: d.id },
        })
      ).not.toBeNull();
    }
  });

  it("allows FAILED_PERMANENT and SUPPRESSED deliveries", async () => {
    const fp = await createDelivery({ status: "FAILED_PERMANENT" });
    const sp = await createDelivery({ status: "SUPPRESSED" });
    expect((await anonymizeEmailDelivery(fp.id)).outcome).toBe("ANONYMIZED");
    expect((await anonymizeEmailDelivery(sp.id)).outcome).toBe("ANONYMIZED");
  });

  it("anonymizes a legalHold delivery — hold blocks purge only (constraint A)", async () => {
    const d = await createDelivery({ legalHold: true });
    expect((await anonymizeEmailDelivery(d.id)).outcome).toBe("ANONYMIZED");
    const after = await prisma.emailDelivery.findUniqueOrThrow({
      where: { id: d.id },
    });
    expect(after.anonymizedAt).not.toBeNull();
    expect(after.legalHold).toBe(true);
  });

  it("returns NOT_FOUND for an unknown delivery", async () => {
    const res = await anonymizeEmailDelivery(`missing-${suffix()}`);
    expect(res.outcome).toBe("NOT_FOUND");
  });
});

// ---------------------------------------------------------------------------
// §16.4 — EmailDelivery purge eligibility
// ---------------------------------------------------------------------------

describe("S3f delivery purge", () => {
  it("purges only terminal deliveries strictly older than 90 days", async () => {
    const old = await createDelivery({ status: "SENT" });
    const boundaryIn = await createDelivery({ status: "SENT" });
    const boundaryOut = await createDelivery({ status: "SENT" });
    const recent = await createDelivery({ status: "SENT" });
    await backdate("EmailDelivery", old.id, "createdAt", "91 days");
    await boundaryAge("EmailDelivery", boundaryIn.id, "createdAt", 1);
    await boundaryAge("EmailDelivery", boundaryOut.id, "createdAt", -1);
    await backdate("EmailDelivery", recent.id, "createdAt", "30 days");

    await runEmailRetentionSweepOnce();

    expect(await prisma.emailDelivery.findUnique({ where: { id: old.id } })).toBeNull();
    expect(await prisma.emailDelivery.findUnique({ where: { id: boundaryOut.id } })).toBeNull();
    expect(await prisma.emailDelivery.findUnique({ where: { id: boundaryIn.id } })).not.toBeNull();
    expect(await prisma.emailDelivery.findUnique({ where: { id: recent.id } })).not.toBeNull();
  });

  it("never purges QUEUED or SENDING deliveries regardless of age", async () => {
    const q = await createDelivery({ status: "QUEUED" });
    const s = await createDelivery({ status: "SENDING" });
    await backdate("EmailDelivery", q.id, "createdAt", "120 days");
    await backdate("EmailDelivery", s.id, "createdAt", "120 days");

    await runEmailRetentionSweepOnce();

    expect(await prisma.emailDelivery.findUnique({ where: { id: q.id } })).not.toBeNull();
    expect(await prisma.emailDelivery.findUnique({ where: { id: s.id } })).not.toBeNull();
  });

  it("purges FAILED_PERMANENT and SUPPRESSED terminal deliveries", async () => {
    const fp = await createDelivery({ status: "FAILED_PERMANENT" });
    const sp = await createDelivery({ status: "SUPPRESSED" });
    await backdate("EmailDelivery", fp.id, "createdAt", "100 days");
    await backdate("EmailDelivery", sp.id, "createdAt", "100 days");

    await runEmailRetentionSweepOnce();

    expect(await prisma.emailDelivery.findUnique({ where: { id: fp.id } })).toBeNull();
    expect(await prisma.emailDelivery.findUnique({ where: { id: sp.id } })).toBeNull();
  });

  it("retains legalHold deliveries and their attempts", async () => {
    const d = await createDelivery({ legalHold: true });
    const attempt = await createAttempt(d.id);
    await backdate("EmailDelivery", d.id, "createdAt", "100 days");
    await backdate("EmailDeliveryAttempt", attempt.id, "createdAt", "100 days");

    await runEmailRetentionSweepOnce();

    expect(await prisma.emailDelivery.findUnique({ where: { id: d.id } })).not.toBeNull();
    expect(
      await prisma.emailDeliveryAttempt.findUnique({ where: { id: attempt.id } })
    ).not.toBeNull();
  });

  it("retains deliveries with a live lease; purges expired leases", async () => {
    const live = await createDelivery({ status: "SENT" });
    const expired = await createDelivery({ status: "SENT" });
    const claimedNoLease = await createDelivery({ status: "SENT" });
    for (const d of [live, expired, claimedNoLease]) {
      await backdate("EmailDelivery", d.id, "createdAt", "100 days");
    }
    await setLease("EmailDelivery", live.id, 1);
    await setLease("EmailDelivery", expired.id, -1);
    await setLease("EmailDelivery", claimedNoLease.id, null);

    await runEmailRetentionSweepOnce();

    expect(await prisma.emailDelivery.findUnique({ where: { id: live.id } })).not.toBeNull();
    expect(await prisma.emailDelivery.findUnique({ where: { id: expired.id } })).toBeNull();
    // claimedBy set but leaseUntil NULL ⇒ not actively held ⇒ purgeable.
    expect(await prisma.emailDelivery.findUnique({ where: { id: claimedNoLease.id } })).toBeNull();
  });

  it("purges attempts and secrets via delivery cascade", async () => {
    const d = await createDelivery();
    const a1 = await createAttempt(d.id, 1);
    const a2 = await createAttempt(d.id, 2);
    await backdate("EmailDelivery", d.id, "createdAt", "100 days");

    await runEmailRetentionSweepOnce();

    expect(await prisma.emailDelivery.findUnique({ where: { id: d.id } })).toBeNull();
    expect(await prisma.emailDeliveryAttempt.findUnique({ where: { id: a1.id } })).toBeNull();
    expect(await prisma.emailDeliveryAttempt.findUnique({ where: { id: a2.id } })).toBeNull();
    expect(
      await prisma.emailDeliverySecret.findUnique({ where: { deliveryId: d.id } })
    ).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// §16.4 — EmailWebhookEvent purge eligibility
// ---------------------------------------------------------------------------

describe("S3f webhook event purge", () => {
  it("purges every persisted status strictly older than 90 days", async () => {
    const statuses = ["RECEIVED", "PROCESSED", "FAILED", "IGNORED"] as const;
    const events = [];
    for (const status of statuses) {
      const e = await createEvent({ status });
      await backdate("EmailWebhookEvent", e.id, "receivedAt", "91 days");
      events.push(e);
    }
    const recent = await createEvent({ status: "PROCESSED" });
    await backdate("EmailWebhookEvent", recent.id, "receivedAt", "10 days");

    await runEmailRetentionSweepOnce();

    for (const e of events) {
      expect(await prisma.emailWebhookEvent.findUnique({ where: { id: e.id } })).toBeNull();
    }
    expect(await prisma.emailWebhookEvent.findUnique({ where: { id: recent.id } })).not.toBeNull();
  });

  it("excludes live-leased events; purges expired leases", async () => {
    const live = await createEvent({ status: "RECEIVED" });
    const expired = await createEvent({ status: "RECEIVED" });
    for (const e of [live, expired]) {
      await backdate("EmailWebhookEvent", e.id, "receivedAt", "100 days");
    }
    await setLease("EmailWebhookEvent", live.id, 1);
    await setLease("EmailWebhookEvent", expired.id, -1);

    await runEmailRetentionSweepOnce();

    expect(await prisma.emailWebhookEvent.findUnique({ where: { id: live.id } })).not.toBeNull();
    expect(await prisma.emailWebhookEvent.findUnique({ where: { id: expired.id } })).toBeNull();
  });

  it("purges webhook events strictly older than 90 days (±1s boundary)", async () => {
    const boundaryIn = await createEvent({ status: "PROCESSED" }); // 90d−1s → retained
    const boundaryOut = await createEvent({ status: "FAILED" }); // 90d+1s → purged
    const old = await createEvent({ status: "RECEIVED" });
    const recent = await createEvent({ status: "IGNORED" });
    await boundaryAge("EmailWebhookEvent", boundaryIn.id, "receivedAt", 1);
    await boundaryAge("EmailWebhookEvent", boundaryOut.id, "receivedAt", -1);
    await backdate("EmailWebhookEvent", old.id, "receivedAt", "91 days");
    await backdate("EmailWebhookEvent", recent.id, "receivedAt", "10 days");

    await runEmailRetentionSweepOnce();

    expect(await prisma.emailWebhookEvent.findUnique({ where: { id: boundaryIn.id } })).not.toBeNull();
    expect(await prisma.emailWebhookEvent.findUnique({ where: { id: boundaryOut.id } })).toBeNull();
    expect(await prisma.emailWebhookEvent.findUnique({ where: { id: old.id } })).toBeNull();
    expect(await prisma.emailWebhookEvent.findUnique({ where: { id: recent.id } })).not.toBeNull();
  });

  it("purges abandoned RECEIVED events — boundary is unconditional", async () => {
    const abandoned = await createEvent({ status: "RECEIVED" });
    await backdate("EmailWebhookEvent", abandoned.id, "receivedAt", "200 days");
    await runEmailRetentionSweepOnce();
    expect(await prisma.emailWebhookEvent.findUnique({ where: { id: abandoned.id } })).toBeNull();
  });

  it("preserves suppression rows via sourceEventId SetNull", async () => {
    const business = await createBusiness();
    const e = await createEvent({ status: "PROCESSED", businessId: business.id });
    await backdate("EmailWebhookEvent", e.id, "receivedAt", "100 days");
    const suppression = await prisma.emailSuppression.create({
      data: {
        emailHash: `s3f-${suffix()}`,
        scope: "NON_ESSENTIAL",
        reason: "BOUNCE",
        sourceEventId: e.id,
      },
    });
    // A 100-day-old suppression row itself must also survive (never
    // time-purged — D-B3).
    await prisma.$executeRaw`
      UPDATE "EmailSuppression" SET "createdAt" =
        (now() AT TIME ZONE 'UTC')::timestamp - interval '100 days'
      WHERE "id" = ${suppression.id}`;

    await runEmailRetentionSweepOnce();

    expect(await prisma.emailWebhookEvent.findUnique({ where: { id: e.id } })).toBeNull();
    const after = await prisma.emailSuppression.findUniqueOrThrow({
      where: { id: suppression.id },
    });
    expect(after.sourceEventId).toBeNull();
    expect(after.liftedAt).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// §16.4 — EmailDeliveryAttempt independent retention (D-S3f-3, constraint B)
// ---------------------------------------------------------------------------

describe("S3f attempt retention", () => {
  it("purges attempts >90d when parent is not under legal hold", async () => {
    const d = await createDelivery({ status: "SENT" });
    const old = await createAttempt(d.id, 1);
    const recent = await createAttempt(d.id, 2);
    // Delivery stays recent (<90d) so only the attempt clock matters.
    await backdate("EmailDeliveryAttempt", old.id, "createdAt", "100 days");
    await backdate("EmailDeliveryAttempt", recent.id, "createdAt", "10 days");

    await runEmailRetentionSweepOnce();

    expect(await prisma.emailDeliveryAttempt.findUnique({ where: { id: old.id } })).toBeNull();
    expect(await prisma.emailDeliveryAttempt.findUnique({ where: { id: recent.id } })).not.toBeNull();
    expect(await prisma.emailDelivery.findUnique({ where: { id: d.id } })).not.toBeNull();
  });

  it("retains attempts of a delivery with a live claim/lease (constraint B)", async () => {
    const d = await createDelivery({ status: "SENDING" });
    const attempt = await createAttempt(d.id);
    await backdate("EmailDeliveryAttempt", attempt.id, "createdAt", "100 days");
    await setLease("EmailDelivery", d.id, 1);

    await runEmailRetentionSweepOnce();

    expect(
      await prisma.emailDeliveryAttempt.findUnique({ where: { id: attempt.id } })
    ).not.toBeNull();
  });

  it("purges attempts strictly older than 90 days (±1s boundary)", async () => {
    // Recent parent delivery isolates the attempt clock.
    const d = await createDelivery({ status: "SENT" });
    const boundaryIn = await createAttempt(d.id, 1); // 90d−1s → retained
    const boundaryOut = await createAttempt(d.id, 2); // 90d+1s → purged
    const old = await createAttempt(d.id, 3);
    const recent = await createAttempt(d.id, 4);
    await boundaryAge("EmailDeliveryAttempt", boundaryIn.id, "createdAt", 1);
    await boundaryAge("EmailDeliveryAttempt", boundaryOut.id, "createdAt", -1);
    await backdate("EmailDeliveryAttempt", old.id, "createdAt", "91 days");
    await backdate("EmailDeliveryAttempt", recent.id, "createdAt", "10 days");

    await runEmailRetentionSweepOnce();

    const ids = [boundaryIn.id, boundaryOut.id, old.id, recent.id];
    const remaining = await prisma.emailDeliveryAttempt.findMany({
      where: { id: { in: ids } },
      select: { id: true },
    });
    const remainingIds = remaining.map((r) => r.id);
    expect(remainingIds).toEqual(
      expect.arrayContaining([boundaryIn.id, recent.id])
    );
    expect(remainingIds).not.toContain(boundaryOut.id);
    expect(remainingIds).not.toContain(old.id);
    expect(await prisma.emailDelivery.findUnique({ where: { id: d.id } })).not.toBeNull();
  });

  it("respects batch bounds", async () => {
    const d = await createDelivery({ status: "SENT" });
    for (let i = 1; i <= 5; i += 1) await createAttempt(d.id, i);
    for (const a of await prisma.emailDeliveryAttempt.findMany({
      where: { deliveryId: d.id },
    })) {
      await backdate("EmailDeliveryAttempt", a.id, "createdAt", "100 days");
    }
    // Delivery itself is recent → only the attempt phase can delete.
    expect(await deleteExpiredEmailAttemptBatch(2)).toBe(2);
    expect(await deleteExpiredEmailAttemptBatch(2)).toBe(2);
    expect(await deleteExpiredEmailAttemptBatch(2)).toBe(1);
    expect(await deleteExpiredEmailAttemptBatch(2)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Sweeper operations — lock, batching, recovery, idempotency
// ---------------------------------------------------------------------------

describe("S3f sweeper operations", () => {
  it("purges deliveries, events and attempts in one cycle", async () => {
    const d = await createDelivery({ status: "SENT" });
    const a = await createAttempt(d.id);
    const e = await createEvent({ status: "IGNORED" });
    await backdate("EmailDelivery", d.id, "createdAt", "100 days");
    await backdate("EmailWebhookEvent", e.id, "receivedAt", "100 days");

    await runEmailRetentionSweepOnce();

    expect(await prisma.emailDelivery.findUnique({ where: { id: d.id } })).toBeNull();
    expect(await prisma.emailDeliveryAttempt.findUnique({ where: { id: a.id } })).toBeNull();
    expect(await prisma.emailWebhookEvent.findUnique({ where: { id: e.id } })).toBeNull();
  });

  it("is idempotent across repeated sweeps", async () => {
    const d = await createDelivery({ status: "SENT" });
    const keep = await createDelivery({ status: "SENT" });
    await backdate("EmailDelivery", d.id, "createdAt", "100 days");
    await runEmailRetentionSweepOnce();
    await runEmailRetentionSweepOnce();
    expect(await prisma.emailDelivery.findUnique({ where: { id: d.id } })).toBeNull();
    expect(await prisma.emailDelivery.findUnique({ where: { id: keep.id } })).not.toBeNull();
  });

  it("skips the cycle while another runner holds advisory lock 6_421_008", async () => {
    const d = await createDelivery({ status: "SENT" });
    await backdate("EmailDelivery", d.id, "createdAt", "100 days");

    await prisma.$transaction(async (tx) => {
      const lock = await tx.$queryRaw<[{ pg_try_advisory_xact_lock: boolean }]>`
        SELECT pg_try_advisory_xact_lock(${EMAIL_RETENTION_LOCK_KEY})
          AS "pg_try_advisory_xact_lock"`;
      expect(lock[0].pg_try_advisory_xact_lock).toBe(true);
      await runEmailRetentionSweepOnce();
      expect(await prisma.emailDelivery.findUnique({ where: { id: d.id } })).not.toBeNull();
    });

    await runEmailRetentionSweepOnce();
    expect(await prisma.emailDelivery.findUnique({ where: { id: d.id } })).toBeNull();
  });

  it("recovers after a failed sweep cycle", async () => {
    const d = await createDelivery({ status: "SENT" });
    await backdate("EmailDelivery", d.id, "createdAt", "100 days");

    const spy = vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(new Error("db down"));
    await expect(runEmailRetentionSweepOnce()).resolves.toBeUndefined();
    spy.mockRestore();

    await runEmailRetentionSweepOnce();
    expect(await prisma.emailDelivery.findUnique({ where: { id: d.id } })).toBeNull();
  });

  it("serializes concurrent sweep cycles via the advisory lock", async () => {
    const ds = await Promise.all(
      Array.from({ length: 3 }, () => createDelivery({ status: "SENT" }))
    );
    for (const d of ds) {
      await backdate("EmailDelivery", d.id, "createdAt", "100 days");
    }
    await Promise.all([
      runEmailRetentionSweepOnce(),
      runEmailRetentionSweepOnce(),
      runEmailRetentionSweepOnce(),
    ]);
    for (const d of ds) {
      expect(await prisma.emailDelivery.findUnique({ where: { id: d.id } })).toBeNull();
    }
  });

  it("respects delivery batch bounds", async () => {
    const ds = await Promise.all(
      Array.from({ length: 5 }, () => createDelivery({ status: "SENT" }))
    );
    for (const d of ds) {
      await backdate("EmailDelivery", d.id, "createdAt", "100 days");
    }
    expect(await deleteExpiredEmailDeliveryBatch(2)).toBe(2);
    expect(await deleteExpiredEmailDeliveryBatch(2)).toBe(2);
    expect(await deleteExpiredEmailDeliveryBatch(2)).toBe(1);
    expect(await deleteExpiredEmailDeliveryBatch(2)).toBe(0);
  });

  it("shares one 20-batch / 10,000-row budget across all phases per cycle", async () => {
    const tok = suffix();
    // 10,100 eligible deliveries exceed the 10,000-row cap (needs 21
    // batches); 600 eligible attempts (under a recent parent) and 600
    // eligible events prove the budget is shared and that an exhausted
    // budget starves later phases.
    await bulkDeliveries(10_100, tok);
    const parent = await createDelivery({ status: "SENT" }); // recent — survives
    await bulkAttempts(parent.id, 600);
    await bulkEvents(600, tok);

    // Cycle 1: deliveries consume the entire shared budget.
    await runEmailRetentionSweepOnce();

    const dPrefix = `s3f-bulk-${tok}-d-`;
    const ePrefix = `s3f-bulk-${tok}-e-`;
    // Exactly 10,000 of 10,100 deliveries deleted (20 batches × 500).
    expect(
      await prisma.emailDelivery.count({
        where: { idempotencyKey: { startsWith: dPrefix } },
      })
    ).toBe(100);
    // Budget exhausted ⇒ attempt and event phases ran zero batches.
    expect(
      await prisma.emailDeliveryAttempt.count({ where: { deliveryId: parent.id } })
    ).toBe(600);
    expect(
      await prisma.emailWebhookEvent.count({
        where: { providerEventId: { startsWith: ePrefix } },
      })
    ).toBe(600);

    // Cycle 2: fresh budget drains the remainder (100d + 600a + 600e
    // needs only 1+2+2 = 5 batches).
    await runEmailRetentionSweepOnce();

    expect(
      await prisma.emailDelivery.count({
        where: { idempotencyKey: { startsWith: dPrefix } },
      })
    ).toBe(0);
    expect(
      await prisma.emailDeliveryAttempt.count({ where: { deliveryId: parent.id } })
    ).toBe(0);
    expect(
      await prisma.emailWebhookEvent.count({
        where: { providerEventId: { startsWith: ePrefix } },
      })
    ).toBe(0);
    // Recent parent delivery untouched throughout.
    expect(await prisma.emailDelivery.findUnique({ where: { id: parent.id } })).not.toBeNull();
  }, 300_000);

  it("respects webhook-event batch bounds", async () => {
    const es = await Promise.all(
      Array.from({ length: 5 }, () => createEvent({ status: "PROCESSED" }))
    );
    for (const e of es) {
      await backdate("EmailWebhookEvent", e.id, "receivedAt", "100 days");
    }
    expect(await deleteExpiredWebhookEventBatch(2)).toBe(2);
    expect(await deleteExpiredWebhookEventBatch(2)).toBe(2);
    expect(await deleteExpiredWebhookEventBatch(2)).toBe(1);
    expect(await deleteExpiredWebhookEventBatch(2)).toBe(0);
  });
});
