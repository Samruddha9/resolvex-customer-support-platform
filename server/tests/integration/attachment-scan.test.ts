/**
 * Stage 6D.5-A — scan lifecycle + cleanup-claim DB protocol tests.
 * Contract v0.4 §6 (SC0–SC7, §6.6 eligibility) and §8.1/§8.2 (S8/S9R
 * production ports). Real Postgres; concurrency via two-transaction races.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "../../src/lib/prisma";
import {
  trackCreatedUser,
  trackCreatedBusiness,
  cleanupTrackedRecords,
  disconnectPrisma,
} from "../helpers/db";
import {
  sc1Candidates,
  sc1Claim,
  sc0Release,
  sc2Renew,
  sc4PhaseA,
  sc4PhaseC,
  sc5Infected,
  sc6Error,
  sc7Candidates,
  sc7Claim,
  sc7ReconciliationRequired,
  manualRetryEligible,
} from "../../src/modules/attachments/scan-protocols";
import { s8Claim, s8Complete, s8Fail, s8Renew, s9r, newCuid } from "../../src/modules/attachments/protocols";

const suffix = () => Math.random().toString(36).slice(2, 10);
const uid = (p: string) => `${p}_${suffix()}`;
const WORKER = "w_scan_test";

type Db = Prisma.TransactionClient | typeof prisma;
const rows = <T = Record<string, unknown>>(db: Db, q: Prisma.Sql) => db.$queryRaw<T[]>(q);
const one = async <T = Record<string, unknown>>(db: Db, q: Prisma.Sql) =>
  (await rows<T>(db, q))[0] as T | undefined;

const txOpts = { timeout: 30000, maxWait: 30000 } as const;

// ---------------------------------------------------------------------------
// Fixtures — minimal committed-attachment chain
// ---------------------------------------------------------------------------

async function mkBusiness() {
  const b = await prisma.business.create({ data: { name: `Biz ${suffix()}`, slug: `biz-${suffix()}` } });
  trackCreatedBusiness(b.id);
  return b;
}
async function mkUser() {
  const u = await prisma.user.create({
    data: { email: `u-${suffix()}@resolvex.test`, name: "Test User", passwordHash: "x" },
  });
  trackCreatedUser(u.id);
  return u;
}
async function mkCustomer(businessId: string) {
  return prisma.customer.create({ data: { businessId, name: `Cust ${suffix()}` } });
}
async function mkTicket(businessId: string, customerId: string) {
  const s = suffix();
  return prisma.ticket.create({
    data: { businessId, customerId, reference: `T-${s.toUpperCase()}`, subject: "subj", description: "desc" },
  });
}
async function mkMessage(ticketId: string, userId: string) {
  return prisma.message.create({ data: { ticketId, senderType: "STAFF", userId, body: "hello" } });
}

interface ScanFixture {
  biz: string;
  attachmentId: string;
  attemptId: string;
  storageKey: string;
  messageId: string;
}

/**
 * Minimal committed attachment: business→user→customer→ticket→message→
 * idempotency(COMPLETED)→attempt(COMPLETED)→storageObjectKey→attachment.
 * Defaults to scanStatus=PENDING, storageStatus=QUARANTINED.
 */
async function mkScanAttachment(opts?: {
  biz?: string;
  scanStatus?: "PENDING" | "SCANNING" | "CLEAN" | "INFECTED" | "ERROR";
  storageStatus?: "QUARANTINED" | "PROMOTION_PENDING" | "CLEAN" | "DELETE_PENDING" | "DELETED" | "RECONCILIATION_REQUIRED";
  deleted?: boolean;
  sizeBytes?: number;
}): Promise<ScanFixture> {
  const bizId = opts?.biz ?? (await mkBusiness()).id;
  const user = await mkUser();
  const customer = await mkCustomer(bizId);
  const ticket = await mkTicket(bizId, customer.id);
  const message = await mkMessage(ticket.id, user.id);

  const idem = await prisma.attachmentUploadIdempotency.create({
    data: {
      businessId: bizId,
      actorKey: `STAFF:${user.id}`,
      actorUserId: user.id,
      parentType: "MESSAGE",
      parentId: message.id,
      keyHash: `kh_${suffix()}`,
      status: "COMPLETED",
      responseBody: {},
      expiresAt: new Date(Date.now() + 3600_000),
    },
  });
  const attempt = await prisma.attachmentUploadAttempt.create({
    data: {
      idempotencyKeyId: idem.id,
      businessId: bizId,
      attemptNo: 1,
      // attachment_verify_attempt_authorization requires a live PROCESSING
      // attempt at Attachment INSERT time (the committed row's attempt
      // history is irrelevant to scan protocols).
      status: "PROCESSING",
      requestHash: `rh_${suffix()}`,
    },
  });
  // Lease must be DB-clock based: leaseExpiresAt is `timestamp` (no tz) and
  // app-clock Dates compare incorrectly against now() across timezones.
  await exec(
    prisma,
    Prisma.sql`UPDATE "AttachmentUploadAttempt"
      SET "leaseToken"=${`tok_${suffix()}`},"leaseExpiresAt"=now()+interval '10 minutes'
      WHERE "id"=${attempt.id}`
  );
  const key = uid("key");
  await prisma.storageObjectKey.create({ data: { key, businessId: bizId, attemptId: attempt.id } });
  const att = await prisma.attachment.create({
    data: {
      businessId: bizId,
      ticketId: ticket.id,
      messageId: message.id,
      filename: "f.bin",
      mimeType: "application/octet-stream",
      sizeBytes: opts?.sizeBytes ?? 100,
      storageKey: key,
      storageProvider: "local",
      scanStatus: opts?.scanStatus ?? "PENDING",
      storageStatus: opts?.storageStatus ?? "QUARANTINED",
      uploadAttemptId: attempt.id,
      uploadedByUserId: user.id,
      deletedAt: opts?.deleted ? new Date() : null,
    },
  });
  return { biz: bizId, attachmentId: att.id, attemptId: attempt.id, storageKey: key, messageId: message.id };
}

const attRow = (id: string) =>
  one<{
    scanStatus: string; storageStatus: string; scanAttempts: number;
    scanErrorClass: string | null; scanLeaseToken: string | null;
    scanLeaseExpiresAt: Date | null; lastScannedAt: Date | null;
    scanStartedAt: Date | null; deletedAt: Date | null;
  }>(
    prisma,
    Prisma.sql`SELECT "scanStatus","storageStatus","scanAttempts","scanErrorClass",
      "scanLeaseToken","scanLeaseExpiresAt","lastScannedAt","scanStartedAt","deletedAt"
      FROM "Attachment" WHERE "id"=${id}`
  );

const setScan = (id: string, sets: Prisma.Sql) =>
  exec(prisma, Prisma.sql`UPDATE "Attachment" SET ${sets},"updatedAt"=now() WHERE "id"=${id}`);
const exec = (db: Db, q: Prisma.Sql) => db.$executeRaw(q);

const claim = (biz: string, aid: string) =>
  prisma.$transaction((tx) => sc1Claim(tx, { biz, aid, workerId: WORKER }), txOpts);

const auditCount = (biz: string, action: string, targetId: string) =>
  prisma.auditLog.count({ where: { businessId: biz, action: action as never, targetId } });

beforeAll(async () => {
  await prisma.$queryRaw`SELECT 1`;
});

afterAll(async () => {
  await cleanupTrackedRecords();
  await disconnectPrisma();
});

// ===========================================================================
// SC-T01 – SC-T03 : SC1 claim single-winner, lease protection, reclaim
// ===========================================================================

describe("SC1 claim (SC-T01..T03, T12)", () => {
  it("SC-T01: two concurrent claims → exactly one winner, attempts +1 once", async () => {
    const f = await mkScanAttachment();
    const [ra, rb] = await Promise.all([
      prisma.$transaction((tx) => sc1Claim(tx, { biz: f.biz, aid: f.attachmentId, workerId: "w1" }), txOpts).then(
        (v) => ({ ok: true as const, v }),
        (e) => ({ ok: false as const, e })
      ),
      prisma.$transaction((tx) => sc1Claim(tx, { biz: f.biz, aid: f.attachmentId, workerId: "w2" }), txOpts).then(
        (v) => ({ ok: true as const, v }),
        (e) => ({ ok: false as const, e })
      ),
    ]);
    const wins = [ra, rb].filter((r) => r.ok && r.v !== null);
    expect(wins).toHaveLength(1);
    const row = await attRow(f.attachmentId);
    expect(row?.scanStatus).toBe("SCANNING");
    expect(row?.scanAttempts).toBe(1);
    expect(await auditCount(f.biz, "ATTACHMENT_SCAN_STARTED", f.attachmentId)).toBe(1);
  });

  it("SC-T02: claim on SCANNING+unexpired lease → rc=0 (null)", async () => {
    const f = await mkScanAttachment();
    const c = await claim(f.biz, f.attachmentId);
    expect(c).not.toBeNull();
    const again = await claim(f.biz, f.attachmentId);
    expect(again).toBeNull();
    expect((await attRow(f.attachmentId))?.scanAttempts).toBe(1);
  });

  it("SC-T03: expired-lease reclaim rotates token; stale token fenced out", async () => {
    const f = await mkScanAttachment();
    const c1 = await claim(f.biz, f.attachmentId);
    expect(c1).not.toBeNull();
    await setScan(f.attachmentId, Prisma.sql`"scanLeaseExpiresAt"=now()-interval '1 second'`);
    const c2 = await claim(f.biz, f.attachmentId);
    expect(c2).not.toBeNull();
    expect(c2!.scanLeaseToken).not.toBe(c1!.scanLeaseToken);
    const row = await attRow(f.attachmentId);
    expect(row?.scanAttempts).toBe(2);
    // Stale worker fenced: renewal and verdicts with old token all rc=0.
    expect(await prisma.$transaction((tx) => sc2Renew(tx, { aid: f.attachmentId, tok: c1!.scanLeaseToken }))).toBe(false);
    expect(
      await prisma.$transaction((tx) => sc4PhaseA(tx, { biz: f.biz, aid: f.attachmentId, tok: c1!.scanLeaseToken, workerId: "stale" }))
    ).toBe(false);
  });

  it("SC-T12: candidate scan is bounded, ordered, and excludes ineligible rows", async () => {
    const biz = (await mkBusiness()).id;
    const mk = () => mkScanAttachment({ biz });
    const a = await mk();
    const b = await mk();
    const c = await mk();
    // Ineligible rows in same business:
    const live = await mkScanAttachment({ biz }); // will be claimed → live SCANNING lease
    await claim(live.biz, live.attachmentId);
    await mkScanAttachment({ biz, scanStatus: "CLEAN", storageStatus: "CLEAN" });
    await mkScanAttachment({ biz, storageStatus: "DELETE_PENDING" });
    await mkScanAttachment({ biz, deleted: true });

    const all = await sc1Candidates(50);
    const bizIds = all.filter((x) => x.businessId === biz).map((x) => x.id);
    expect(bizIds).toEqual(expect.arrayContaining([a.attachmentId, b.attachmentId, c.attachmentId]));
    expect(bizIds).not.toContain(live.attachmentId);
    expect(bizIds).toHaveLength(3);

    const limited = await sc1Candidates(2);
    const limitedBiz = limited.filter((x) => x.businessId === biz);
    expect(limitedBiz.length).toBeLessThanOrEqual(2);
    // Oldest-first ordering within the business slice.
    const order = [a, b, c].map((f) => f.attachmentId);
    const pos = limitedBiz.map((x) => order.indexOf(x.id));
    expect(pos).toEqual([...pos].sort((x, y) => x - y));
  });
});

// ===========================================================================
// SC-T04 : SC2 renewal fencing
// ===========================================================================

describe("SC2 lease renewal (SC-T04, SC-T16)", () => {
  it("renews under SCANNING and under CLEAN+PROMOTION_PENDING; fails when CLEAN+CLEAN or stale", async () => {
    const f = await mkScanAttachment();
    const c = await claim(f.biz, f.attachmentId);
    expect(c).not.toBeNull();
    const before = (await attRow(f.attachmentId))!.scanLeaseExpiresAt!.getTime();
    expect(await prisma.$transaction((tx) => sc2Renew(tx, { aid: f.attachmentId, tok: c!.scanLeaseToken }))).toBe(true);
    const after = (await attRow(f.attachmentId))!.scanLeaseExpiresAt!.getTime();
    expect(after).toBeGreaterThan(before);

    // Phase A → CLEAN+PROMOTION_PENDING: renewal still works (SC-T16).
    expect(
      await prisma.$transaction((tx) => sc4PhaseA(tx, { biz: f.biz, aid: f.attachmentId, tok: c!.scanLeaseToken, workerId: WORKER }))
    ).toBe(true);
    expect(await prisma.$transaction((tx) => sc2Renew(tx, { aid: f.attachmentId, tok: c!.scanLeaseToken }))).toBe(true);

    // Phase C → CLEAN+CLEAN, tokens NULLed: renewal fails (SC-T16).
    expect(await prisma.$transaction((tx) => sc4PhaseC(tx, { aid: f.attachmentId, tok: c!.scanLeaseToken }))).toBe(true);
    expect(await prisma.$transaction((tx) => sc2Renew(tx, { aid: f.attachmentId, tok: c!.scanLeaseToken }))).toBe(false);
    // Stale token under SCANNING also fails.
    const f2 = await mkScanAttachment();
    const c2 = await claim(f2.biz, f2.attachmentId);
    expect(await prisma.$transaction((tx) => sc2Renew(tx, { aid: f2.attachmentId, tok: "scn_bogus" }))).toBe(false);
    expect(c2).not.toBeNull();
  });
});

// ===========================================================================
// SC-T05/T06/T08 : SC4 verdict fencing + happy path
// ===========================================================================

describe("SC4 CLEAN verdict (SC-T05, T06, T08)", () => {
  it("SC-T05: Phase A fenced — wrong token / expired lease / deletedAt / wrong state all rc=0", async () => {
    const f = await mkScanAttachment();
    const c = await claim(f.biz, f.attachmentId);

    expect(
      await prisma.$transaction((tx) => sc4PhaseA(tx, { biz: f.biz, aid: f.attachmentId, tok: "scn_wrong", workerId: WORKER }))
    ).toBe(false);

    await setScan(f.attachmentId, Prisma.sql`"scanLeaseExpiresAt"=now()-interval '1 second'`);
    expect(
      await prisma.$transaction((tx) => sc4PhaseA(tx, { biz: f.biz, aid: f.attachmentId, tok: c!.scanLeaseToken, workerId: WORKER }))
    ).toBe(false);
    // Restore live lease for the deletedAt case.
    await setScan(f.attachmentId, Prisma.sql`"scanLeaseExpiresAt"=now()+interval '5 minutes'`);
    await exec(prisma, Prisma.sql`UPDATE "Attachment" SET "deletedAt"=now() WHERE "id"=${f.attachmentId}`);
    expect(
      await prisma.$transaction((tx) => sc4PhaseA(tx, { biz: f.biz, aid: f.attachmentId, tok: c!.scanLeaseToken, workerId: WORKER }))
    ).toBe(false);
    const row = await attRow(f.attachmentId);
    expect(row?.scanStatus).toBe("SCANNING"); // unchanged — no CLEAN without verdict
  });

  it("SC-T06: happy path — Phase A → PROMOTION_PENDING (lease refreshed, token kept), Phase C → CLEAN", async () => {
    const f = await mkScanAttachment();
    const c = await claim(f.biz, f.attachmentId);
    const leaseBefore = (await attRow(f.attachmentId))!.scanLeaseExpiresAt!.getTime();

    expect(
      await prisma.$transaction((tx) => sc4PhaseA(tx, { biz: f.biz, aid: f.attachmentId, tok: c!.scanLeaseToken, workerId: WORKER }))
    ).toBe(true);
    let row = await attRow(f.attachmentId);
    expect(row?.scanStatus).toBe("CLEAN");
    expect(row?.storageStatus).toBe("PROMOTION_PENDING");
    expect(row?.scanLeaseToken).toBe(c!.scanLeaseToken); // retained for R5 promote
    expect(row!.scanLeaseExpiresAt!.getTime()).toBeGreaterThan(leaseBefore); // refreshed window
    expect(row?.lastScannedAt).not.toBeNull();
    expect(await auditCount(f.biz, "ATTACHMENT_SCAN_PASSED", f.attachmentId)).toBe(1);

    expect(await prisma.$transaction((tx) => sc4PhaseC(tx, { aid: f.attachmentId, tok: c!.scanLeaseToken }))).toBe(true);
    row = await attRow(f.attachmentId);
    expect(row?.storageStatus).toBe("CLEAN");
    expect(row?.scanLeaseToken).toBeNull();
    expect(row?.scanLeaseExpiresAt).toBeNull();
    // Download-eligibility invariant (§9.8): both statuses CLEAN.
    expect(row?.scanStatus).toBe("CLEAN");
  });

  it("SC-T08: duplicate Phase A / Phase C are fenced no-ops", async () => {
    const f = await mkScanAttachment();
    const c = await claim(f.biz, f.attachmentId);
    expect(
      await prisma.$transaction((tx) => sc4PhaseA(tx, { biz: f.biz, aid: f.attachmentId, tok: c!.scanLeaseToken, workerId: WORKER }))
    ).toBe(true);
    // Duplicate Phase A: row no longer SCANNING → rc=0.
    expect(
      await prisma.$transaction((tx) => sc4PhaseA(tx, { biz: f.biz, aid: f.attachmentId, tok: c!.scanLeaseToken, workerId: WORKER }))
    ).toBe(false);
    expect(await prisma.$transaction((tx) => sc4PhaseC(tx, { aid: f.attachmentId, tok: c!.scanLeaseToken }))).toBe(true);
    // Duplicate Phase C: tokens NULL → rc=0.
    expect(await prisma.$transaction((tx) => sc4PhaseC(tx, { aid: f.attachmentId, tok: c!.scanLeaseToken }))).toBe(false);
    expect(await auditCount(f.biz, "ATTACHMENT_SCAN_PASSED", f.attachmentId)).toBe(1);
  });
});

// ===========================================================================
// SC-T07/T07a/T07b : SC7 PROMOTION_PENDING recovery
// ===========================================================================

describe("SC7 recovery (SC-T07, T07a, T07b)", () => {
  /** Drive a fixture to CLEAN+PROMOTION_PENDING with a live lease (Phase A). */
  async function toPromotionPending() {
    const f = await mkScanAttachment();
    const c = await claim(f.biz, f.attachmentId);
    await prisma.$transaction((tx) =>
      sc4PhaseA(tx, { biz: f.biz, aid: f.attachmentId, tok: c!.scanLeaseToken, workerId: WORKER })
    );
    return { f, c: c! };
  }

  it("SC-T07: residue excluded while lease live → expire → SC7 claim rotates token → Phase C completes; attempts/audit untouched", async () => {
    const { f, c } = await toPromotionPending();

    // Live lease: candidate scan and claim both exclude the row.
    expect((await sc7Candidates(50)).some((x) => x.id === f.attachmentId)).toBe(false);
    expect(
      await prisma.$transaction((tx) => sc7Claim(tx, { biz: f.biz, aid: f.attachmentId }))
    ).toBeNull();

    // Expire the lease → recoverable.
    await setScan(f.attachmentId, Prisma.sql`"scanLeaseExpiresAt"=now()-interval '1 second'`);
    expect((await sc7Candidates(50)).some((x) => x.id === f.attachmentId)).toBe(true);

    const c7 = await prisma.$transaction((tx) => sc7Claim(tx, { biz: f.biz, aid: f.attachmentId }));
    expect(c7).not.toBeNull();
    expect(c7!.scanLeaseToken).not.toBe(c.scanLeaseToken); // rotation fences old worker

    const row = await attRow(f.attachmentId);
    expect(row?.scanStatus).toBe("CLEAN"); // verdict stands — untouched
    expect(row?.storageStatus).toBe("PROMOTION_PENDING");
    expect(row?.scanAttempts).toBe(1); // no new attempt consumed
    expect(await auditCount(f.biz, "ATTACHMENT_SCAN_STARTED", f.attachmentId)).toBe(1); // no second scan audit

    // SC2 renewal works under CLEAN+PROMOTION_PENDING with the new token.
    expect(await prisma.$transaction((tx) => sc2Renew(tx, { aid: f.attachmentId, tok: c7!.scanLeaseToken }))).toBe(true);
    // Phase C completes with the rotated token.
    expect(await prisma.$transaction((tx) => sc4PhaseC(tx, { aid: f.attachmentId, tok: c7!.scanLeaseToken }))).toBe(true);
    const done = await attRow(f.attachmentId);
    expect(done?.storageStatus).toBe("CLEAN");
    expect(done?.scanLeaseToken).toBeNull();
  });

  it("SC-T07a: stale token Phase C fails; deletedAt mid-recovery aborts claim and Phase C", async () => {
    const { f, c } = await toPromotionPending();
    await setScan(f.attachmentId, Prisma.sql`"scanLeaseExpiresAt"=now()-interval '1 second'`);
    const c7 = await prisma.$transaction((tx) => sc7Claim(tx, { biz: f.biz, aid: f.attachmentId }));
    expect(c7).not.toBeNull();

    // Old (pre-rotation) token cannot complete.
    expect(await prisma.$transaction((tx) => sc4PhaseC(tx, { aid: f.attachmentId, tok: c.scanLeaseToken }))).toBe(false);

    // Deletion mid-recovery: Phase C fence has no deletedAt predicate BUT
    // the delete path moves storageStatus to DELETE_PENDING → rc=0.
    await exec(
      prisma,
      Prisma.sql`UPDATE "Attachment" SET "deletedAt"=now(),"storageStatus"='DELETE_PENDING' WHERE "id"=${f.attachmentId}`
    );
    expect(await prisma.$transaction((tx) => sc4PhaseC(tx, { aid: f.attachmentId, tok: c7!.scanLeaseToken }))).toBe(false);
    // A fresh SC7 claim on a deleted row is also impossible.
    const f2 = await toPromotionPending();
    await setScan(f2.f.attachmentId, Prisma.sql`"scanLeaseExpiresAt"=now()-interval '1 second'`);
    await exec(prisma, Prisma.sql`UPDATE "Attachment" SET "deletedAt"=now() WHERE "id"=${f2.f.attachmentId}`);
    expect(await prisma.$transaction((tx) => sc7Claim(tx, { biz: f2.f.biz, aid: f2.f.attachmentId }))).toBeNull();
  });

  it("SC-T07b: byte-mismatch path → RECONCILIATION_REQUIRED, tokens retained, Phase C never commits", async () => {
    const { f } = await toPromotionPending();
    await setScan(f.attachmentId, Prisma.sql`"scanLeaseExpiresAt"=now()-interval '1 second'`);
    const c7 = await prisma.$transaction((tx) => sc7Claim(tx, { biz: f.biz, aid: f.attachmentId }));
    expect(c7).not.toBeNull();

    expect(
      await prisma.$transaction((tx) => sc7ReconciliationRequired(tx, { biz: f.biz, aid: f.attachmentId, tok: c7!.scanLeaseToken }))
    ).toBe(true);
    const row = await attRow(f.attachmentId);
    expect(row?.storageStatus).toBe("RECONCILIATION_REQUIRED");
    expect(row?.scanLeaseToken).toBe(c7!.scanLeaseToken); // retained for investigation
    expect(await prisma.$transaction((tx) => sc4PhaseC(tx, { aid: f.attachmentId, tok: c7!.scanLeaseToken }))).toBe(false);
    // Wrong token cannot mark reconciliation either.
    const f2 = await toPromotionPending();
    await setScan(f2.f.attachmentId, Prisma.sql`"scanLeaseExpiresAt"=now()-interval '1 second'`);
    await prisma.$transaction((tx) => sc7Claim(tx, { biz: f2.f.biz, aid: f2.f.attachmentId }));
    expect(
      await prisma.$transaction((tx) => sc7ReconciliationRequired(tx, { biz: f2.f.biz, aid: f2.f.attachmentId, tok: "scn_wrong" }))
    ).toBe(false);
  });
});

// ===========================================================================
// SC-T09/T10/T11 : SC5 INFECTED, SC6 ERROR + eligibility, delete-during-scan
// ===========================================================================

describe("SC5/SC6 verdicts (SC-T09, T10, T11)", () => {
  it("SC-T09: INFECTED is terminal — tokens cleared, QUARANTINED kept, SC1 never reclaims", async () => {
    const f = await mkScanAttachment();
    const c = await claim(f.biz, f.attachmentId);
    expect(
      await prisma.$transaction((tx) => sc5Infected(tx, { biz: f.biz, aid: f.attachmentId, tok: c!.scanLeaseToken, workerId: WORKER }))
    ).toBe(true);
    const row = await attRow(f.attachmentId);
    expect(row?.scanStatus).toBe("INFECTED");
    expect(row?.storageStatus).toBe("QUARANTINED");
    expect(row?.scanLeaseToken).toBeNull();
    expect(row?.scanErrorClass).toBeNull(); // signature never persisted
    expect(row?.lastScannedAt).not.toBeNull();
    expect(await auditCount(f.biz, "ATTACHMENT_SCAN_INFECTED", f.attachmentId)).toBe(1);

    expect(await claim(f.biz, f.attachmentId)).toBeNull();
    expect((await sc1Candidates(50)).some((x) => x.id === f.attachmentId)).toBe(false);
    // Duplicate verdict fenced.
    expect(
      await prisma.$transaction((tx) => sc5Infected(tx, { biz: f.biz, aid: f.attachmentId, tok: c!.scanLeaseToken, workerId: WORKER }))
    ).toBe(false);
  });

  it("SC-T10: ERROR verdict + class; auto-retry eligibility at +60s/+300s; attempt≥3 ineligible; manual class gate", async () => {
    const f = await mkScanAttachment();
    const c = await claim(f.biz, f.attachmentId);
    expect(
      await prisma.$transaction((tx) =>
        sc6Error(tx, { biz: f.biz, aid: f.attachmentId, tok: c!.scanLeaseToken, errorClass: "SCAN_TIMEOUT", workerId: WORKER })
      )
    ).toBe(true);
    let row = await attRow(f.attachmentId);
    expect(row?.scanStatus).toBe("ERROR");
    expect(row?.scanErrorClass).toBe("SCAN_TIMEOUT");
    expect(row?.scanLeaseToken).toBeNull();
    const audit = await prisma.auditLog.findFirst({
      where: { businessId: f.biz, action: "ATTACHMENT_SCAN_FAILED", targetId: f.attachmentId },
    });
    expect((audit?.metadata as { errorClass?: string }).errorClass).toBe("SCAN_TIMEOUT");

    // Eligibility timing: attempt 1 → +60 s; attempt 2 → +300 s; ≥3 → never.
    const eligible = async () => (await sc1Candidates(50)).some((x) => x.id === f.attachmentId);
    await exec(
      prisma,
      Prisma.sql`UPDATE "Attachment" SET "scanAttempts"=1,"lastScannedAt"=now()-interval '61 seconds' WHERE "id"=${f.attachmentId}`
    );
    expect(await eligible()).toBe(true);
    await exec(
      prisma,
      Prisma.sql`UPDATE "Attachment" SET "lastScannedAt"=now()-interval '59 seconds' WHERE "id"=${f.attachmentId}`
    );
    expect(await eligible()).toBe(false);
    await exec(
      prisma,
      Prisma.sql`UPDATE "Attachment" SET "scanAttempts"=2,"lastScannedAt"=now()-interval '299 seconds' WHERE "id"=${f.attachmentId}`
    );
    expect(await eligible()).toBe(false);
    await exec(
      prisma,
      Prisma.sql`UPDATE "Attachment" SET "lastScannedAt"=now()-interval '301 seconds' WHERE "id"=${f.attachmentId}`
    );
    expect(await eligible()).toBe(true);
    await exec(
      prisma,
      Prisma.sql`UPDATE "Attachment" SET "scanAttempts"=3,"lastScannedAt"=now()-interval '1 day' WHERE "id"=${f.attachmentId}`
    );
    expect(await eligible()).toBe(false);
    // Claim path uses the same predicate.
    await exec(
      prisma,
      Prisma.sql`UPDATE "Attachment" SET "scanAttempts"=1,"lastScannedAt"=now()-interval '1 hour' WHERE "id"=${f.attachmentId}`
    );
    expect(await claim(f.biz, f.attachmentId)).not.toBeNull();

    // Manual retry: recoverable class eligible, SIZE_REJECTED not.
    await exec(
      prisma,
      Prisma.sql`UPDATE "Attachment" SET "scanStatus"='ERROR',"scanErrorClass"='PROTOCOL_ERROR',"scanLeaseToken"=NULL,"scanLeaseExpiresAt"=NULL,"lastScannedAt"=now() WHERE "id"=${f.attachmentId}`
    );
    expect(await manualRetryEligible(f.biz, f.attachmentId)).toBe(true);
    await exec(prisma, Prisma.sql`UPDATE "Attachment" SET "scanErrorClass"='SIZE_REJECTED' WHERE "id"=${f.attachmentId}`);
    expect(await manualRetryEligible(f.biz, f.attachmentId)).toBe(false);
    await exec(prisma, Prisma.sql`UPDATE "Attachment" SET "scanStatus"='CLEAN' WHERE "id"=${f.attachmentId}`);
    expect(await manualRetryEligible(f.biz, f.attachmentId)).toBe(false);
  });

  it("SC-T11: delete-during-scan — verdict commits fenced rc=0, no CLEAN", async () => {
    const f = await mkScanAttachment();
    const c = await claim(f.biz, f.attachmentId);
    await exec(prisma, Prisma.sql`UPDATE "Attachment" SET "deletedAt"=now() WHERE "id"=${f.attachmentId}`);
    expect(
      await prisma.$transaction((tx) => sc4PhaseA(tx, { biz: f.biz, aid: f.attachmentId, tok: c!.scanLeaseToken, workerId: WORKER }))
    ).toBe(false);
    expect(
      await prisma.$transaction((tx) => sc5Infected(tx, { biz: f.biz, aid: f.attachmentId, tok: c!.scanLeaseToken, workerId: WORKER }))
    ).toBe(false);
    expect(
      await prisma.$transaction((tx) =>
        sc6Error(tx, { biz: f.biz, aid: f.attachmentId, tok: c!.scanLeaseToken, errorClass: "INTERNAL", workerId: WORKER })
      )
    ).toBe(false);
    const row = await attRow(f.attachmentId);
    expect(row?.scanStatus).toBe("SCANNING"); // inert residue per F-06
    expect(await auditCount(f.biz, "ATTACHMENT_SCAN_PASSED", f.attachmentId)).toBe(0);
  });
});

// ===========================================================================
// SC-T13/T14/T15 : audit atomicity, SC0 release, ordering invariant
// ===========================================================================

describe("audit atomicity, SC0, ordering (SC-T13..T15)", () => {
  it("SC-T13: claim+audit are atomic — a tx rollback persists neither", async () => {
    const f = await mkScanAttachment();
    await expect(
      prisma.$transaction(async (tx) => {
        const c = await sc1Claim(tx, { biz: f.biz, aid: f.attachmentId, workerId: WORKER });
        expect(c).not.toBeNull();
        throw new Error("forced rollback after claim+audit");
      }, txOpts)
    ).rejects.toThrow("forced rollback");
    const row = await attRow(f.attachmentId);
    expect(row?.scanStatus).toBe("PENDING");
    expect(row?.scanAttempts).toBe(0);
    expect(await auditCount(f.biz, "ATTACHMENT_SCAN_STARTED", f.attachmentId)).toBe(0);
  });

  it("SC-T14: SC0 restores exact pre-claim state and refunds the attempt", async () => {
    // PENDING claim → release → PENDING, attempts 0, tokens NULL.
    const f = await mkScanAttachment();
    const c = await claim(f.biz, f.attachmentId);
    expect(
      await prisma.$transaction((tx) => sc0Release(tx, { aid: f.attachmentId, tok: c!.scanLeaseToken }))
    ).toBe(true);
    let row = await attRow(f.attachmentId);
    expect(row?.scanStatus).toBe("PENDING");
    expect(row?.scanAttempts).toBe(0);
    expect(row?.scanLeaseToken).toBeNull();
    // Second SC0 and stale-token SC0 both rc=0.
    expect(await prisma.$transaction((tx) => sc0Release(tx, { aid: f.attachmentId, tok: c!.scanLeaseToken }))).toBe(false);
    expect(await prisma.$transaction((tx) => sc0Release(tx, { aid: f.attachmentId, tok: "scn_bogus" }))).toBe(false);

    // ERROR claim → release → ERROR with class/lastScannedAt preserved.
    const g = await mkScanAttachment();
    await exec(
      prisma,
      Prisma.sql`UPDATE "Attachment" SET "scanStatus"='ERROR',"scanErrorClass"='PROTOCOL_ERROR',"scanAttempts"=1,"lastScannedAt"=now()-interval '1 hour' WHERE "id"=${g.attachmentId}`
    );
    const gc = await claim(g.biz, g.attachmentId);
    expect(gc).not.toBeNull();
    expect((await attRow(g.attachmentId))?.scanAttempts).toBe(2);
    expect(
      await prisma.$transaction((tx) => sc0Release(tx, { aid: g.attachmentId, tok: gc!.scanLeaseToken }))
    ).toBe(true);
    row = await attRow(g.attachmentId);
    expect(row?.scanStatus).toBe("ERROR");
    expect(row?.scanErrorClass).toBe("PROTOCOL_ERROR");
    expect(row?.scanAttempts).toBe(1); // refunded
    expect(row?.lastScannedAt).not.toBeNull(); // preserved
    expect(row?.scanLeaseToken).toBeNull();
  });

  it("SC-T15: candidate scans never mutate state — scanAttempts unchanged without SC1", async () => {
    const f = await mkScanAttachment();
    await sc1Candidates(50);
    await sc7Candidates(50);
    const row = await attRow(f.attachmentId);
    expect(row?.scanAttempts).toBe(0);
    expect(row?.scanStatus).toBe("PENDING");
    expect(row?.scanLeaseToken).toBeNull();
  });
});

// ===========================================================================
// S8/S9R production ports (§8.1/§8.2) — claim/renew/complete/fail/reconcile
// ===========================================================================

async function mkCleanupRecord(opts?: {
  biz?: string;
  bytes?: number;
  chargedToUsage?: boolean;
  status?: "PENDING" | "RETRYING" | "COMPLETED" | "FAILED";
  lastError?: string;
}) {
  const biz = opts?.biz ?? (await mkBusiness()).id;
  const f = await mkScanAttachment({ biz });
  const bytes = opts?.bytes ?? 500;
  // Ensure a usage row with sufficient usedBytes for charged records.
  await exec(
    prisma,
    Prisma.sql`INSERT INTO "BusinessAttachmentUsage" ("businessId","usedBytes","reservedBytes","updatedAt")
      VALUES (${biz},${BigInt(bytes) * 4n},0,now()) ON CONFLICT ("businessId") DO UPDATE SET "usedBytes"=GREATEST("BusinessAttachmentUsage"."usedBytes",${BigInt(bytes) * 4n})`
  );
  const cid = newCuid();
  await exec(
    prisma,
    Prisma.sql`INSERT INTO "AttachmentCleanupRecord"
      ("id","businessId","storageKey","attemptId","storageProvider","bytes","reason","status","attempts","chargedToUsage","chargedFromReservation","lastError","createdAt","updatedAt")
      VALUES (${cid},${biz},${f.storageKey},${f.attemptId},'local',${bytes},'STAFF_DELETED',${(opts?.status ?? "PENDING")}::"AttachmentCleanupStatus",0,${opts?.chargedToUsage ?? true},false,${opts?.lastError ?? null},now(),now())`
  );
  return { biz, cid, bytes, storageKey: f.storageKey, attemptId: f.attemptId };
}

const cleanupRow = (cid: string) =>
  one<{
    status: string; claimToken: string | null; leaseExpiresAt: Date | null;
    attempts: number; lastError: string | null; nextRetryAt: Date | null;
    chargedToUsage: boolean; completedAt: Date | null;
  }>(
    prisma,
    Prisma.sql`SELECT "status","claimToken","leaseExpiresAt","attempts","lastError","nextRetryAt","chargedToUsage","completedAt"
      FROM "AttachmentCleanupRecord" WHERE "id"=${cid}`
  );

describe("S8/S9R production protocols (§8.1/§8.2)", () => {
  it("s8Claim single-winner + renew + complete decrements usedBytes once (charged)", async () => {
    const r = await mkCleanupRecord({ chargedToUsage: true });
    const before = await one<{ usedBytes: bigint }>(
      prisma,
      Prisma.sql`SELECT "usedBytes" FROM "BusinessAttachmentUsage" WHERE "businessId"=${r.biz}`
    );

    const c1 = await s8Claim(r.cid, "w_clean");
    expect(c1).not.toBeNull();
    expect((await cleanupRow(r.cid))?.status).toBe("RETRYING");
    // Second claim while lease live → null.
    expect(await s8Claim(r.cid, "w_clean2")).toBeNull();
    // Renew with live token.
    expect(await prisma.$transaction((tx) => s8Renew(tx, { cid: r.cid, tok: c1!.claimToken }))).toBe(true);
    expect(await prisma.$transaction((tx) => s8Renew(tx, { cid: r.cid, tok: "clm_bogus" }))).toBe(false);

    const res = await prisma.$transaction((tx) =>
      s8Complete(tx, { biz: r.biz, cid: r.cid, tok: c1!.claimToken, bytes: r.bytes })
    );
    expect(res.decremented).toBe(true);
    const row = await cleanupRow(r.cid);
    expect(row?.status).toBe("COMPLETED");
    expect(row?.claimToken).toBeNull();
    const after = await one<{ usedBytes: bigint }>(
      prisma,
      Prisma.sql`SELECT "usedBytes" FROM "BusinessAttachmentUsage" WHERE "businessId"=${r.biz}`
    );
    expect(Number(before!.usedBytes) - Number(after!.usedBytes)).toBe(r.bytes);
  });

  it("s8Complete with chargedToUsage=false completes without decrement", async () => {
    const r = await mkCleanupRecord({ chargedToUsage: false });
    const c = await s8Claim(r.cid, "w_clean");
    const res = await prisma.$transaction((tx) =>
      s8Complete(tx, { biz: r.biz, cid: r.cid, tok: c!.claimToken, bytes: r.bytes })
    );
    expect(res.decremented).toBe(false);
    expect((await cleanupRow(r.cid))?.status).toBe("COMPLETED");
  });

  it("s8Complete underflow → ACCOUNTING_UNDERFLOW marker; s9r reconciles once", async () => {
    const r = await mkCleanupRecord({ chargedToUsage: true, bytes: 800 });
    // Drive usedBytes below the record bytes to force underflow.
    await exec(
      prisma,
      Prisma.sql`UPDATE "BusinessAttachmentUsage" SET "usedBytes"=100 WHERE "businessId"=${r.biz}`
    );
    const c = await s8Claim(r.cid, "w_clean");
    const res = await prisma.$transaction((tx) =>
      s8Complete(tx, { biz: r.biz, cid: r.cid, tok: c!.claimToken, bytes: r.bytes })
    );
    expect(res.decremented).toBe(false);
    expect((await cleanupRow(r.cid))?.lastError).toBe("ACCOUNTING_UNDERFLOW");
    expect((await cleanupRow(r.cid))?.status).toBe("COMPLETED");

    // S9R: restore sufficient bytes → reconciles; second s9r loses claim.
    await exec(
      prisma,
      Prisma.sql`UPDATE "BusinessAttachmentUsage" SET "usedBytes"=5000 WHERE "businessId"=${r.biz}`
    );
    const s9 = await prisma.$transaction((tx) => s9r(tx, { biz: r.biz, cid: r.cid, bytes: r.bytes }));
    expect(s9.kind).toBe("reconciled");
    expect((await cleanupRow(r.cid))?.lastError).toBeNull();
    await expect(
      prisma.$transaction((tx) => s9r(tx, { biz: r.biz, cid: r.cid, bytes: r.bytes }))
    ).rejects.toThrow("reconciliation claim failed");
  });

  it("s8Fail fences: attempts+1, backoff nextRetryAt, permanent ⇒ NULL/PERMANENT", async () => {
    const r = await mkCleanupRecord();
    const c = await s8Claim(r.cid, "w_clean");
    const rc = await prisma.$transaction((tx) =>
      s8Fail(tx, { cid: r.cid, tok: c!.claimToken, err: "boom", backoffSec: 45 })
    );
    expect(rc).toBe(1);
    const row = await cleanupRow(r.cid);
    expect(row?.status).toBe("FAILED");
    expect(row?.attempts).toBe(1);
    expect(row?.lastError).toBe("boom");
    expect(row?.nextRetryAt).not.toBeNull();
    expect(row?.claimToken).toBeNull();

    // Re-claim (FAILED due after backoff is in future → force due) then permanent fail.
    await exec(prisma, Prisma.sql`UPDATE "AttachmentCleanupRecord" SET "nextRetryAt"=now()-interval '1 second' WHERE "id"=${r.cid}`);
    const c2 = await s8Claim(r.cid, "w_clean");
    expect(c2).not.toBeNull();
    await prisma.$transaction((tx) => s8Fail(tx, { cid: r.cid, tok: c2!.claimToken, err: "fatal", permanent: true }));
    const row2 = await cleanupRow(r.cid);
    expect(row2?.nextRetryAt).toBeNull();
    expect(row2?.lastError).toBe("fatal");
    // Wrong token fail → rc=0.
    expect(await prisma.$transaction((tx) => s8Fail(tx, { cid: r.cid, tok: "clm_bogus", err: "x" }))).toBe(0);
  });
});
