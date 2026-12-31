import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import request from "supertest";
import type { Express } from "express";
import type { Agent } from "supertest";
import { mkdtemp, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { createHash } from "node:crypto";
import type { Request } from "express";
import { prisma } from "../../src/lib/prisma";
import { env } from "../../src/config/env";
import { createTestApp, uniqueClientIp } from "../helpers/app";
import {
  trackCreatedUser,
  trackCreatedBusiness,
  cleanupTrackedRecords,
  disconnectPrisma,
} from "../helpers/db";
import {
  LocalFsProvider,
  PrismaAuthorityResolver,
  StorageService,
  generateStorageKey,
} from "../../src/integrations/storage";
import { setStorageServiceForTests } from "../../src/modules/attachments/storage-runtime";
import { runUploadExpirySweepOnce } from "../../src/modules/attachments/expiry-sweeper";
import { spoolMultipart } from "../../src/modules/attachments/multipart";
import { chargeOrphan, newCuid, sr } from "../../src/modules/attachments/protocols";

const ALLOWED_ORIGIN = "http://localhost:5173";
const QUARANTINE_AUDIT_FAIL_FN = "resolvex_inject_failure_quarantine_audit";

let app: Express;
let storageRoot: string;
let realStorageService: StorageService;

// Minimal valid PNG fixture (same shape as validation-pipeline tests).
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from([0, 0, 0, 13]), Buffer.from("IHDR"), Buffer.alloc(13),
  Buffer.from([0, 0, 0, 0]), Buffer.from("IEND"), Buffer.from([0xae, 0x42, 0x60, 0x82]),
]);
const TXT = Buffer.from("hello attachment world\n");

const suffix = () => Math.random().toString(36).slice(2, 10);
const idemKey = () => `key-${suffix()}-${suffix()}-${suffix()}`;

beforeAll(async () => {
  app = createTestApp();
  storageRoot = await mkdtemp(join(tmpdir(), "resolvex-6d4-"));
  const provider = await LocalFsProvider.create(storageRoot, { opObservationIntervalMs: 1_000 });
  realStorageService = new StorageService(provider, new PrismaAuthorityResolver());
  setStorageServiceForTests(realStorageService);
  await prisma.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION ${QUARANTINE_AUDIT_FAIL_FN}() RETURNS trigger AS $$
    BEGIN RAISE EXCEPTION 'injected quarantine-audit fault'; END;
    $$ LANGUAGE plpgsql
  `);
});

afterEach(async () => {
  await prisma
    .$executeRawUnsafe(`DROP TRIGGER IF EXISTS trg_fail_quar_audit ON "AuditLog"`)
    .catch(() => undefined);
  (env as { attachmentQuotaDefaultBytes?: string }).attachmentQuotaDefaultBytes =
    process.env.ATTACHMENT_QUOTA_DEFAULT_BYTES;
  setStorageServiceForTests(realStorageService);
  await cleanupTrackedRecords();
});

afterAll(async () => {
  await prisma
    .$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${QUARANTINE_AUDIT_FAIL_FN}()`)
    .catch(() => undefined);
  setStorageServiceForTests(null);
  await rm(storageRoot, { recursive: true, force: true }).catch(() => undefined);
  await disconnectPrisma();
});

function send(agent: Agent, method: "get" | "post" | "patch", path: string, body?: unknown) {
  let req = agent[method](path).set("X-Forwarded-For", uniqueClientIp());
  if (method !== "get") req = req.set("Origin", ALLOWED_ORIGIN);
  return body === undefined ? req : req.send(body as object);
}

interface StaffWorkspace {
  agent: Agent;
  businessId: string;
  ownerUserId: string;
}

async function registerOwner(): Promise<StaffWorkspace> {
  const agent = request.agent(app);
  const res = await send(agent, "post", "/api/v1/auth/register", {
    businessName: `Uploads ${suffix()}`,
    ownerName: "Upload Owner",
    email: `owner-${suffix()}@resolvex.test`,
    password: "password123",
  });
  expect(res.status).toBe(201);
  trackCreatedUser(res.body.user.id);
  trackCreatedBusiness(res.body.business.id);
  return {
    agent,
    businessId: res.body.business.id as string,
    ownerUserId: res.body.user.id as string,
  };
}

async function createTicketWithMessage(ws: StaffWorkspace) {
  const customer = await prisma.customer.create({
    data: {
      businessId: ws.businessId,
      name: `Customer ${suffix()}`,
      email: `cust-${suffix()}@example.com`,
    },
  });
  const ticket = await prisma.ticket.create({
    data: {
      businessId: ws.businessId,
      customerId: customer.id,
      reference: `RX-U${suffix()}`,
      subject: "Upload ticket",
      description: "desc",
    },
  });
  const staffMessage = await prisma.message.create({
    data: {
      ticketId: ticket.id,
      senderType: "STAFF",
      userId: ws.ownerUserId,
      body: "staff message",
    },
  });
  const customerMessage = await prisma.message.create({
    data: {
      ticketId: ticket.id,
      senderType: "CUSTOMER",
      customerId: customer.id,
      body: "customer message",
    },
  });
  const note = await prisma.internalNote.create({
    data: { businessId: ws.businessId, ticketId: ticket.id, authorUserId: ws.ownerUserId, body: "note" },
  });
  return { ticket, customer, staffMessage, customerMessage, note };
}

function uploadReq(
  agent: Agent,
  path: string,
  files: { name: string; contentType: string; data: Buffer }[],
  key: string = idemKey()
) {
  let req = agent
    .post(path)
    .set("Origin", ALLOWED_ORIGIN)
    .set("X-Forwarded-For", uniqueClientIp())
    .set("Idempotency-Key", key);
  for (const f of files) {
    req = req.attach("files", f.data, { filename: f.name, contentType: f.contentType });
  }
  return req;
}

const staffMessagePath = (t: string, m: string) =>
  `/api/v1/tickets/${t}/messages/${m}/attachments`;
const staffNotePath = (t: string, n: string) =>
  `/api/v1/tickets/${t}/notes/${n}/attachments`;

describe("6D.4 staff message upload — happy path", () => {
  it("uploads a PNG, commits attachment + audit quartet, converts reservation to used", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);

    const res = await uploadReq(ws.agent, staffMessagePath(ticket.id, staffMessage.id), [
      { name: "photo.png", contentType: "image/png", data: PNG },
    ]);
    expect(res.status).toBe(201);
    expect(res.body.attachments).toHaveLength(1);
    expect(res.body.attachments[0].scanStatus).toBe("PENDING");
    expect(res.body.attachments[0].storageStatus).toBe("QUARANTINED");
    expect(res.body.attachments[0].downloadAvailable).toBe(false);
    expect(res.body.idempotency.replayed).toBe(false);
    expect(res.body.parent).toEqual({
      type: "MESSAGE",
      id: staffMessage.id,
      ticketId: ticket.id,
    });

    const att = await prisma.attachment.findUniqueOrThrow({
      where: { id: res.body.attachments[0].id },
    });
    expect(att.businessId).toBe(ws.businessId);
    expect(att.messageId).toBe(staffMessage.id);
    expect(att.uploadedByUserId).toBe(ws.ownerUserId);
    expect(att.scanStatus).toBe("PENDING");
    expect(att.storageStatus).toBe("QUARANTINED");

    const audits = await prisma.auditLog.findMany({
      where: { businessId: ws.businessId, targetId: { in: [ticket.id, att.id] } },
      orderBy: { createdAt: "asc" },
    });
    const actions = audits.map((a) => a.action);
    expect(actions).toContain("ATTACHMENT_UPLOAD_REQUESTED");
    expect(actions).toContain("ATTACHMENT_UPLOAD_ACCEPTED");
    expect(actions).toContain("ATTACHMENT_QUARANTINED");
    const quar = audits.find((a) => a.action === "ATTACHMENT_QUARANTINED");
    expect(quar?.targetType).toBe("ATTACHMENT");
    expect(quar?.targetId).toBe(att.id);
    expect(quar?.actorUserId).toBe(ws.ownerUserId);

    const usage = await prisma.businessAttachmentUsage.findUniqueOrThrow({
      where: { businessId: ws.businessId },
    });
    expect(Number(usage.usedBytes)).toBe(PNG.length);
    expect(Number(usage.reservedBytes)).toBe(0);

    const attempt = await prisma.attachmentUploadAttempt.findFirstOrThrow({
      where: { businessId: ws.businessId },
    });
    expect(attempt.status).toBe("COMPLETED");
    const reservation = await prisma.attachmentStorageReservation.findUniqueOrThrow({
      where: { attemptId: attempt.id },
    });
    expect(reservation.status).toBe("COMMITTED");
    expect(Number(reservation.bytes)).toBe(PNG.length);

    // Physical quarantine object exists: registry key bound to the attachment.
    const registry = await prisma.storageObjectKey.findFirst({
      where: { businessId: ws.businessId },
    });
    expect(registry?.key).toBe(att.storageKey);
    expect(registry?.boundAttachmentId === null || registry?.boundAttachmentId === att.id).toBe(true);
  });

  it("uploads to an internal note parent", async () => {
    const ws = await registerOwner();
    const { ticket, note } = await createTicketWithMessage(ws);
    const res = await uploadReq(ws.agent, staffNotePath(ticket.id, note.id), [
      { name: "note.txt", contentType: "text/plain", data: TXT },
    ]);
    expect(res.status).toBe(201);
    expect(res.body.parent.type).toBe("INTERNAL_NOTE");
    const att = await prisma.attachment.findUniqueOrThrow({
      where: { id: res.body.attachments[0].id },
    });
    expect(att.internalNoteId).toBe(note.id);
    expect(att.messageId).toBeNull();
  });

  it("accepts a customer-authored message as staff parent (C-6.1)", async () => {
    const ws = await registerOwner();
    const { ticket, customerMessage } = await createTicketWithMessage(ws);
    const res = await uploadReq(ws.agent, staffMessagePath(ticket.id, customerMessage.id), [
      { name: "reply.png", contentType: "image/png", data: PNG },
    ]);
    expect(res.status).toBe(201);
    const att = await prisma.attachment.findUniqueOrThrow({
      where: { id: res.body.attachments[0].id },
    });
    expect(att.messageId).toBe(customerMessage.id);
  });
});

describe("6D.4 idempotency", () => {
  it("replays identical 201 + attachment IDs for same key + payload", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const key = idemKey();
    const path = staffMessagePath(ticket.id, staffMessage.id);

    const first = await uploadReq(ws.agent, path, [
      { name: "a.png", contentType: "image/png", data: PNG },
    ], key);
    expect(first.status).toBe(201);

    const second = await uploadReq(ws.agent, path, [
      { name: "a.png", contentType: "image/png", data: PNG },
    ], key);
    expect(second.status).toBe(201);
    expect(second.body.idempotency.replayed).toBe(true);
    expect(second.body.attachments[0].id).toBe(first.body.attachments[0].id);

    const count = await prisma.attachment.count({ where: { businessId: ws.businessId } });
    expect(count).toBe(1);
  });

  it("returns existing state for same key + different payload (never new attempt)", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const key = idemKey();
    const path = staffMessagePath(ticket.id, staffMessage.id);

    const first = await uploadReq(ws.agent, path, [
      { name: "a.png", contentType: "image/png", data: PNG },
    ], key);
    expect(first.status).toBe(201);

    const other = await uploadReq(ws.agent, path, [
      { name: "b.txt", contentType: "text/plain", data: TXT },
    ], key);
    expect(other.status).toBe(201);
    expect(other.body.idempotency.replayed).toBe(true);
    expect(other.body.attachments[0].id).toBe(first.body.attachments[0].id);

    const count = await prisma.attachment.count({ where: { businessId: ws.businessId } });
    expect(count).toBe(1);
  });
});

describe("6D.4 rejection matrix", () => {
  it("rejects non-multipart content type", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const res = await ws.agent
      .post(staffMessagePath(ticket.id, staffMessage.id))
      .set("Origin", ALLOWED_ORIGIN)
      .set("X-Forwarded-For", uniqueClientIp())
      .set("Idempotency-Key", idemKey())
      .set("Content-Type", "application/json")
      .send({});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("ATTACHMENT_INVALID_CONTENT_TYPE");
  });

  it("rejects missing/invalid Idempotency-Key", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const res = await ws.agent
      .post(staffMessagePath(ticket.id, staffMessage.id))
      .set("Origin", ALLOWED_ORIGIN)
      .set("X-Forwarded-For", uniqueClientIp())
      .attach("files", PNG, { filename: "a.png", contentType: "image/png" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("ATTACHMENT_IDEMPOTENCY_KEY_INVALID");
  });

  it("rejects text fields and unknown parts", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const res = await ws.agent
      .post(staffMessagePath(ticket.id, staffMessage.id))
      .set("Origin", ALLOWED_ORIGIN)
      .set("X-Forwarded-For", uniqueClientIp())
      .set("Idempotency-Key", idemKey())
      .field("note", "smuggled")
      .attach("files", PNG, { filename: "a.png", contentType: "image/png" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("ATTACHMENT_UNSUPPORTED_FIELD");
  });

  it("rejects invalid file content (fail-closed validation)", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const bad = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]); // MZ exe
    const res = await uploadReq(ws.agent, staffMessagePath(ticket.id, staffMessage.id), [
      { name: "evil.exe", contentType: "application/x-msdownload", data: bad },
    ]);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("ATTACHMENT_INVALID_FILE");
    // Pre-S1 rejection → no idempotency/attempt rows.
    const attempts = await prisma.attachmentUploadAttempt.count({
      where: { businessId: ws.businessId },
    });
    expect(attempts).toBe(0);
  });

  it("rejects more than 5 file parts", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const files = Array.from({ length: 6 }, (_, i) => ({
      name: `f${i}.png`,
      contentType: "image/png",
      data: PNG,
    }));
    const res = await uploadReq(ws.agent, staffMessagePath(ticket.id, staffMessage.id), files);
    expect([413, 400]).toContain(res.status);
  });

  it("404s on cross-business / unknown parents", async () => {
    const ws1 = await registerOwner();
    const ws2 = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws1);
    const res = await uploadReq(ws2.agent, staffMessagePath(ticket.id, staffMessage.id), [
      { name: "a.png", contentType: "image/png", data: PNG },
    ]);
    expect(res.status).toBe(404);
  });
});

describe("6D.4 quota (OI-1)", () => {
  it("fails closed 503 when global quota env is missing", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    (env as { attachmentQuotaDefaultBytes?: string }).attachmentQuotaDefaultBytes = undefined;
    const res = await uploadReq(ws.agent, staffMessagePath(ticket.id, staffMessage.id), [
      { name: "a.png", contentType: "image/png", data: PNG },
    ]);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("ATTACHMENT_SUBSYSTEM_UNAVAILABLE");
  });

  it("fails closed 503 when global quota env is malformed", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    (env as { attachmentQuotaDefaultBytes?: string }).attachmentQuotaDefaultBytes = "not-a-number";
    const res = await uploadReq(ws.agent, staffMessagePath(ticket.id, staffMessage.id), [
      { name: "a.png", contentType: "image/png", data: PNG },
    ]);
    expect(res.status).toBe(503);
  });

  it("returns 507 when effective quota is exhausted", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    (env as { attachmentQuotaDefaultBytes?: string }).attachmentQuotaDefaultBytes = "10";
    const res = await uploadReq(ws.agent, staffMessagePath(ticket.id, staffMessage.id), [
      { name: "a.png", contentType: "image/png", data: PNG },
    ]);
    expect(res.status).toBe(507);
    expect(res.body.error.code).toBe("ATTACHMENT_QUOTA_EXCEEDED");
    // S1F recorded the deterministic failure.
    const idem = await prisma.attachmentUploadIdempotency.findFirst({
      where: { businessId: ws.businessId },
    });
    expect(idem?.status).toBe("FAILED");
  });

  it("honors a valid per-business override", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const gib = 1024n * 1024n * 1024n;
    await prisma.business.update({
      where: { id: ws.businessId },
      data: { attachmentQuotaBytes: 2n * gib },
    });
    const res = await uploadReq(ws.agent, staffMessagePath(ticket.id, staffMessage.id), [
      { name: "a.png", contentType: "image/png", data: PNG },
    ]);
    expect(res.status).toBe(201);
  });

  it("rejects out-of-range override fail-closed", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    await prisma.business.update({
      where: { id: ws.businessId },
      data: { attachmentQuotaBytes: 512n * 1024n * 1024n }, // 512 MiB < 1 GiB min
    });
    const res = await uploadReq(ws.agent, staffMessagePath(ticket.id, staffMessage.id), [
      { name: "a.png", contentType: "image/png", data: PNG },
    ]);
    expect(res.status).toBe(503);
  });
});

describe("6D.4 S3 atomicity + orphan compensation (Q4/Q5)", () => {
  it("rolls back S3 on QUARANTINED audit failure; creates charged cleanup record; no attachment rows", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER trg_fail_quar_audit BEFORE INSERT ON "AuditLog"
      FOR EACH ROW WHEN (NEW."action" = 'ATTACHMENT_QUARANTINED')
      EXECUTE FUNCTION ${QUARANTINE_AUDIT_FAIL_FN}()
    `);

    const res = await uploadReq(ws.agent, staffMessagePath(ticket.id, staffMessage.id), [
      { name: "a.png", contentType: "image/png", data: PNG },
    ]);
    // Injected trigger fault surfaces as a Prisma error → 500 (fail closed);
    // compensation still ran — assert durable state below.
    expect([500, 503]).toContain(res.status);

    // S3 rolled back: no Attachment, idempotency FAILED via S4, attempt FAILED.
    const attCount = await prisma.attachment.count({ where: { businessId: ws.businessId } });
    expect(attCount).toBe(0);
    const attempt = await prisma.attachmentUploadAttempt.findFirstOrThrow({
      where: { businessId: ws.businessId },
    });
    expect(["FAILED", "PROCESSING", "EXPIRED"]).toContain(attempt.status);
    const idem = await prisma.attachmentUploadIdempotency.findFirstOrThrow({
      where: { businessId: ws.businessId },
    });
    expect(idem.status).toBe("FAILED");

    // Durable cleanup record exists (charged) — physical deletion is 6D.5.
    const cleanup = await prisma.attachmentCleanupRecord.findFirst({
      where: { businessId: ws.businessId },
    });
    expect(cleanup).not.toBeNull();
    expect(cleanup!.status).toBe("PENDING");
    expect(cleanup!.chargedToUsage).toBe(true);

    // Quarantine orphan was charged to usage exactly once.
    const usage = await prisma.businessAttachmentUsage.findUniqueOrThrow({
      where: { businessId: ws.businessId },
    });
    expect(Number(usage.usedBytes)).toBe(PNG.length);
    expect(Number(usage.reservedBytes)).toBe(0);
  });
});

describe("6D.4 customer upload route", () => {
  it("uploads to own customer reply; rejects staff-message parent", async () => {
    const ws = await registerOwner();
    const slug = (
      await prisma.business.findUniqueOrThrow({ where: { id: ws.businessId } })
    ).slug;

    // Public submission → access token → portal session.
    const submit = await request(app)
      .post(`/api/v1/public/businesses/${slug}/tickets`)
      .set("Origin", ALLOWED_ORIGIN)
      .set("X-Forwarded-For", uniqueClientIp())
      .set("Idempotency-Key", idemKey())
      .send({
        name: "Portal Customer",
        email: `portal-${suffix()}@example.com`,
        subject: "Portal upload",
        description: "portal description",
      });
    expect(submit.status).toBe(201);
    const token = new URL(submit.body.access.url as string).searchParams.get("token")!;
    const exchange = await request(app)
      .post("/api/v1/portal/session/exchange")
      .set("Origin", ALLOWED_ORIGIN)
      .set("X-Forwarded-For", uniqueClientIp())
      .send({ token });
    expect(exchange.status).toBe(200);
    const setCookie = exchange.headers["set-cookie"];
    const cookies = Array.isArray(setCookie) ? setCookie : [setCookie];
    const sessionCookie = cookies.find((c) =>
      c.startsWith(`${env.customerSessionCookieName}=`)
    )!;
    const sessionToken = sessionCookie.match(
      new RegExp(`${env.customerSessionCookieName}=([^;]+)`)
    )![1];
    const ticketId = exchange.body.ticketId as string;
    const customer = await prisma.customer.findFirstOrThrow({
      where: { businessId: ws.businessId },
    });

    const customerMessage = await prisma.message.create({
      data: {
        ticketId,
        senderType: "CUSTOMER",
        customerId: customer.id,
        body: "customer reply",
      },
    });
    const staffMessage = await prisma.message.create({
      data: { ticketId, senderType: "STAFF", userId: ws.ownerUserId, body: "staff" },
    });

    const portalPath = (m: string) =>
      `/api/v1/portal/tickets/${ticketId}/messages/${m}/attachments`;
    const upload = (mid: string) =>
      request(app)
        .post(portalPath(mid))
        .set("Origin", ALLOWED_ORIGIN)
        .set("X-Forwarded-For", uniqueClientIp())
        .set("Cookie", `${env.customerSessionCookieName}=${sessionToken}`)
        .set("Idempotency-Key", idemKey())
        .attach("files", PNG, { filename: "p.png", contentType: "image/png" });

    const ok = await upload(customerMessage.id);
    expect(ok.status).toBe(201);
    const att = await prisma.attachment.findUniqueOrThrow({
      where: { id: ok.body.attachments[0].id },
    });
    expect(att.uploadedByCustomerId).toBe(customer.id);
    expect(att.uploadedByUserId).toBeNull();

    // Customer cannot attach to a staff message (C-6.2).
    const denied = await upload(staffMessage.id);
    expect(denied.status).toBe(404);
  });
});

describe("6D.4 expiry sweep (S10/S5)", () => {
  it("releases reservation for expired attempt with no physical file", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    // Simulate an abandoned attempt: expired lease + ACTIVE reservation.
    const kid = (
      await prisma.attachmentUploadIdempotency.create({
        data: {
          businessId: ws.businessId,
          actorKey: `STAFF:${ws.ownerUserId}`,
          actorUserId: ws.ownerUserId,
          parentType: "MESSAGE",
          parentId: staffMessage.id,
          keyHash: createHash("sha256").update(idemKey()).digest("hex"),
          status: "PROCESSING",
          expiresAt: new Date(Date.now() + 86_400_000),
        },
      })
    ).id;
    const aid = `c${suffix().replace(/[^a-z0-9]/g, "").slice(0, 24).padEnd(24, "0")}`;
    await prisma.attachmentUploadAttempt.create({
      data: {
        id: aid,
        idempotencyKeyId: kid,
        businessId: ws.businessId,
        attemptNo: 1,
        status: "PROCESSING",
        requestHash: "x".repeat(64),
        leaseToken: "lease_x",
        leaseExpiresAt: new Date(Date.now() - 1000),
      },
    });
    await prisma.attachmentStorageReservation.create({
      data: {
        id: `c${suffix().replace(/[^a-z0-9]/g, "").slice(0, 24).padEnd(24, "0")}`,
        attemptId: aid,
        businessId: ws.businessId,
        bytes: 500,
        status: "ACTIVE",
        leaseExpiresAt: new Date(Date.now() - 1000),
      },
    });
    await prisma.businessAttachmentUsage.create({
      data: { businessId: ws.businessId, usedBytes: 0, reservedBytes: 500 },
    });

    await runUploadExpirySweepOnce();

    const attempt = await prisma.attachmentUploadAttempt.findUniqueOrThrow({ where: { id: aid } });
    expect(attempt.status).toBe("EXPIRED");
    const res = await prisma.attachmentStorageReservation.findFirstOrThrow({
      where: { attemptId: aid },
    });
    expect(res.status).toBe("EXPIRED");
    const usage = await prisma.businessAttachmentUsage.findUniqueOrThrow({
      where: { businessId: ws.businessId },
    });
    expect(Number(usage.reservedBytes)).toBe(0);
  }, 30_000);
});


// ---------------------------------------------------------------------------
// Remediation regression tests — AUD-01 … AUD-07
// ---------------------------------------------------------------------------

async function seedExpiredUpload(
  businessId: string,
  actorUserId: string,
  parentId: string,
  bytes = 500
) {
  const kid = newCuid();
  await prisma.attachmentUploadIdempotency.create({
    data: {
      id: kid,
      businessId,
      actorKey: `STAFF:${actorUserId}`,
      actorUserId,
      parentType: "MESSAGE",
      parentId,
      keyHash: createHash("sha256").update(newCuid()).digest("hex"),
      status: "PROCESSING",
      expiresAt: new Date(Date.now() + 86_400_000),
    },
  });
  const aid = newCuid();
  await prisma.attachmentUploadAttempt.create({
    data: {
      id: aid,
      idempotencyKeyId: kid,
      businessId,
      attemptNo: 1,
      status: "PROCESSING",
      requestHash: "x".repeat(64),
      leaseToken: "lease_x",
      leaseExpiresAt: new Date(Date.now() - 1000),
    },
  });
  const rid = newCuid();
  await prisma.attachmentStorageReservation.create({
    data: {
      id: rid,
      attemptId: aid,
      businessId,
      bytes,
      status: "ACTIVE",
      leaseExpiresAt: new Date(Date.now() - 1000),
    },
  });
  await prisma.businessAttachmentUsage.create({
    data: { businessId, usedBytes: 0n, reservedBytes: BigInt(bytes) },
  });
  return { kid, aid, rid };
}

describe("AUD-01 — S1R quota-exceeded rollback", () => {
  it("quota failure on a FAILED identity rolls back attempt+reservation; later retry succeeds cleanly", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const path = staffMessagePath(ticket.id, staffMessage.id);
    const files = [{ name: "a.png", contentType: "image/png", data: PNG }];
    const key = idemKey();
    (env as { attachmentQuotaDefaultBytes?: string }).attachmentQuotaDefaultBytes = "10";

    const r1 = await uploadReq(ws.agent, path, files, key);
    expect(r1.status).toBe(507);

    // Same key + same payload → existing FAILED identity → S1R path.
    // Quota rc=0 must ROLLBACK the whole retry tx (AUD-01 fix).
    const r2 = await uploadReq(ws.agent, path, files, key);
    expect(r2.status).toBe(507);
    expect(r2.body.error.code).toBe("ATTACHMENT_QUOTA_EXCEEDED");

    const idem = await prisma.attachmentUploadIdempotency.findFirstOrThrow({
      where: { businessId: ws.businessId },
    });
    expect(idem.status).toBe("FAILED");
    // No orphaned attempt/reservation may survive the rolled-back retry.
    expect(
      await prisma.attachmentUploadAttempt.count({ where: { idempotencyKeyId: idem.id } })
    ).toBe(0);
    expect(
      await prisma.attachmentStorageReservation.count({ where: { businessId: ws.businessId } })
    ).toBe(0);
    // Quota failures roll back the usage upsert too — no usage row may exist.
    const usage = await prisma.businessAttachmentUsage.findUnique({
      where: { businessId: ws.businessId },
    });
    expect(usage).toBeNull();

    // Quota restored → same key retries cleanly; accounting consistent.
    (env as { attachmentQuotaDefaultBytes?: string }).attachmentQuotaDefaultBytes =
      process.env.ATTACHMENT_QUOTA_DEFAULT_BYTES;
    const r3 = await uploadReq(ws.agent, path, files, key);
    expect(r3.status).toBe(201);
    const usage2 = await prisma.businessAttachmentUsage.findUniqueOrThrow({
      where: { businessId: ws.businessId },
    });
    expect(Number(usage2.usedBytes)).toBe(PNG.length);
    expect(Number(usage2.reservedBytes)).toBe(0);
  }, 30_000);
});

describe("AUD-02 — S-R atomicity", () => {
  it("reservation-side failure rolls back the attempt lease renewal", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const { aid } = await seedExpiredUpload(ws.businessId, ws.ownerUserId, staffMessage.id, 500);
    // Make the attempt live again with a known lease; reservation non-ACTIVE
    // forces sr to fail at its LAST statement.
    const leaseAt = new Date(Date.now() + 60_000);
    await prisma.attachmentUploadAttempt.update({
      where: { id: aid },
      data: { leaseExpiresAt: leaseAt },
    });
    await prisma.attachmentStorageReservation.updateMany({
      where: { attemptId: aid },
      data: { status: "RELEASED" },
    });

    await expect(
      prisma.$transaction((tx) => sr(tx, { biz: ws.businessId, aid, tok: "lease_x" }))
    ).rejects.toThrow();

    // If the renewal had committed non-atomically the lease would have been
    // extended ~10 min; rollback must leave it exactly at leaseAt.
    const att = await prisma.attachmentUploadAttempt.findUniqueOrThrow({ where: { id: aid } });
    expect(att.leaseExpiresAt!.getTime()).toBe(leaseAt.getTime());
  }, 30_000);
});

describe("AUD-03 — sweeper absence proof", () => {
  function stubStorage(stat: (path: string) => Promise<unknown>): StorageService {
    return { stat } as unknown as StorageService;
  }

  it("confirmed-absent object → S5 releases attempt+reservation", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const { aid } = await seedExpiredUpload(ws.businessId, ws.ownerUserId, staffMessage.id, 500);
    setStorageServiceForTests(
      stubStorage(async () => ({ kind: "absent" as const }))
    );

    await runUploadExpirySweepOnce();

    const att = await prisma.attachmentUploadAttempt.findUniqueOrThrow({ where: { id: aid } });
    expect(att.status).toBe("EXPIRED");
    const res = await prisma.attachmentStorageReservation.findFirstOrThrow({
      where: { attemptId: aid },
    });
    expect(res.status).toBe("EXPIRED");
    const usage = await prisma.businessAttachmentUsage.findUniqueOrThrow({
      where: { businessId: ws.businessId },
    });
    expect(Number(usage.reservedBytes)).toBe(0);
  }, 30_000);

  it("existing quarantine object → orphan charge then S5", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const { aid } = await seedExpiredUpload(ws.businessId, ws.ownerUserId, staffMessage.id, 500);
    const key = generateStorageKey();
    await prisma.storageObjectKey.create({
      data: { key, businessId: ws.businessId, attemptId: aid },
    });
    setStorageServiceForTests(
      stubStorage(async () => ({ kind: "payload" as const, bytes: 500 }))
    );

    await runUploadExpirySweepOnce();

    const cleanup = await prisma.attachmentCleanupRecord.findFirstOrThrow({
      where: { businessId: ws.businessId, storageKey: key },
    });
    expect(cleanup.chargedToUsage).toBe(true);
    const usage = await prisma.businessAttachmentUsage.findUniqueOrThrow({
      where: { businessId: ws.businessId },
    });
    expect(Number(usage.usedBytes)).toBe(500);
    expect(Number(usage.reservedBytes)).toBe(0);
    const att = await prisma.attachmentUploadAttempt.findUniqueOrThrow({ where: { id: aid } });
    expect(att.status).toBe("EXPIRED");
  }, 30_000);

  it("stat() throwing → candidate deferred, accounting untouched", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const { aid } = await seedExpiredUpload(ws.businessId, ws.ownerUserId, staffMessage.id, 500);
    // Registry key required — with zero keys there is nothing to stat and
    // absence is vacuously proven (correct S5 dispatch).
    await prisma.storageObjectKey.create({
      data: { key: generateStorageKey(), businessId: ws.businessId, attemptId: aid },
    });
    setStorageServiceForTests(
      stubStorage(async () => {
        throw new Error("provider stat failure");
      })
    );

    await runUploadExpirySweepOnce();

    const att = await prisma.attachmentUploadAttempt.findUniqueOrThrow({ where: { id: aid } });
    expect(att.status).toBe("PROCESSING");
    const res = await prisma.attachmentStorageReservation.findFirstOrThrow({
      where: { attemptId: aid },
    });
    expect(res.status).toBe("ACTIVE");
    const usage = await prisma.businessAttachmentUsage.findUniqueOrThrow({
      where: { businessId: ws.businessId },
    });
    expect(Number(usage.reservedBytes)).toBe(500);
  }, 30_000);

  it("storage unavailable → whole cycle deferred, no accounting change", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const { aid } = await seedExpiredUpload(ws.businessId, ws.ownerUserId, staffMessage.id, 500);
    // Storage unavailable → whole cycle deferred. Simulated via a rejected
    // service promise — deterministic regardless of STORAGE_LOCAL_ROOT
    // being configured in the test env.
    setStorageServiceForTests(Promise.reject(new Error("storage unavailable")));

    await runUploadExpirySweepOnce();

    const att = await prisma.attachmentUploadAttempt.findUniqueOrThrow({ where: { id: aid } });
    expect(att.status).toBe("PROCESSING");
    const res = await prisma.attachmentStorageReservation.findFirstOrThrow({
      where: { attemptId: aid },
    });
    expect(res.status).toBe("ACTIVE");
    const usage = await prisma.businessAttachmentUsage.findUniqueOrThrow({
      where: { businessId: ws.businessId },
    });
    expect(Number(usage.reservedBytes)).toBe(500);
  }, 30_000);

  it("mixed batch: failing candidate deferred while healthy candidate proceeds", async () => {
    const wsA = await registerOwner();
    const { ticket: tA, staffMessage: mA } = await createTicketWithMessage(wsA);
    const bad = await seedExpiredUpload(wsA.businessId, wsA.ownerUserId, mA.id, 500);
    const badKey = generateStorageKey();
    await prisma.storageObjectKey.create({
      data: { key: badKey, businessId: wsA.businessId, attemptId: bad.aid },
    });

    const wsB = await registerOwner();
    const { ticket: tB, staffMessage: mB } = await createTicketWithMessage(wsB);
    const good = await seedExpiredUpload(wsB.businessId, wsB.ownerUserId, mB.id, 500);

    setStorageServiceForTests(
      stubStorage(async (path: string) => {
        if (path.includes(badKey)) throw new Error("stat failure for bad key");
        return { kind: "absent" as const };
      })
    );

    await runUploadExpirySweepOnce();

    const badAtt = await prisma.attachmentUploadAttempt.findUniqueOrThrow({ where: { id: bad.aid } });
    expect(badAtt.status).toBe("PROCESSING"); // deferred — retried next cycle
    const badRes = await prisma.attachmentStorageReservation.findFirstOrThrow({
      where: { attemptId: bad.aid },
    });
    expect(badRes.status).toBe("ACTIVE");

    const goodAtt = await prisma.attachmentUploadAttempt.findUniqueOrThrow({ where: { id: good.aid } });
    expect(goodAtt.status).toBe("EXPIRED");
    const goodUsage = await prisma.businessAttachmentUsage.findUniqueOrThrow({
      where: { businessId: wsB.businessId },
    });
    expect(Number(goodUsage.reservedBytes)).toBe(0);
  }, 30_000);
});

describe("AUD-04 — S6→S7 fallback classification", () => {
  async function seedOrphanTarget(
    businessId: string,
    actorUserId: string,
    parentId: string,
    reservationBytes: number | null
  ) {
    const kid = newCuid();
    await prisma.attachmentUploadIdempotency.create({
      data: {
        id: kid,
        businessId,
        actorKey: `STAFF:${actorUserId}`,
        actorUserId,
        parentType: "MESSAGE",
        parentId,
        keyHash: createHash("sha256").update(newCuid()).digest("hex"),
        status: "FAILED",
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    const aid = newCuid();
    await prisma.attachmentUploadAttempt.create({
      data: {
        id: aid,
        idempotencyKeyId: kid,
        businessId,
        attemptNo: 1,
        status: "FAILED",
        requestHash: "x".repeat(64),
      },
    });
    if (reservationBytes !== null) {
      await prisma.attachmentStorageReservation.create({
        data: {
          id: newCuid(),
          attemptId: aid,
          businessId,
          bytes: reservationBytes,
          status: "ACTIVE",
          leaseExpiresAt: new Date(Date.now() - 1000),
        },
      });
      await prisma.businessAttachmentUsage.create({
        data: { businessId, usedBytes: 0n, reservedBytes: BigInt(reservationBytes) },
      });
    } else {
      await prisma.businessAttachmentUsage.create({
        data: { businessId, usedBytes: 0n, reservedBytes: 0n },
      });
    }
    const key = generateStorageKey();
    await prisma.storageObjectKey.create({
      data: { key, businessId, attemptId: aid },
    });
    return { aid, key };
  }

  it("consistent bytes → S6 moves reserved→used exactly once", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const { aid, key } = await seedOrphanTarget(ws.businessId, ws.ownerUserId, staffMessage.id, 500);

    await chargeOrphan(
      { biz: ws.businessId, key, attemptId: aid, bytes: 500, cleanupId: newCuid() },
      500
    );

    const cleanup = await prisma.attachmentCleanupRecord.findFirstOrThrow({
      where: { businessId: ws.businessId, storageKey: key },
    });
    expect(cleanup.chargedToUsage).toBe(true);
    expect(cleanup.chargedFromReservation).toBe(true);
    const usage = await prisma.businessAttachmentUsage.findUniqueOrThrow({
      where: { businessId: ws.businessId },
    });
    expect(Number(usage.usedBytes)).toBe(500);
    expect(Number(usage.reservedBytes)).toBe(0);
    const res = await prisma.attachmentStorageReservation.findFirstOrThrow({
      where: { attemptId: aid },
    });
    expect(res.status).toBe("COMMITTED");
  }, 30_000);

  it("verified byte-mismatch assertion → S7 fresh charge, reservation untouched", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    // DB reservation is 999 but dispatch believes 500===500 → S6 raises the
    // byte-consistency assertion → narrow classifier → S7.
    const { aid, key } = await seedOrphanTarget(ws.businessId, ws.ownerUserId, staffMessage.id, 999);

    await chargeOrphan(
      { biz: ws.businessId, key, attemptId: aid, bytes: 500, cleanupId: newCuid() },
      500
    );

    const cleanup = await prisma.attachmentCleanupRecord.findFirstOrThrow({
      where: { businessId: ws.businessId, storageKey: key },
    });
    expect(cleanup.chargedToUsage).toBe(true);
    expect(cleanup.chargedFromReservation).toBe(false);
    const usage = await prisma.businessAttachmentUsage.findUniqueOrThrow({
      where: { businessId: ws.businessId },
    });
    expect(Number(usage.usedBytes)).toBe(500); // fresh charge only
    expect(Number(usage.reservedBytes)).toBe(999); // reservation untouched
    const res = await prisma.attachmentStorageReservation.findFirstOrThrow({
      where: { attemptId: aid },
    });
    expect(res.status).toBe("ACTIVE");
  }, 30_000);

  it("unrelated S6 failure (registry identity) propagates — S7 NOT invoked", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const { key } = await seedOrphanTarget(ws.businessId, ws.ownerUserId, staffMessage.id, 500);

    await expect(
      chargeOrphan(
        {
          biz: ws.businessId,
          key,
          attemptId: newCuid(), // does not match registry attemptId
          bytes: 500,
          cleanupId: newCuid(),
        },
        500
      )
    ).rejects.toThrow();

    expect(
      await prisma.attachmentCleanupRecord.count({ where: { businessId: ws.businessId } })
    ).toBe(0);
    const usage = await prisma.businessAttachmentUsage.findUniqueOrThrow({
      where: { businessId: ws.businessId },
    });
    expect(Number(usage.usedBytes)).toBe(0);
    expect(Number(usage.reservedBytes)).toBe(500);
  }, 30_000);

  it("S7 identity-mismatch failure propagates — no accounting", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const { aid, key } = await seedOrphanTarget(ws.businessId, ws.ownerUserId, staffMessage.id, null);
    // Pre-existing cleanup record with DIFFERENT bytes → S7 identity check fails.
    await prisma.attachmentCleanupRecord.create({
      data: {
        id: newCuid(),
        businessId: ws.businessId,
        storageKey: key,
        attemptId: aid,
        storageProvider: "local",
        bytes: 111n,
        reason: "ORPHAN",
      },
    });

    await expect(
      chargeOrphan(
        { biz: ws.businessId, key, attemptId: aid, bytes: 500, cleanupId: newCuid() },
        null
      )
    ).rejects.toThrow();

    const usage = await prisma.businessAttachmentUsage.findUniqueOrThrow({
      where: { businessId: ws.businessId },
    });
    expect(Number(usage.usedBytes)).toBe(0);
    const cleanup = await prisma.attachmentCleanupRecord.findFirstOrThrow({
      where: { businessId: ws.businessId, storageKey: key },
    });
    expect(cleanup.chargedToUsage).toBe(false);
    expect(Number(cleanup.bytes)).toBe(111);
  }, 30_000);
});

describe("AUD-05 — multipart client abort", () => {
  const BOUNDARY = "----resolvexAbortBoundary";
  function fakeReq(): { req: Request; stream: PassThrough } {
    const stream = new PassThrough();
    const req = stream as unknown as Request;
    (req as unknown as Record<string, unknown>).headers = {
      "content-type": `multipart/form-data; boundary=${BOUNDARY}`,
    };
    (req as unknown as Record<string, unknown>).complete = false;
    return { req, stream };
  }
  const partHead = (filename: string) =>
    `--${BOUNDARY}\r\nContent-Disposition: form-data; name="files"; filename="${filename}"\r\nContent-Type: image/png\r\n\r\n`;
  async function uploadTemps(): Promise<string[]> {
    return (await readdir(tmpdir())).filter((f) => f.startsWith("resolvex-upload-"));
  }
  const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));

  it("abort mid-first-file → deterministic rejection + temp cleanup", async () => {
    const { req, stream } = fakeReq();
    const before = await uploadTemps();
    const p = spoolMultipart(req);
    stream.write(partHead("a.png") + PNG.subarray(0, 12).toString("binary"));
    await tick();
    stream.emit("aborted");
    await expect(p).rejects.toMatchObject({
      statusCode: 400,
      code: "ATTACHMENT_UPLOAD_ABORTED",
    });
    await tick(120);
    expect(await uploadTemps()).toEqual(before);
  });

  it("abort after file1 spooled, file2 headers pending → rejection + cleanup", async () => {
    const { req, stream } = fakeReq();
    const before = await uploadTemps();
    const p = spoolMultipart(req);
    stream.write(
      partHead("a.png") + PNG.toString("binary") + `\r\n--${BOUNDARY}\r\n` +
        `Content-Disposition: form-data; name="files"; filename="b.png"\r\n` +
        `Content-Type: image/png\r\n\r\n` +
        PNG.subarray(0, 5).toString("binary")
    );
    await tick(120); // let file1 finish spooling
    stream.emit("aborted");
    await expect(p).rejects.toMatchObject({ code: "ATTACHMENT_UPLOAD_ABORTED" });
    await tick(120);
    expect(await uploadTemps()).toEqual(before);
  });

  it("abort with headers only (no file parts) → rejection, no temps", async () => {
    const { req, stream } = fakeReq();
    const before = await uploadTemps();
    const p = spoolMultipart(req);
    stream.write(`--${BOUNDARY}\r\n`);
    await tick();
    stream.emit("aborted");
    await expect(p).rejects.toMatchObject({ code: "ATTACHMENT_UPLOAD_ABORTED" });
    await tick(80);
    expect(await uploadTemps()).toEqual(before);
  });
});

describe("AUD-06 — pre-upload REJECTED audits", () => {
  it("invalid Idempotency-Key → 400 + REJECTED audit (stage=idempotency-key)", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const res = await uploadReq(
      ws.agent,
      staffMessagePath(ticket.id, staffMessage.id),
      [{ name: "a.png", contentType: "image/png", data: PNG }],
      "short"
    );
    expect(res.status).toBe(400);
    const audit = await prisma.auditLog.findFirst({
      where: {
        businessId: ws.businessId,
        action: "ATTACHMENT_UPLOAD_REJECTED",
        targetType: "TICKET",
        targetId: ticket.id,
      },
    });
    expect(audit).not.toBeNull();
    expect(audit!.actorUserId).toBe(ws.ownerUserId);
    expect((audit!.metadata as Record<string, unknown>).stage).toBe("idempotency-key");
    expect((audit!.metadata as Record<string, unknown>).parentType).toBe("MESSAGE");
  }, 30_000);

  it("unknown message parent → 404 + REJECTED audit (stage=parent-resolution)", async () => {
    const ws = await registerOwner();
    const { ticket } = await createTicketWithMessage(ws);
    const res = await uploadReq(
      ws.agent,
      staffMessagePath(ticket.id, "nonexistent-message-id"),
      [{ name: "a.png", contentType: "image/png", data: PNG }]
    );
    expect(res.status).toBe(404);
    const audit = await prisma.auditLog.findFirst({
      where: {
        businessId: ws.businessId,
        action: "ATTACHMENT_UPLOAD_REJECTED",
        targetType: "TICKET",
        targetId: ticket.id,
      },
    });
    expect(audit).not.toBeNull();
    expect(audit!.actorUserId).toBe(ws.ownerUserId);
    const meta = audit!.metadata as Record<string, unknown>;
    expect(meta.stage).toBe("parent-resolution");
    expect(meta.parentType).toBe("MESSAGE");
    expect(meta.parentId).toBe("nonexistent-message-id");
  }, 30_000);
});

describe("AUD-07 — multipart arrival order", () => {
  it("response attachment order matches multipart part order", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const res = await uploadReq(ws.agent, staffMessagePath(ticket.id, staffMessage.id), [
      { name: "first.png", contentType: "image/png", data: PNG },
      { name: "second.png", contentType: "image/png", data: PNG },
      { name: "third.txt", contentType: "text/plain", data: TXT },
    ]);
    expect(res.status).toBe(201);
    expect(res.body.attachments.map((a: { filename: string }) => a.filename)).toEqual([
      "first.png",
      "second.png",
      "third.txt",
    ]);
  }, 30_000);
});
