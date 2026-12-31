import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import request from "supertest";
import type { Express } from "express";
import type { Agent } from "supertest";
import { mkdtemp, rm, mkdir, writeFile, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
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
  cleanPath,
  quarantinePath,
  generateStorageKey,
} from "../../src/integrations/storage";
import { setStorageServiceForTests } from "../../src/modules/attachments/storage-runtime";

const ALLOWED_ORIGIN = "http://localhost:5173";
const TXT = Buffer.from("hello attachment world\n");

let app: Express;
let storageRoot: string;
let realStorageService: StorageService;

const suffix = () => Math.random().toString(36).slice(2, 10);
const idemKey = () => `key-${suffix()}-${suffix()}-${suffix()}`;

beforeAll(async () => {
  app = createTestApp();
  storageRoot = await mkdtemp(join(tmpdir(), "resolvex-6d6-"));
  const provider = await LocalFsProvider.create(storageRoot, { opObservationIntervalMs: 1_000 });
  realStorageService = new StorageService(provider, new PrismaAuthorityResolver());
  setStorageServiceForTests(realStorageService);
}, 30_000);

afterEach(async () => {
  setStorageServiceForTests(realStorageService);
  await cleanupTrackedRecords();
});

afterAll(async () => {
  setStorageServiceForTests(null);
  await rm(storageRoot, { recursive: true, force: true }).catch(() => undefined);
  await disconnectPrisma();
});

function send(agent: Agent, method: "get" | "post" | "patch" | "delete", path: string, body?: unknown) {
  let req = agent[method](path).set("X-Forwarded-For", uniqueClientIp());
  if (method !== "get" && method !== "delete") req = req.set("Origin", ALLOWED_ORIGIN);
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
    businessName: `Downloads ${suffix()}`,
    ownerName: "Download Owner",
    email: `owner-${suffix()}@resolvex.test`,
    password: "password123",
  });
  expect(res.status).toBe(201);
  trackCreatedUser(res.body.user.id);
  trackCreatedBusiness(res.body.business.id);
  return { agent, businessId: res.body.business.id as string, ownerUserId: res.body.user.id as string };
}

async function createTicketWithMessage(ws: StaffWorkspace) {
  const customer = await prisma.customer.create({
    data: { businessId: ws.businessId, name: `Customer ${suffix()}`, email: `cust-${suffix()}@example.com` },
  });
  const ticket = await prisma.ticket.create({
    data: {
      businessId: ws.businessId,
      customerId: customer.id,
      reference: `RX-D${suffix()}`,
      subject: "Download ticket",
      description: "desc",
    },
  });
  const staffMessage = await prisma.message.create({
    data: { ticketId: ticket.id, senderType: "STAFF", userId: ws.ownerUserId, body: "staff reply" },
  });
  const customerMessage = await prisma.message.create({
    data: { ticketId: ticket.id, senderType: "CUSTOMER", customerId: customer.id, body: "customer msg" },
  });
  const note = await prisma.internalNote.create({
    data: { businessId: ws.businessId, ticketId: ticket.id, authorUserId: ws.ownerUserId, body: "note" },
  });
  return { ticket, customer, staffMessage, customerMessage, note };
}

async function uploadOne(
  agent: Agent,
  path: string,
  filename: string,
  data: Buffer = TXT
): Promise<string> {
  const res = await agent
    .post(path)
    .set("Origin", ALLOWED_ORIGIN)
    .set("X-Forwarded-For", uniqueClientIp())
    .set("Idempotency-Key", idemKey())
    .attach("files", data, { filename, contentType: "text/plain" });
  expect(res.status).toBe(201);
  return res.body.attachments[0].id as string;
}

const staffMsgUpload = (t: string, m: string) => `/api/v1/tickets/${t}/messages/${m}/attachments`;
const staffNoteUpload = (t: string, n: string) => `/api/v1/tickets/${t}/notes/${n}/attachments`;
const staffList = (t: string) => `/api/v1/tickets/${t}/attachments`;
const staffDl = (t: string, a: string) => `/api/v1/tickets/${t}/attachments/${a}/download`;
const staffDel = (t: string, a: string) => `/api/v1/tickets/${t}/attachments/${a}`;
const portalList = (t: string) => `/api/v1/portal/tickets/${t}/attachments`;
const portalDl = (t: string, a: string) => `/api/v1/portal/tickets/${t}/attachments/${a}/download`;

/** Move a just-uploaded QUARANTINED attachment to the CLEAN downloadable state. */
async function promoteToClean(attachmentId: string, businessId: string): Promise<{ storageKey: string; bytes: number }> {
  const att = await prisma.attachment.update({
    where: { id: attachmentId },
    data: { scanStatus: "CLEAN", storageStatus: "CLEAN" },
  });
  const src = join(storageRoot, ...quarantinePath(businessId, att.storageKey).split("/"));
  const dstDir = join(storageRoot, "clean", businessId);
  await mkdir(dstDir, { recursive: true });
  const dst = join(dstDir, att.storageKey);
  await copyFile(src, dst);
  return { storageKey: att.storageKey, bytes: TXT.length };
}

// ---------------------------------------------------------------------------
// Portal session helpers (public submission → exchange)
// ---------------------------------------------------------------------------

function rawTokenFromUrl(accessUrl: string): string {
  const token = new URL(accessUrl).searchParams.get("token");
  expect(token).toBeTruthy();
  return token as string;
}

function sessionCookieToken(res: request.Response): string {
  const raw = res.headers["set-cookie"];
  const cookies = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const cookie = cookies.find((v) => v.startsWith(`${env.customerSessionCookieName}=`));
  const match = cookie?.match(new RegExp(`${env.customerSessionCookieName}=([^;]+)`));
  expect(match?.[1]).toBeTruthy();
  return match?.[1] as string;
}

interface PortalSession {
  ticketId: string;
  sessionToken: string;
  businessId: string;
  customerId: string;
  staffAgent: Agent;
  ownerUserId: string;
}

async function createPortalSession(): Promise<PortalSession> {
  const ws = await registerOwner();
  const slug = (await prisma.business.findUniqueOrThrow({ where: { id: ws.businessId } })).slug;
  const submit = await request(app)
    .post(`/api/v1/public/businesses/${slug}/tickets`)
    .set("Origin", ALLOWED_ORIGIN)
    .set("X-Forwarded-For", uniqueClientIp())
    .set("Idempotency-Key", idemKey())
    .send({
      name: "Portal Customer",
      email: `pc-${suffix()}@example.com`,
      subject: "Portal ticket",
      description: "portal desc",
    });
  expect(submit.status).toBe(201);
  const accessToken = rawTokenFromUrl(submit.body.access.url as string);
  const exchange = await request(app)
    .post("/api/v1/portal/session/exchange")
    .set("Origin", ALLOWED_ORIGIN)
    .set("X-Forwarded-For", uniqueClientIp())
    .send({ token: accessToken });
  expect(exchange.status).toBe(200);
  const customer = await prisma.customer.findFirstOrThrow({ where: { businessId: ws.businessId } });
  return {
    ticketId: exchange.body.ticketId as string,
    sessionToken: sessionCookieToken(exchange),
    businessId: ws.businessId,
    customerId: customer.id,
    staffAgent: ws.agent,
    ownerUserId: ws.ownerUserId,
  };
}

function portalGet(path: string, sessionToken: string | undefined, ip?: string) {
  let req = request(app).get(path).set("X-Forwarded-For", ip ?? uniqueClientIp());
  if (sessionToken !== undefined) {
    req = req.set("Cookie", `${env.customerSessionCookieName}=${sessionToken}`);
  }
  return req;
}

// =========================================================================
// Staff metadata listing (§5.3)
// =========================================================================

describe("6D.6 staff attachment metadata", () => {
  it("lists message and internal-note attachments with safe DTO fields", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage, note } = await createTicketWithMessage(ws);
    const a1 = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "m.txt");
    const a2 = await uploadOne(ws.agent, staffNoteUpload(ticket.id, note.id), "n.txt");

    const res = await send(ws.agent, "get", staffList(ticket.id));
    expect(res.status).toBe(200);
    expect(res.body.attachments).toHaveLength(2);
    const ids = res.body.attachments.map((a: { id: string }) => a.id).sort();
    expect(ids).toEqual([a1, a2].sort());
    for (const dto of res.body.attachments) {
      expect(dto).not.toHaveProperty("storageKey");
      expect(dto).not.toHaveProperty("storageProvider");
      expect(dto).not.toHaveProperty("uploadAttemptId");
      expect(dto).not.toHaveProperty("deletedAt");
      expect(dto.downloadAvailable).toBe(false); // PENDING/QUARANTINED
      expect(dto.parentType).toMatch(/MESSAGE|INTERNAL_NOTE/);
    }
    const noteDto = res.body.attachments.find((a: { id: string }) => a.id === a2);
    expect(noteDto.parentType).toBe("INTERNAL_NOTE");
    expect(noteDto.parentId).toBe(note.id);
  });

  it("excludes deleted attachments", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const a1 = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "m.txt");
    await prisma.attachment.update({ where: { id: a1 }, data: { deletedAt: new Date() } });
    const res = await send(ws.agent, "get", staffList(ticket.id));
    expect(res.status).toBe(200);
    expect(res.body.attachments).toHaveLength(0);
  });
});

// =========================================================================
// Staff download (§4.1/§7/§8/§9/§11)
// =========================================================================

describe("6D.6 staff download", () => {
  it("streams a CLEAN attachment with hardened headers and SUCCEEDED audit", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const aid = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "report.txt");
    await promoteToClean(aid, ws.businessId);

    const res = await send(ws.agent, "get", staffDl(ticket.id, aid));
    expect(res.status).toBe(200);
    expect(res.headers["content-disposition"]).toContain("attachment");
    expect(res.headers["content-disposition"]).toContain("report.txt");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["cache-control"]).toContain("no-store");
    expect(res.headers["content-length"]).toBe(String(TXT.length));
    expect(res.headers["accept-ranges"]).toBeUndefined();
    expect(res.text).toBe(TXT.toString());

    const audit = await prisma.auditLog.findFirst({
      where: { action: "ATTACHMENT_DOWNLOAD_SUCCEEDED", targetId: aid },
    });
    expect(audit).not.toBeNull();
    expect(audit!.actorUserId).toBe(ws.ownerUserId);
    expect(audit!.businessId).toBe(ws.businessId);
    expect(JSON.stringify(audit!.metadata)).not.toContain("storageKey");
  });

  it("sanitizes hostile filenames in Content-Disposition", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const aid = await uploadOne(
      ws.agent,
      staffMsgUpload(ticket.id, staffMessage.id),
      'ev"il\r\nSet-Cookie: x=1.txt'
    );
    await promoteToClean(aid, ws.businessId);
    const res = await send(ws.agent, "get", staffDl(ticket.id, aid));
    expect(res.status).toBe(200);
    const cd = res.headers["content-disposition"] as string;
    expect(cd).not.toContain("\r");
    expect(cd).not.toContain("\n");
    expect(cd).toContain("attachment;");
    expect(cd).toContain("filename*=UTF-8''");
  });

  it("404s for cross-ticket, nonexistent, and deleted attachments", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const other = await createTicketWithMessage(ws);
    const aid = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "m.txt");
    await promoteToClean(aid, ws.businessId);

    expect((await send(ws.agent, "get", staffDl(other.ticket.id, aid))).status).toBe(404);
    expect((await send(ws.agent, "get", staffDl(ticket.id, "nonexistent"))).status).toBe(404);
    await prisma.attachment.update({ where: { id: aid }, data: { deletedAt: new Date() } });
    expect((await send(ws.agent, "get", staffDl(ticket.id, aid))).status).toBe(404);
  });

  it("409 ATTACHMENT_NOT_READY for PENDING/QUARANTINED and REJECTED audit", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const aid = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "m.txt");
    const res = await send(ws.agent, "get", staffDl(ticket.id, aid));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("ATTACHMENT_NOT_READY");
    const audit = await prisma.auditLog.findFirst({
      where: { action: "ATTACHMENT_DOWNLOAD_REJECTED", targetId: aid },
    });
    expect(audit).not.toBeNull();
  });

  it("409 ATTACHMENT_NOT_DOWNLOADABLE for INFECTED and ERROR states", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    for (const [scan, storage, code] of [
      ["INFECTED", "QUARANTINED", "ATTACHMENT_NOT_DOWNLOADABLE"],
      ["ERROR", "QUARANTINED", "ATTACHMENT_NOT_DOWNLOADABLE"],
      ["CLEAN", "RECONCILIATION_REQUIRED", "ATTACHMENT_NOT_DOWNLOADABLE"],
    ] as const) {
      const aid = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "m.txt");
      await prisma.attachment.update({
        where: { id: aid },
        data: { scanStatus: scan, storageStatus: storage },
      });
      const res = await send(ws.agent, "get", staffDl(ticket.id, aid));
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(code);
    }
  });

  it("503 for missing payload, tombstone, and size mismatch", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);

    // Missing payload: CLEAN state but no file at clean path.
    const a1 = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "m.txt");
    await prisma.attachment.update({
      where: { id: a1 },
      data: { scanStatus: "CLEAN", storageStatus: "CLEAN" },
    });
    let res = await send(ws.agent, "get", staffDl(ticket.id, a1));
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("STORAGE_UNAVAILABLE");
    // §11.4/§17.1 — storage verify failure ⇒ REJECTED audit, never SUCCEEDED.
    expect(
      await prisma.auditLog.count({ where: { targetId: a1, action: "ATTACHMENT_DOWNLOAD_REJECTED" } })
    ).toBe(1);
    expect(
      await prisma.auditLog.count({ where: { targetId: a1, action: "ATTACHMENT_DOWNLOAD_SUCCEEDED" } })
    ).toBe(0);

    // Tombstone at clean path.
    const a2 = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "m.txt");
    await promoteToClean(a2, ws.businessId);
    const att2 = await prisma.attachment.findUniqueOrThrow({ where: { id: a2 } });
    const cleanFile = join(storageRoot, ...cleanPath(ws.businessId, att2.storageKey).split("/"));
    await writeFile(cleanFile, Buffer.from("RX-TOMBSTONE-V1"));
    res = await send(ws.agent, "get", staffDl(ticket.id, a2));
    expect(res.status).toBe(503);
    expect(
      await prisma.auditLog.count({ where: { targetId: a2, action: "ATTACHMENT_DOWNLOAD_REJECTED" } })
    ).toBe(1);

    // Size mismatch: file smaller than recorded sizeBytes.
    const a3 = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "m.txt");
    await promoteToClean(a3, ws.businessId);
    const att3 = await prisma.attachment.findUniqueOrThrow({ where: { id: a3 } });
    const cleanFile3 = join(storageRoot, ...cleanPath(ws.businessId, att3.storageKey).split("/"));
    await writeFile(cleanFile3, Buffer.from("tiny"));
    res = await send(ws.agent, "get", staffDl(ticket.id, a3));
    expect(res.status).toBe(503);
    expect(
      await prisma.auditLog.count({ where: { targetId: a3, action: "ATTACHMENT_DOWNLOAD_REJECTED" } })
    ).toBe(1);
  });
});

// =========================================================================
// Portal download + visibility (D6)
// =========================================================================

describe("6D.6 portal download", () => {
  it("customer downloads a staff-authored public message attachment", async () => {
    const session = await createPortalSession();
    const ticket = await prisma.ticket.findUniqueOrThrow({ where: { id: session.ticketId } });
    const staffMsg = await prisma.message.create({
      data: {
        ticketId: ticket.id,
        senderType: "STAFF",
        userId: session.ownerUserId,
        body: "staff public reply",
      },
    });
    const aid = await uploadOne(
      session.staffAgent,
      staffMsgUpload(ticket.id, staffMsg.id),
      "staff-file.txt"
    );
    await promoteToClean(aid, session.businessId);

    const res = await portalGet(portalDl(ticket.id, aid), session.sessionToken);
    expect(res.status).toBe(200);
    expect(res.text).toBe(TXT.toString());
    expect(res.headers["content-disposition"]).toContain("attachment");

    const audit = await prisma.auditLog.findFirst({
      where: { action: "ATTACHMENT_DOWNLOAD_SUCCEEDED", targetId: aid },
    });
    expect(audit).not.toBeNull();
    expect(audit!.actorCustomerId).toBe(session.customerId);
  });

  it("portal metadata list excludes internal-note attachments", async () => {
    const session = await createPortalSession();
    const ticket = await prisma.ticket.findUniqueOrThrow({ where: { id: session.ticketId } });
    const custMsg = await prisma.message.findFirstOrThrow({
      where: { ticketId: ticket.id, senderType: "CUSTOMER" },
    });
    const staffMsg = await prisma.message.create({
      data: { ticketId: ticket.id, senderType: "STAFF", userId: session.ownerUserId, body: "reply" },
    });
    const note = await prisma.internalNote.create({
      data: { businessId: session.businessId, ticketId: ticket.id, authorUserId: session.ownerUserId, body: "secret" },
    });
    const aMsg = await uploadOne(session.staffAgent, staffMsgUpload(ticket.id, staffMsg.id), "pub.txt");
    const aNote = await uploadOne(session.staffAgent, staffNoteUpload(ticket.id, note.id), "priv.txt");
    void custMsg;

    const res = await portalGet(portalList(ticket.id), session.sessionToken);
    expect(res.status).toBe(200);
    const ids = res.body.attachments.map((a: { id: string }) => a.id);
    expect(ids).toContain(aMsg);
    expect(ids).not.toContain(aNote);
    for (const dto of res.body.attachments) {
      expect(dto).not.toHaveProperty("parentType");
      expect(dto).not.toHaveProperty("internalNoteId");
      expect(dto).not.toHaveProperty("storageKey");
      // 6D.7 D-A: parentId is the customer-visible Message.id — present and
      // equal to a real message on this ticket.
      expect(typeof dto.parentId).toBe("string");
      expect(dto.parentId).not.toBe(aNote);
    }
    const msgDto = res.body.attachments.find((a: { id: string }) => a.id === aMsg);
    expect(msgDto.parentId).toBe(staffMsg.id);

    // Direct download of the internal-note attachment ⇒ 404.
    const dl = await portalGet(portalDl(ticket.id, aNote), session.sessionToken);
    expect(dl.status).toBe(404);
  });

  it("customer cannot reach another ticket's attachments (single-ticket session)", async () => {
    const session = await createPortalSession();
    // A second ticket in the SAME business owned by a different customer.
    const otherCustomer = await prisma.customer.create({
      data: { businessId: session.businessId, name: "Other", email: `o-${suffix()}@x.com` },
    });
    const otherTicket = await prisma.ticket.create({
      data: {
        businessId: session.businessId,
        customerId: otherCustomer.id,
        reference: `RX-O${suffix()}`,
        subject: "other",
        description: "d",
      },
    });
    const res = await portalGet(portalList(otherTicket.id), session.sessionToken);
    expect(res.status).toBe(404);
  });

  it("rejects unauthenticated and revoked-session requests", async () => {
    const session = await createPortalSession();
    const noAuth = await portalGet(portalList(session.ticketId), undefined);
    expect(noAuth.status).toBe(401);

    // Revoke all sessions for the customer, then retry.
    await prisma.customerSession.updateMany({
      where: { customerId: session.customerId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    const revoked = await portalGet(portalList(session.ticketId), session.sessionToken);
    expect(revoked.status).toBe(401);
  });

  it("portal download of PENDING attachment ⇒ 409 + REJECTED audit", async () => {
    const session = await createPortalSession();
    const ticket = await prisma.ticket.findUniqueOrThrow({ where: { id: session.ticketId } });
    const custMsg = await prisma.message.findFirstOrThrow({
      where: { ticketId: ticket.id, senderType: "CUSTOMER" },
    });
    const aid = await uploadOne(
      session.staffAgent,
      staffMsgUpload(ticket.id, custMsg.id),
      "pending.txt"
    );
    const res = await portalGet(portalDl(ticket.id, aid), session.sessionToken);
    expect(res.status).toBe(409);
    const audit = await prisma.auditLog.findFirst({
      where: { action: "ATTACHMENT_DOWNLOAD_REJECTED", targetId: aid },
    });
    expect(audit).not.toBeNull();
    expect(audit!.actorCustomerId).toBe(session.customerId);
  });
});

// =========================================================================
// Staff deletion + CDP (§12)
// =========================================================================

describe("6D.6 staff attachment deletion", () => {
  it("logical delete: fenced update + audit + CDP record with exact flags", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const aid = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "del.txt");
    await promoteToClean(aid, ws.businessId);

    // usedBytes charged at upload commit; delete must not decrement —
    // exact equality captured across the delete (§17.1).
    const before = await prisma.businessAttachmentUsage.findUnique({
      where: { businessId: ws.businessId },
      select: { usedBytes: true },
    });
    expect(before).not.toBeNull();

    const res = await send(ws.agent, "delete", staffDel(ticket.id, aid));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ deleted: true });

    const att = await prisma.attachment.findUniqueOrThrow({ where: { id: aid } });
    expect(att.deletedAt).not.toBeNull();
    expect(att.storageStatus).toBe("DELETE_PENDING");
    expect(att.deleteRequestedByUserId).toBe(ws.ownerUserId);

    const audit = await prisma.auditLog.findFirst({
      where: { action: "ATTACHMENT_DELETION_REQUESTED", targetId: aid },
    });
    expect(audit).not.toBeNull();

    const cdp = await prisma.attachmentCleanupRecord.findFirst({
      where: { businessId: ws.businessId },
    });
    expect(cdp).not.toBeNull();
    expect(cdp!.status).toBe("PENDING");
    expect(cdp!.chargedToUsage).toBe(true);
    expect(cdp!.chargedFromReservation).toBe(false);
    expect(cdp!.reason).toBe("STAFF_DELETED");

    const after = await prisma.businessAttachmentUsage.findUnique({
      where: { businessId: ws.businessId },
      select: { usedBytes: true },
    });
    expect(after!.usedBytes).toBe(before!.usedBytes);
  });

  it("duplicate delete ⇒ 404, no second cleanup record", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const aid = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "del.txt");
    await promoteToClean(aid, ws.businessId);

    expect((await send(ws.agent, "delete", staffDel(ticket.id, aid))).status).toBe(200);
    expect((await send(ws.agent, "delete", staffDel(ticket.id, aid))).status).toBe(404);
    const count = await prisma.attachmentCleanupRecord.count({
      where: { businessId: ws.businessId },
    });
    expect(count).toBe(1);
  });

  it("cross-ticket delete ⇒ 404 and row untouched", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const other = await createTicketWithMessage(ws);
    const aid = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "del.txt");
    const res = await send(ws.agent, "delete", staffDel(other.ticket.id, aid));
    expect(res.status).toBe(404);
    const att = await prisma.attachment.findUniqueOrThrow({ where: { id: aid } });
    expect(att.deletedAt).toBeNull();
  });
});

// =========================================================================
// Stream lifecycle / error recovery (§8.4/§8.5/§11.3, v0.6/v0.7)
// =========================================================================

/** Stub StorageService returning controlled streams for lifecycle tests. */
function stubStorageService(streamFactory: () => Readable, bytes: number) {
  return {
    stat: async () => ({ kind: "payload" as const, bytes }),
    readStream: async () => streamFactory(),
  } as unknown as StorageService;
}

describe("6D.6 stream lifecycle", () => {
  it("pre-header Transform overflow ⇒ writable 503 JSON with cleared download headers", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const aid = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "m.txt");
    await promoteToClean(aid, ws.businessId);
    const att = await prisma.attachment.findUniqueOrThrow({ where: { id: aid } });

    // Source yields MORE than sizeBytes: first chunk oversized → Transform
    // rejects pre-forwarding; error surfaces before any byte reaches res.
    const oversized = Buffer.alloc(att.sizeBytes + 10, 0x41);
    setStorageServiceForTests(stubStorageService(() => Readable.from([oversized]), att.sizeBytes));

    const anomalySpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await send(ws.agent, "get", staffDl(ticket.id, aid));
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe("STORAGE_UNAVAILABLE");
      expect(res.headers["content-disposition"]).toBeUndefined();
      // Download Content-Length cleared; res.json sets its own for the JSON body.
      expect(Number(res.headers["content-length"])).toBe(Buffer.byteLength(res.text));
      expect(res.headers["content-type"]).toContain("application/json");
      expect(res.headers["cache-control"]).toContain("no-store");
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      // Post-SUCCEEDED ⇒ anomaly logged, never REJECTED.
      const anomaly = anomalySpy.mock.calls
        .map((c) => String(c[0]))
        .find((s) => s.includes("attachment_download_stream_error"));
      expect(anomaly).toBeTruthy();
      const audits = await prisma.auditLog.findMany({
        where: { targetId: aid, action: { in: ["ATTACHMENT_DOWNLOAD_SUCCEEDED", "ATTACHMENT_DOWNLOAD_REJECTED"] } },
      });
      expect(audits.map((a) => a.action)).toEqual(["ATTACHMENT_DOWNLOAD_SUCCEEDED"]);
    } finally {
      anomalySpy.mockRestore();
    }
  });

  it("pre-header source error ⇒ writable 503, headers cleared", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const aid = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "m.txt");
    await promoteToClean(aid, ws.businessId);
    const att = await prisma.attachment.findUniqueOrThrow({ where: { id: aid } });

    setStorageServiceForTests(
      stubStorageService(() => {
        // Error emitted from _read — i.e., after pipe handlers are attached.
        return new Readable({
          read() {
            this.destroy(new Error("boom"));
          },
        });
      }, att.sizeBytes)
    );

    const anomalySpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await send(ws.agent, "get", staffDl(ticket.id, aid));
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe("STORAGE_UNAVAILABLE");
      expect(res.headers["content-disposition"]).toBeUndefined();
      const anomaly = anomalySpy.mock.calls
        .map((c) => String(c[0]))
        .find((s) => s.includes("attachment_download_stream_error"));
      expect(anomaly).toBeTruthy();
    } finally {
      anomalySpy.mockRestore();
    }
  });

  it("post-header overflow terminates response without forwarding offending chunk", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const aid = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "m.txt");
    await promoteToClean(aid, ws.businessId);
    const att = await prisma.attachment.findUniqueOrThrow({ where: { id: aid } });

    // First chunk fits, second overflows → post-header failure.
    const half = Math.floor(att.sizeBytes / 2);
    const chunks = [
      Buffer.alloc(half, 0x41),
      Buffer.alloc(att.sizeBytes - half + 5, 0x42), // exceeds remaining
    ];
    setStorageServiceForTests(stubStorageService(() => Readable.from(chunks), att.sizeBytes));

    const anomalySpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      // Post-header failure ⇒ res.destroy() ⇒ client sees aborted response.
      await expect(send(ws.agent, "get", staffDl(ticket.id, aid))).rejects.toThrow();
      const anomaly = anomalySpy.mock.calls
        .map((c) => String(c[0]))
        .find((s) => s.includes("attachment_download_stream_error"));
      expect(anomaly).toBeTruthy();
      // Post-SUCCEEDED ⇒ never REJECTED.
      const audits = await prisma.auditLog.findMany({
        where: { targetId: aid, action: "ATTACHMENT_DOWNLOAD_REJECTED" },
      });
      expect(audits).toHaveLength(0);
    } finally {
      anomalySpy.mockRestore();
    }
  });

  it("underflow stream terminates an already-started response", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const aid = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "m.txt");
    await promoteToClean(aid, ws.businessId);
    const att = await prisma.attachment.findUniqueOrThrow({ where: { id: aid } });

    setStorageServiceForTests(
      stubStorageService(() => Readable.from([Buffer.alloc(att.sizeBytes - 3, 0x41)]), att.sizeBytes)
    );

    const anomalySpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(send(ws.agent, "get", staffDl(ticket.id, aid))).rejects.toThrow();
      const anomaly = anomalySpy.mock.calls
        .map((c) => String(c[0]))
        .find((s) => s.includes("attachment_download_stream_error"));
      expect(anomaly).toBeTruthy();
    } finally {
      anomalySpy.mockRestore();
    }
  });
});

// =========================================================================
// Rate limiting (§10)
// =========================================================================

describe("6D.6 rate limits", () => {
  it("portal download limiter: 31st request in window ⇒ 429", async () => {
    const session = await createPortalSession();
    const ticket = await prisma.ticket.findUniqueOrThrow({ where: { id: session.ticketId } });
    const custMsg = await prisma.message.findFirstOrThrow({
      where: { ticketId: ticket.id, senderType: "CUSTOMER" },
    });
    const aid = await uploadOne(session.staffAgent, staffMsgUpload(ticket.id, custMsg.id), "rl.txt");
    await promoteToClean(aid, session.businessId);

    // Fixed IP so all requests share one actor+IP bucket.
    const ip = uniqueClientIp();
    let lastStatus = 0;
    for (let i = 0; i < 31; i++) {
      const res = await portalGet(portalDl(ticket.id, aid), session.sessionToken, ip);
      lastStatus = res.status;
    }
    expect(lastStatus).toBe(429);
  });
});

// =========================================================================
// §17.1 remediation — exhaustive state matrix, authz gaps, storage/audit
// failure paths, dual-error idempotency, rate-limit boundaries, CDP failures
// =========================================================================

/** Customer portal upload helper (mirrors uploadOne for the portal route). */
async function portalUpload(
  session: PortalSession,
  messageId: string,
  filename: string,
  data: Buffer = TXT
): Promise<string> {
  const res = await request(app)
    .post(`/api/v1/portal/tickets/${session.ticketId}/messages/${messageId}/attachments`)
    .set("Origin", ALLOWED_ORIGIN)
    .set("X-Forwarded-For", uniqueClientIp())
    .set("Cookie", `${env.customerSessionCookieName}=${session.sessionToken}`)
    .set("Idempotency-Key", idemKey())
    .attach("files", data, { filename, contentType: "text/plain" });
  expect(res.status).toBe(201);
  return res.body.attachments[0].id as string;
}

const SCAN_STATES = ["PENDING", "SCANNING", "CLEAN", "INFECTED", "ERROR"] as const;
const STORAGE_STATES = [
  "QUARANTINED",
  "PROMOTION_PENDING",
  "CLEAN",
  "DELETE_PENDING",
  "DELETED",
  "RECONCILIATION_REQUIRED",
] as const;
const TERMINAL_SCAN = new Set(["INFECTED", "ERROR"]);
const TERMINAL_STORAGE = new Set(["DELETE_PENDING", "DELETED", "RECONCILIATION_REQUIRED"]);

function expectedStateCode(scan: string, storage: string): string {
  // §7.2 — terminal states map to NOT_DOWNLOADABLE; pending states to
  // NOT_READY. Mixed pending+terminal cells are contract-ambiguous; the
  // implementation's terminal-first precedence is asserted here (NBO-1).
  return TERMINAL_SCAN.has(scan) || TERMINAL_STORAGE.has(storage)
    ? "ATTACHMENT_NOT_DOWNLOADABLE"
    : "ATTACHMENT_NOT_READY";
}

describe("6D.6 §7.2 exhaustive state matrix", () => {
  it(
    "5×6 scan×storage matrix: 200 only for (CLEAN,CLEAN); 409 per mapping; REJECTED audited",
    async () => {
      const ws = await registerOwner();
      const { ticket, staffMessage } = await createTicketWithMessage(ws);
      const cells = new Map<string, { scan: string; storage: string; aid: string }>();

      for (const scan of SCAN_STATES) {
        for (const storage of STORAGE_STATES) {
          const aid = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "m.txt");
          await prisma.attachment.update({
            where: { id: aid },
            data: { scanStatus: scan, storageStatus: storage },
          });
          cells.set(`${scan}/${storage}`, { scan, storage, aid });
        }
      }

      for (const [label, cell] of cells) {
        if (cell.scan === "CLEAN" && cell.storage === "CLEAN") {
          // Only the fully-clean cell reaches storage verification.
          await promoteToClean(cell.aid, ws.businessId);
          const res = await send(ws.agent, "get", staffDl(ticket.id, cell.aid));
          expect(res.status, `${label}`).toBe(200);
          continue;
        }
        const res = await send(ws.agent, "get", staffDl(ticket.id, cell.aid));
        expect(res.status, `${label}`).toBe(409);
        expect(res.body.error.code, `${label}`).toBe(expectedStateCode(cell.scan, cell.storage));
        expect(
          await prisma.auditLog.count({
            where: { targetId: cell.aid, action: "ATTACHMENT_DOWNLOAD_REJECTED" },
          }),
          `${label} REJECTED audit`,
        ).toBe(1);
        expect(
          await prisma.auditLog.count({
            where: { targetId: cell.aid, action: "ATTACHMENT_DOWNLOAD_SUCCEEDED" },
          }),
          `${label} no SUCCEEDED`,
        ).toBe(0);
      }

      // §7.2 precedence — deletedAt ⇒ 404 before any state-code mapping,
      // with NO audit (§11.4). Representative cells across both axes.
      const precedenceCells = [
        "PENDING/QUARANTINED",
        "INFECTED/QUARANTINED",
        "CLEAN/DELETE_PENDING",
        "CLEAN/RECONCILIATION_REQUIRED",
        "ERROR/DELETED",
        "CLEAN/CLEAN",
      ];
      for (const label of precedenceCells) {
        const cell = cells.get(label)!;
        await prisma.attachment.update({
          where: { id: cell.aid },
          data: { deletedAt: new Date() },
        });
        const auditsBefore = await prisma.auditLog.count({ where: { targetId: cell.aid } });
        const res = await send(ws.agent, "get", staffDl(ticket.id, cell.aid));
        expect(res.status, `${label} deleted ⇒ 404`).toBe(404);
        expect(
          await prisma.auditLog.count({ where: { targetId: cell.aid } }),
          `${label} deleted ⇒ no new audit`,
        ).toBe(auditsBefore);
      }
    },
    180_000
  );
});

describe("6D.6 §6 authorization gaps", () => {
  it("cross-business attachmentId ⇒ 404", async () => {
    const ws1 = await registerOwner();
    const ws2 = await registerOwner();
    const { ticket: t2, staffMessage: m2 } = await createTicketWithMessage(ws2);
    const aid = await uploadOne(ws2.agent, staffMsgUpload(t2.id, m2.id), "x.txt");
    await promoteToClean(aid, ws2.businessId);

    // ws1 staff requesting ws2's ticket+attachment ⇒ hidden 404.
    const res = await send(ws1.agent, "get", staffDl(t2.id, aid));
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });

  it("staff unauthenticated download ⇒ 401", async () => {
    const res = await request(app)
      .get("/api/v1/tickets/someticket/attachments/someatt/download")
      .set("X-Forwarded-For", uniqueClientIp());
    expect(res.status).toBe(401);
  });

  it("access-link reissue invalidates the old customer session ⇒ 401", async () => {
    const session = await createPortalSession();
    const ticket = await prisma.ticket.findUniqueOrThrow({ where: { id: session.ticketId } });

    // Sanity: session works before reissue.
    expect((await portalGet(portalList(ticket.id), session.sessionToken)).status).toBe(200);

    const reissue = await send(
      session.staffAgent,
      "post",
      `/api/v1/tickets/${ticket.id}/access-links/reissue`
    );
    expect(reissue.status).toBe(200);

    const res = await portalGet(portalDl(ticket.id, "anyatt"), session.sessionToken);
    expect(res.status).toBe(401);
  });

  it("customer-authored attachment: downloadable by staff + owning customer, not other customers", async () => {
    const session = await createPortalSession();
    const ticket = await prisma.ticket.findUniqueOrThrow({ where: { id: session.ticketId } });
    const custMsg = await prisma.message.findFirstOrThrow({
      where: { ticketId: ticket.id, senderType: "CUSTOMER" },
    });
    const aid = await portalUpload(session, custMsg.id, "cust-file.txt");
    await promoteToClean(aid, session.businessId);

    // Owning customer ⇒ 200.
    const own = await portalGet(portalDl(ticket.id, aid), session.sessionToken);
    expect(own.status).toBe(200);
    expect(own.text).toBe(TXT.toString());

    // Staff ⇒ 200.
    const staff = await send(session.staffAgent, "get", staffDl(ticket.id, aid));
    expect(staff.status).toBe(200);

    // A different customer in the SAME business has a session scoped to a
    // different ticket ⇒ single-ticket scope ⇒ 404 (cannot reach ticket1).
    const otherCustomer = await prisma.customer.create({
      data: { businessId: session.businessId, name: "Other", email: `oc-${suffix()}@x.com` },
    });
    const otherTicket = await prisma.ticket.create({
      data: {
        businessId: session.businessId,
        customerId: otherCustomer.id,
        reference: `RX-OC${suffix()}`,
        subject: "other",
        description: "d",
      },
    });
    // Issue + exchange an access link for the OTHER ticket to get a real
    // second-customer session in the same business.
    const issue = await send(
      session.staffAgent,
      "post",
      `/api/v1/tickets/${otherTicket.id}/access-links`
    );
    expect(issue.status).toBe(201);
    const otherToken = rawTokenFromUrl(issue.body.accessUrl as string);
    const otherExchange = await request(app)
      .post("/api/v1/portal/session/exchange")
      .set("Origin", ALLOWED_ORIGIN)
      .set("X-Forwarded-For", uniqueClientIp())
      .send({ token: otherToken });
    expect(otherExchange.status).toBe(200);
    const otherSessionToken = sessionCookieToken(otherExchange);

    const cross = await portalGet(portalDl(ticket.id, aid), otherSessionToken);
    expect(cross.status).toBe(404);
  });
});

describe("6D.6 §8/§11 storage & audit failure paths", () => {
  it("readStream() resolution failure ⇒ 503 + REJECTED, no SUCCEEDED", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const aid = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "m.txt");
    await promoteToClean(aid, ws.businessId);
    const att = await prisma.attachment.findUniqueOrThrow({ where: { id: aid } });

    const svc = {
      stat: async () => ({ kind: "payload" as const, bytes: att.sizeBytes }),
      readStream: async () => {
        throw new Error("resolution boom");
      },
    } as unknown as StorageService;
    setStorageServiceForTests(svc);

    const res = await send(ws.agent, "get", staffDl(ticket.id, aid));
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("STORAGE_UNAVAILABLE");
    expect(
      await prisma.auditLog.count({ where: { targetId: aid, action: "ATTACHMENT_DOWNLOAD_REJECTED" } })
    ).toBe(1);
    expect(
      await prisma.auditLog.count({ where: { targetId: aid, action: "ATTACHMENT_DOWNLOAD_SUCCEEDED" } })
    ).toBe(0);
  });

  it("stat→open residual race: swapped short object fails closed post-SUCCEEDED", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const aid = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "m.txt");
    await promoteToClean(aid, ws.businessId);
    const att = await prisma.attachment.findUniqueOrThrow({ where: { id: aid } });

    // §8.3 documented residual: stat verifies N bytes, but the object opened
    // is shorter (simulated replacement between stat and open). The
    // byte-counting Transform underflow check must prevent a clean 200.
    setStorageServiceForTests(
      stubStorageService(
        () => Readable.from([Buffer.alloc(att.sizeBytes - 3, 0x41)]),
        att.sizeBytes
      )
    );

    const anomalySpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(send(ws.agent, "get", staffDl(ticket.id, aid))).rejects.toThrow();
      const anomaly = anomalySpy.mock.calls
        .map((c) => String(c[0]))
        .find((s) => s.includes("attachment_download_stream_error"));
      expect(anomaly).toBeTruthy();
      expect(
        await prisma.auditLog.count({ where: { targetId: aid, action: "ATTACHMENT_DOWNLOAD_REJECTED" } })
      ).toBe(0);
      expect(
        await prisma.auditLog.count({ where: { targetId: aid, action: "ATTACHMENT_DOWNLOAD_SUCCEEDED" } })
      ).toBe(1);
    } finally {
      anomalySpy.mockRestore();
    }
  });

  it("SUCCEEDED audit-write failure ⇒ 503 STORAGE_UNAVAILABLE, stream destroyed, zero bytes, no audit", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const aid = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "m.txt");
    await promoteToClean(aid, ws.businessId);
    const att = await prisma.attachment.findUniqueOrThrow({ where: { id: aid } });

    let captured: Readable | null = null;
    setStorageServiceForTests(
      stubStorageService(() => {
        captured = new Readable({ read() {} });
        return captured;
      }, att.sizeBytes)
    );

    const originalCreate = prisma.auditLog.create.bind(prisma.auditLog);
    const spy = vi
      .spyOn(prisma.auditLog, "create")
      .mockImplementation(((args: unknown) => {
        const action = (args as { data?: { action?: string } }).data?.action;
        if (action === "ATTACHMENT_DOWNLOAD_SUCCEEDED") {
          return Promise.reject(new Error("audit boom"));
        }
        return originalCreate(args as never);
      }) as never);

    try {
      const res = await send(ws.agent, "get", staffDl(ticket.id, aid));
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe("STORAGE_UNAVAILABLE");
      // No download headers / no attachment bytes.
      expect(res.headers["content-disposition"]).toBeUndefined();
      expect(res.text).not.toContain("hello attachment world");
      // Resolved stream destroyed; SUCCEEDED uncommitted; no REJECTED either.
      expect(captured!.destroyed).toBe(true);
      expect(
        await prisma.auditLog.count({ where: { targetId: aid, action: "ATTACHMENT_DOWNLOAD_SUCCEEDED" } })
      ).toBe(0);
      expect(
        await prisma.auditLog.count({ where: { targetId: aid, action: "ATTACHMENT_DOWNLOAD_REJECTED" } })
      ).toBe(0);
    } finally {
      spy.mockRestore();
      setStorageServiceForTests(realStorageService);
    }
  });

  it("REJECTED audit-write failure does not mask the intended 409 response", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const aid = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "m.txt");
    // Still PENDING/QUARANTINED ⇒ 409 ATTACHMENT_NOT_READY path.

    const anomalySpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const originalCreate = prisma.auditLog.create.bind(prisma.auditLog);
    const spy = vi
      .spyOn(prisma.auditLog, "create")
      .mockImplementation(((args: unknown) => {
        const action = (args as { data?: { action?: string } }).data?.action;
        if (action === "ATTACHMENT_DOWNLOAD_REJECTED") {
          return Promise.reject(new Error("audit boom"));
        }
        return originalCreate(args as never);
      }) as never);

    try {
      const res = await send(ws.agent, "get", staffDl(ticket.id, aid));
      // Intended eligibility response preserved — NOT a generic 500.
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("ATTACHMENT_NOT_READY");
      const anomaly = anomalySpy.mock.calls
        .map((c) => String(c[0]))
        .find((s) => s.includes("attachment_download_audit_failed"));
      expect(anomaly).toBeTruthy();
    } finally {
      spy.mockRestore();
      anomalySpy.mockRestore();
    }
  });
});

describe("6D.6 §8.4 dual-error idempotency", () => {
  it("pre-header: source + Transform errors in one lifecycle ⇒ single recovery, writable 503", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const aid = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "m.txt");
    await promoteToClean(aid, ws.businessId);
    const att = await prisma.attachment.findUniqueOrThrow({ where: { id: aid } });

    setStorageServiceForTests(
      stubStorageService(() => {
        let fired = false;
        return new Readable({
          read() {
            if (fired) return;
            fired = true;
            // Oversized first chunk ⇒ Transform fails pre-forwarding;
            // source also errors in the same lifecycle.
            this.push(Buffer.alloc(att.sizeBytes + 5, 0x41));
            this.destroy(new Error("source-boom"));
          },
        });
      }, att.sizeBytes)
    );

    const anomalySpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await send(ws.agent, "get", staffDl(ticket.id, aid));
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe("STORAGE_UNAVAILABLE");
      // Exactly ONE recovery: one anomaly, one response.
      const anomalies = anomalySpy.mock.calls.filter((c) =>
        String(c[0]).includes("attachment_download_stream_error")
      );
      expect(anomalies).toHaveLength(1);
      expect(
        await prisma.auditLog.count({ where: { targetId: aid, action: "ATTACHMENT_DOWNLOAD_REJECTED" } })
      ).toBe(0);
    } finally {
      anomalySpy.mockRestore();
    }
  });

  it("post-header: source + Transform errors ⇒ single recovery, terminated response", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const aid = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "m.txt");
    await promoteToClean(aid, ws.businessId);
    const att = await prisma.attachment.findUniqueOrThrow({ where: { id: aid } });

    const half = Math.floor(att.sizeBytes / 2);
    setStorageServiceForTests(
      stubStorageService(() => {
        let fired = false;
        return new Readable({
          read() {
            if (fired) return;
            fired = true;
            this.push(Buffer.alloc(half, 0x41)); // fits ⇒ headers sent
            this.push(Buffer.alloc(att.sizeBytes - half + 5, 0x42)); // overflows ⇒ Transform fails
            this.destroy(new Error("source-boom"));
          },
        });
      }, att.sizeBytes)
    );

    const anomalySpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(send(ws.agent, "get", staffDl(ticket.id, aid))).rejects.toThrow();
      const anomalies = anomalySpy.mock.calls.filter((c) =>
        String(c[0]).includes("attachment_download_stream_error")
      );
      expect(anomalies).toHaveLength(1);
      expect(
        await prisma.auditLog.count({ where: { targetId: aid, action: "ATTACHMENT_DOWNLOAD_REJECTED" } })
      ).toBe(0);
    } finally {
      anomalySpy.mockRestore();
    }
  });
});

describe("6D.6 §10 rate-limit boundaries", () => {
  it("staff download limiter: 61st request ⇒ 429, and 429 writes no AuditLog", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const aid = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "rl.txt");
    await promoteToClean(aid, ws.businessId);

    const ip = uniqueClientIp();
    let lastStatus = 0;
    for (let i = 0; i < 61; i++) {
      const res = await ws.agent.get(staffDl(ticket.id, aid)).set("X-Forwarded-For", ip);
      lastStatus = res.status;
    }
    expect(lastStatus).toBe(429);

    // The 60 allowed requests each wrote SUCCEEDED; the 429s write nothing.
    const auditFilter = {
      where: {
        targetId: aid,
        action: { in: ["ATTACHMENT_DOWNLOAD_SUCCEEDED", "ATTACHMENT_DOWNLOAD_REJECTED"] as const },
      },
    };
    const auditsAfterLimit = await prisma.auditLog.count(auditFilter);
    const res = await ws.agent.get(staffDl(ticket.id, aid)).set("X-Forwarded-For", ip);
    expect(res.status).toBe(429);
    expect(await prisma.auditLog.count(auditFilter)).toBe(auditsAfterLimit);
  }, 120_000);

  it("portal limiter buckets are independent per customer (same IP)", async () => {
    const ip = uniqueClientIp();
    const sessionA = await createPortalSession();
    const ticketA = await prisma.ticket.findUniqueOrThrow({ where: { id: sessionA.ticketId } });
    const msgA = await prisma.message.findFirstOrThrow({
      where: { ticketId: ticketA.id, senderType: "CUSTOMER" },
    });
    const aidA = await uploadOne(sessionA.staffAgent, staffMsgUpload(ticketA.id, msgA.id), "a.txt");
    await promoteToClean(aidA, sessionA.businessId);

    // Exhaust customer A's bucket (30 allowed, 31st ⇒ 429).
    let lastA = 0;
    for (let i = 0; i < 31; i++) {
      lastA = (await portalGet(portalDl(ticketA.id, aidA), sessionA.sessionToken, ip)).status;
    }
    expect(lastA).toBe(429);

    // Customer B on the SAME IP still has a fresh bucket ⇒ 200.
    const sessionB = await createPortalSession();
    const ticketB = await prisma.ticket.findUniqueOrThrow({ where: { id: sessionB.ticketId } });
    const msgB = await prisma.message.findFirstOrThrow({
      where: { ticketId: ticketB.id, senderType: "CUSTOMER" },
    });
    const aidB = await uploadOne(sessionB.staffAgent, staffMsgUpload(ticketB.id, msgB.id), "b.txt");
    await promoteToClean(aidB, sessionB.businessId);

    const resB = await portalGet(portalDl(ticketB.id, aidB), sessionB.sessionToken, ip);
    expect(resB.status).toBe(200);
  }, 120_000);
});

describe("6D.6 §12 deletion edge cases + CDP failure handling", () => {
  it("delete during SCANNING ⇒ fenced delete succeeds, audit + CDP produced", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const aid = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "scan.txt");
    await prisma.attachment.update({
      where: { id: aid },
      data: { scanStatus: "SCANNING" },
    });

    const res = await send(ws.agent, "delete", staffDel(ticket.id, aid));
    expect(res.status).toBe(200);
    const att = await prisma.attachment.findUniqueOrThrow({ where: { id: aid } });
    expect(att.deletedAt).not.toBeNull();
    expect(att.storageStatus).toBe("DELETE_PENDING");
    expect(
      await prisma.auditLog.count({
        where: { targetId: aid, action: "ATTACHMENT_DELETION_REQUESTED" },
      })
    ).toBe(1);
    expect(
      await prisma.attachmentCleanupRecord.count({
        where: { businessId: ws.businessId, reason: "STAFF_DELETED" },
      })
    ).toBe(1);
  });

  it("CDP INSERT failure post-commit ⇒ 200 success + production_failed anomaly, no record", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const aid = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "cdp.txt");
    await promoteToClean(aid, ws.businessId);

    // Fail only the post-commit CDP INSERT (global prisma.$queryRaw).
    const originalQueryRaw = prisma.$queryRaw.bind(prisma);
    const spy = vi
      .spyOn(prisma, "$queryRaw")
      .mockImplementation(((strings: TemplateStringsArray, ...values: unknown[]) => {
        const sql = Array.from(strings).join(" ");
        if (sql.includes('INSERT INTO "AttachmentCleanupRecord"')) {
          return Promise.reject(new Error("cdp insert boom"));
        }
        return (originalQueryRaw as (...a: unknown[]) => unknown)(strings, ...values);
      }) as never);

    const anomalySpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await send(ws.agent, "delete", staffDel(ticket.id, aid));
      // Delete tx committed ⇒ API returns success (§16).
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ deleted: true });
      const att = await prisma.attachment.findUniqueOrThrow({ where: { id: aid } });
      expect(att.deletedAt).not.toBeNull();
      expect(att.storageStatus).toBe("DELETE_PENDING");
      expect(
        await prisma.attachmentCleanupRecord.count({ where: { businessId: ws.businessId } })
      ).toBe(0);
      const anomaly = anomalySpy.mock.calls
        .map((c) => String(c[0]))
        .find((s) => s.includes("attachment_cdp_production_failed"));
      expect(anomaly).toBeTruthy();
    } finally {
      spy.mockRestore();
      anomalySpy.mockRestore();
    }
  });

  it("CDP identity mismatch ⇒ 200 success, mismatch anomaly, foreign record not adopted", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const aid = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "idm.txt");
    await promoteToClean(aid, ws.businessId);
    const att = await prisma.attachment.findUniqueOrThrow({ where: { id: aid } });

    // Pre-existing cleanup record on the same storageKey with WRONG bytes —
    // simulates a foreign/conflicting record (§8.6 identity check).
    await prisma.attachmentCleanupRecord.create({
      data: {
        businessId: ws.businessId,
        storageKey: att.storageKey,
        attemptId: att.uploadAttemptId,
        storageProvider: "local",
        bytes: BigInt(att.sizeBytes + 999),
        reason: "ORPHAN",
        status: "PENDING",
      },
    });

    const anomalySpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await send(ws.agent, "delete", staffDel(ticket.id, aid));
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ deleted: true });

      const mism = anomalySpy.mock.calls
        .map((c) => String(c[0]))
        .find((s) => s.includes("attachment_cdp_identity_mismatch"));
      expect(mism).toBeTruthy();
      const prod = anomalySpy.mock.calls
        .map((c) => String(c[0]))
        .find((s) => s.includes("attachment_cdp_production_failed"));
      expect(prod).toBeTruthy();

      // The foreign record was NOT adopted/mutated — bytes unchanged.
      const existing = await prisma.attachmentCleanupRecord.findUniqueOrThrow({
        where: { storageKey: att.storageKey },
      });
      expect(Number(existing.bytes)).toBe(att.sizeBytes + 999);
    } finally {
      anomalySpy.mockRestore();
    }
  });

  it("crash-window: delete committed, CDP absent ⇒ row matches §8.5 class-2 backfill predicate", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const aid = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "crash.txt");
    await promoteToClean(aid, ws.businessId);

    // Force the crash window: CDP insert fails after delete commit.
    const originalQueryRaw = prisma.$queryRaw.bind(prisma);
    const spy = vi
      .spyOn(prisma, "$queryRaw")
      .mockImplementation(((strings: TemplateStringsArray, ...values: unknown[]) => {
        const sql = Array.from(strings).join(" ");
        if (sql.includes('INSERT INTO "AttachmentCleanupRecord"')) {
          return Promise.reject(new Error("crash before cdp"));
        }
        return (originalQueryRaw as (...a: unknown[]) => unknown)(strings, ...values);
      }) as never);
    const anomalySpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await send(ws.agent, "delete", staffDel(ticket.id, aid));
      expect(res.status).toBe(200);
    } finally {
      spy.mockRestore();
      anomalySpy.mockRestore();
    }

    // Strongest valid isolated assertion: the row state is EXACTLY the
    // 6D.5 §8.5 class-2 backfill candidate predicate —
    //   deletedAt IS NOT NULL AND storageStatus='DELETE_PENDING'
    //   AND NOT EXISTS cleanup record for its storageKey.
    // NOTE: the §8.5 sweep itself is 6D.5 scope and is NOT yet implemented
    // in this codebase; this test verifies only the producer-side state
    // that the sweep will select. Do not claim the sweep exists.
    const att = await prisma.attachment.findUniqueOrThrow({ where: { id: aid } });
    expect(att.deletedAt).not.toBeNull();
    expect(att.storageStatus).toBe("DELETE_PENDING");
    const record = await prisma.attachmentCleanupRecord.findUnique({
      where: { storageKey: att.storageKey },
    });
    expect(record).toBeNull();
  });
});

describe("6D.6 §5/§9 DTO & header details", () => {
  it("portal list excludes internal-note rows at the query predicate level", async () => {
    const session = await createPortalSession();
    const ticket = await prisma.ticket.findUniqueOrThrow({ where: { id: session.ticketId } });
    const staffMsg = await prisma.message.create({
      data: { ticketId: ticket.id, senderType: "STAFF", userId: session.ownerUserId, body: "r" },
    });
    const note = await prisma.internalNote.create({
      data: { businessId: session.businessId, ticketId: ticket.id, authorUserId: session.ownerUserId, body: "n" },
    });
    await uploadOne(session.staffAgent, staffMsgUpload(ticket.id, staffMsg.id), "pub.txt");
    await uploadOne(session.staffAgent, staffNoteUpload(ticket.id, note.id), "priv.txt");

    const spy = vi.spyOn(prisma.attachment, "findMany");
    try {
      const res = await portalGet(portalList(ticket.id), session.sessionToken);
      expect(res.status).toBe(200);
      const listCall = spy.mock.calls.find((c) => {
        const where = (c[0] as { where?: { ticketId?: string } } | undefined)?.where;
        return where?.ticketId === ticket.id;
      });
      expect(listCall).toBeTruthy();
      const where = (listCall![0] as { where: Record<string, unknown> }).where;
      // Defense-in-depth conjuncts present in the QUERY, not post-filtered.
      expect(where).toMatchObject({ messageId: { not: null }, internalNoteId: null });
    } finally {
      spy.mockRestore();
    }
  });

  it("serves stored MIME type; request Content-Type is ignored", async () => {
    const ws = await registerOwner();
    const { ticket, staffMessage } = await createTicketWithMessage(ws);
    const aid = await uploadOne(ws.agent, staffMsgUpload(ticket.id, staffMessage.id), "mime.txt");
    await promoteToClean(aid, ws.businessId);

    const res = await ws.agent
      .get(staffDl(ticket.id, aid))
      .set("X-Forwarded-For", uniqueClientIp())
      .set("Content-Type", "application/json"); // hostile request header — ignored
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/plain");
    expect(res.headers["content-disposition"]).toContain("attachment");
  });
});
