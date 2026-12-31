/**
 * Stage 6D.5-D integration tests — dedicated scan worker lifecycle
 * (contract v0.2 §14.2/§15). Real Postgres + real LocalFsProvider storage;
 * scanner is a stub implementing AttachmentScanner (no real clamd — C-T27
 * remains an owner-gated evidence item, unchanged by Stage D).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { mkdtemp, rm, mkdir, writeFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prisma } from "../../src/lib/prisma";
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
import {
  ScannerConnectError,
  type AttachmentScanner,
  type AttachmentScannerSession,
  type ScanInput,
  type ScanOutcome,
  type ScannerHealth,
} from "../../src/integrations/scanner/types";
import { ScanWorkerRuntime, SCAN_WORKER_LOCK_KEY, type WorkerConfig } from "../../src/workers/scan-runtime";
import type { AnomalyLogger } from "../../src/workers/scan-runtime";

const suffix = () => Math.random().toString(36).slice(2, 10);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const HEALTHY: ScannerHealth = {
  healthy: true,
  checkedAt: new Date(),
  healthTimestamp: new Date(),
  scannerIdentity: "clamav-test",
  signatureVersion: "v1",
  signatureUpdatedAt: new Date(),
};

const UNHEALTHY: ScannerHealth = {
  healthy: false,
  checkedAt: new Date(),
  failureReason: "HEALTH_ENDPOINT_UNAVAILABLE",
};

// ---------------------------------------------------------------------------
// Stub scanner — records sessions/scans; outcome and connect behavior mutable
// ---------------------------------------------------------------------------

class StubSession implements AttachmentScannerSession {
  closed = false;
  scanCalls = 0;
  constructor(
    private readonly impl: (input: ScanInput, session: StubSession) => Promise<ScanOutcome>
  ) {}
  async scan(input: ScanInput): Promise<ScanOutcome> {
    this.scanCalls += 1;
    return this.impl(input, this);
  }
  async close(): Promise<void> {
    this.closed = true;
  }
}

type TrackedSession = AttachmentScannerSession & { closed: boolean; scanCalls: number };

class StubScanner implements AttachmentScanner {
  healthResult: ScannerHealth = HEALTHY;
  connectError: Error | null = null;
  sessions: TrackedSession[] = [];
  outcome: ScanOutcome = { kind: "clean" };
  onScan?: (input: ScanInput, session: StubSession) => Promise<void> | void;

  async health(): Promise<ScannerHealth> {
    return this.healthResult;
  }
  async openSession(): Promise<AttachmentScannerSession> {
    if (this.connectError) throw this.connectError;
    const s = new StubSession(async (input) => {
      await this.onScan?.(input, s);
      return this.outcome;
    });
    this.sessions.push(s);
    return s;
  }
  async scan(input: ScanInput): Promise<ScanOutcome> {
    const s = await this.openSession();
    const o = await s.scan(input);
    await s.close();
    return o;
  }
  async close(): Promise<void> {}
}

// ---------------------------------------------------------------------------
// Fixtures (same chain shape as attachment-cleanup-driver.test.ts)
// ---------------------------------------------------------------------------

let storageRoot: string;
let storageService: StorageService;

beforeAll(async () => {
  storageRoot = await mkdtemp(join(tmpdir(), "resolvex-6d5d-"));
  const provider = await LocalFsProvider.create(storageRoot, { opObservationIntervalMs: 1_000 });
  storageService = new StorageService(provider, new PrismaAuthorityResolver());
}, 30_000);

afterEach(async () => {
  await cleanupTrackedRecords();
});

afterAll(async () => {
  await rm(storageRoot, { recursive: true, force: true }).catch(() => undefined);
  await disconnectPrisma();
});

async function mkBusiness() {
  const b = await prisma.business.create({ data: { name: `Biz ${suffix()}`, slug: `biz-${suffix()}` } });
  trackCreatedBusiness(b.id);
  return b;
}
async function mkUser() {
  const u = await prisma.user.create({
    data: { email: `u-${suffix()}@resolvex.test`, name: "T", passwordHash: "x" },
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
    data: { businessId, customerId, reference: `T-${s.toUpperCase()}`, subject: "s", description: "d" },
  });
}
async function mkMessage(ticketId: string, userId: string) {
  return prisma.message.create({ data: { ticketId, senderType: "STAFF", userId, body: "hi" } });
}

interface AttFixture {
  biz: string;
  attachmentId: string;
  storageKey: string;
  sizeBytes: number;
}

async function mkAttachment(opts?: {
  biz?: string;
  sizeBytes?: number;
}): Promise<AttFixture> {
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
      status: "PROCESSING",
      requestHash: `rh_${suffix()}`,
    },
  });
  await prisma.$executeRaw`UPDATE "AttachmentUploadAttempt"
    SET "leaseToken"=${`tok_${suffix()}`},"leaseExpiresAt"=now()+interval '10 minutes'
    WHERE "id"=${attempt.id}`;
  const key = generateStorageKey();
  await prisma.storageObjectKey.create({ data: { key, businessId: bizId, attemptId: attempt.id } });
  const sizeBytes = opts?.sizeBytes ?? 100;
  const att = await prisma.attachment.create({
    data: {
      businessId: bizId,
      ticketId: ticket.id,
      messageId: message.id,
      filename: "f.bin",
      mimeType: "application/octet-stream",
      sizeBytes,
      storageKey: key,
      storageProvider: "local",
      scanStatus: "PENDING",
      storageStatus: "QUARANTINED",
      uploadAttemptId: attempt.id,
      uploadedByUserId: user.id,
    },
  });
  return { biz: bizId, attachmentId: att.id, storageKey: key, sizeBytes };
}

// -- physical file helpers ---------------------------------------------------

async function writePayload(relPath: string, content: string | Buffer): Promise<void> {
  const abs = join(storageRoot, ...relPath.split("/"));
  await mkdir(join(abs, ".."), { recursive: true });
  await writeFile(abs, typeof content === "string" ? Buffer.from(content) : content);
}
const fileExists = async (relPath: string) =>
  stat(join(storageRoot, ...relPath.split("/"))).then(() => true).catch(() => false);

// -- runtime helpers ----------------------------------------------------------

function makeConfig(overrides?: Partial<WorkerConfig>): WorkerConfig {
  return {
    pollIntervalMs: 60_000, // timers unused — tests drive pollCycle directly
    claimBatch: 5,
    maxConcurrent: 2,
    scanHeartbeatMs: 60_000,
    workerHeartbeatMs: 15_000,
    workerStaleMs: 60_000,
    drainTimeoutMs: 130_000,
    workerId: `test-${suffix()}`,
    ...overrides,
  };
}

function makeRuntime(opts?: {
  scanner?: StubScanner;
  config?: Partial<WorkerConfig>;
  anomalies?: string[];
}) {
  const scanner = opts?.scanner ?? new StubScanner();
  const anomalies = opts?.anomalies ?? [];
  const anomaly: AnomalyLogger = (event) => anomalies.push(event);
  return ScanWorkerRuntime.create({
    config: makeConfig(opts?.config),
    scanner,
    getStorage: async () => storageService,
    anomaly,
  });
}

async function settle(runtime: ScanWorkerRuntime, timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (runtime.claimLoop.inFlightCount === 0) return;
    await sleep(20);
  }
  throw new Error(`settle timeout: ${runtime.claimLoop.inFlightCount} ops still in flight`);
}

const attRow = (id: string) =>
  prisma.attachment.findUnique({
    where: { id },
    select: {
      scanStatus: true,
      storageStatus: true,
      scanAttempts: true,
      scanErrorClass: true,
      scanLeaseToken: true,
      scanLeaseExpiresAt: true,
    },
  });

const auditCount = (action: string, attachmentId: string) =>
  prisma.auditLog.count({ where: { action, targetId: attachmentId } });

// ---------------------------------------------------------------------------
// SC1 scan lifecycle (§7, §15.1–16)
// ---------------------------------------------------------------------------

describe("scan worker — SC1 claim lifecycle", () => {
  it("CLEAN: openSession → SC1 → stream → scan → Phase A → promote → Phase C", async () => {
    const f = await mkAttachment({ sizeBytes: 11 });
    await writePayload(quarantinePath(f.biz, f.storageKey), "hello world");
    const scanner = new StubScanner();
    const rt = await makeRuntime({ scanner });

    await rt.claimLoop.pollCycle();
    await settle(rt);

    const row = await attRow(f.attachmentId);
    expect(row?.scanStatus).toBe("CLEAN");
    expect(row?.storageStatus).toBe("CLEAN");
    expect(row?.scanLeaseToken).toBeNull();
    expect(scanner.sessions).toHaveLength(1);
    expect(scanner.sessions[0].scanCalls).toBe(1);
    expect(scanner.sessions[0].closed).toBe(true);
    // promote() hard-links quarantine→clean; the quarantine source remains
    // for the cleanup driver — it is NOT removed by the scan worker.
    expect(await fileExists(cleanPath(f.biz, f.storageKey))).toBe(true);
    expect(await auditCount("ATTACHMENT_SCAN_STARTED", f.attachmentId)).toBe(1);
    expect(await auditCount("ATTACHMENT_SCAN_PASSED", f.attachmentId)).toBe(1);
  });

  it("INFECTED: SC5 terminal verdict, quarantine retained", async () => {
    const f = await mkAttachment();
    await writePayload(quarantinePath(f.biz, f.storageKey), "bad");
    const scanner = new StubScanner();
    scanner.outcome = { kind: "infected" };
    const rt = await makeRuntime({ scanner });

    await rt.claimLoop.pollCycle();
    await settle(rt);

    const row = await attRow(f.attachmentId);
    expect(row?.scanStatus).toBe("INFECTED");
    expect(row?.storageStatus).toBe("QUARANTINED");
    expect(await fileExists(quarantinePath(f.biz, f.storageKey))).toBe(true);
    expect(await auditCount("ATTACHMENT_SCAN_INFECTED", f.attachmentId)).toBe(1);
  });

  it("post-F1 error (consumesAttempt=true) → SC6 ERROR + class", async () => {
    const f = await mkAttachment();
    await writePayload(quarantinePath(f.biz, f.storageKey), "x");
    const scanner = new StubScanner();
    scanner.outcome = { kind: "error", errorClass: "SCAN_TIMEOUT", consumesAttempt: true };
    const rt = await makeRuntime({ scanner });

    await rt.claimLoop.pollCycle();
    await settle(rt);

    const row = await attRow(f.attachmentId);
    expect(row?.scanStatus).toBe("ERROR");
    expect(row?.scanErrorClass).toBe("SCAN_TIMEOUT");
    expect(row?.scanAttempts).toBe(1);
    expect(await auditCount("ATTACHMENT_SCAN_FAILED", f.attachmentId)).toBe(1);
  });

  it("pre-F1 error (consumesAttempt=false) → SC0 refund, back to PENDING", async () => {
    const f = await mkAttachment();
    await writePayload(quarantinePath(f.biz, f.storageKey), "x");
    const scanner = new StubScanner();
    scanner.outcome = { kind: "error", errorClass: "INTERNAL", consumesAttempt: false };
    const rt = await makeRuntime({ scanner });

    await rt.claimLoop.pollCycle();
    await settle(rt);

    const row = await attRow(f.attachmentId);
    expect(row?.scanStatus).toBe("PENDING");
    expect(row?.scanAttempts).toBe(0);
    expect(row?.scanLeaseToken).toBeNull();
    expect(await auditCount("ATTACHMENT_SCAN_STARTED", f.attachmentId)).toBe(1); // claim happened
    expect(await auditCount("ATTACHMENT_SCAN_FAILED", f.attachmentId)).toBe(0); // but no SC6
  });

  it("missing quarantine object → read-stream failure → SC0 (attempt refunded)", async () => {
    const f = await mkAttachment(); // no file written
    const scanner = new StubScanner();
    const rt = await makeRuntime({ scanner });

    await rt.claimLoop.pollCycle();
    await settle(rt);

    const row = await attRow(f.attachmentId);
    expect(row?.scanStatus).toBe("PENDING");
    expect(row?.scanAttempts).toBe(0);
    expect(scanner.sessions[0]?.scanCalls ?? 0).toBe(0); // scan never ran
    expect(scanner.sessions[0]?.closed).toBe(true);
  });

  it("connect failure: no SC1 claim, counter increments toward DEGRADED", async () => {
    const f = await mkAttachment();
    const scanner = new StubScanner();
    scanner.connectError = new ScannerConnectError("refused");
    const rt = await makeRuntime({ scanner });

    await rt.claimLoop.pollCycle();
    await settle(rt);

    const row = await attRow(f.attachmentId);
    expect(row?.scanStatus).toBe("PENDING"); // never claimed
    expect(await auditCount("ATTACHMENT_SCAN_STARTED", f.attachmentId)).toBe(0);
    expect(scanner.sessions).toHaveLength(0);
    expect(rt.monitor.isDegraded()).toBe(false); // 1 failure < threshold 3
  });
});

// ---------------------------------------------------------------------------
// Multi-instance safety (§11, §15.4)
// ---------------------------------------------------------------------------

describe("scan worker — multi-instance fencing", () => {
  it("two workers racing one candidate: exactly one SC1 claim + one scan", async () => {
    const f = await mkAttachment();
    await writePayload(quarantinePath(f.biz, f.storageKey), "data");
    const scannerA = new StubScanner();
    const scannerB = new StubScanner();
    const rtA = await makeRuntime({ scanner: scannerA });
    const rtB = await makeRuntime({ scanner: scannerB });

    // Sequential-ish race: A selects+dispatches (fire-and-forget), B selects
    // before A's SC1 commits → both may openSession; SC1 fencing picks one.
    await rtA.claimLoop.pollCycle();
    await rtB.claimLoop.pollCycle();
    await settle(rtA);
    await settle(rtB);

    const totalScanCalls = [...scannerA.sessions, ...scannerB.sessions].reduce(
      (n, s) => n + s.scanCalls,
      0
    );
    expect(totalScanCalls).toBe(1); // loser closed session before scan()
    expect(await auditCount("ATTACHMENT_SCAN_STARTED", f.attachmentId)).toBe(1);
    expect(await auditCount("ATTACHMENT_SCAN_PASSED", f.attachmentId)).toBe(1);
    const row = await attRow(f.attachmentId);
    expect(row?.scanStatus).toBe("CLEAN");
    expect(row?.storageStatus).toBe("CLEAN");
  });

  it("advisory lock is released after selection — a second lock acquisition succeeds", async () => {
    const f = await mkAttachment();
    await writePayload(quarantinePath(f.biz, f.storageKey), "x");
    const rt = await makeRuntime();
    await rt.claimLoop.pollCycle();
    await settle(rt);

    // If the worker leaked the xact lock, this manual try-lock would fail.
    const got = await prisma.$transaction(async (tx) => {
      const r = await tx.$queryRaw<[{ pg_try_advisory_xact_lock: boolean }]>`
        SELECT pg_try_advisory_xact_lock(${SCAN_WORKER_LOCK_KEY}) AS "pg_try_advisory_xact_lock"`;
      return r[0]?.pg_try_advisory_xact_lock === true;
    });
    expect(got).toBe(true);
  });

  it("selection returns null while another transaction holds the lock", async () => {
    const f = await mkAttachment();
    await writePayload(quarantinePath(f.biz, f.storageKey), "x");
    const rt = await makeRuntime();

    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const holder = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SCAN_WORKER_LOCK_KEY})`;
      await gate;
    });
    await sleep(50); // let the holder acquire

    await rt.claimLoop.pollCycle(); // try_lock fails → null → no dispatch
    await settle(rt);
    expect(rt.claimLoop.inFlightCount).toBe(0);
    const row = await attRow(f.attachmentId);
    expect(row?.scanStatus).toBe("PENDING");

    release();
    await holder;
    await rt.claimLoop.pollCycle();
    await settle(rt);
    expect((await attRow(f.attachmentId))?.scanStatus).toBe("CLEAN");
  });
});

// ---------------------------------------------------------------------------
// SC7 recovery (§6.8, §15.6)
// ---------------------------------------------------------------------------

/** Drive a fixture to CLEAN+PROMOTION_PENDING with an expired lease (SC7-eligible). */
async function mkSc7Residue(opts?: { biz?: string; sizeBytes?: number }) {
  const f = await mkAttachment({ biz: opts?.biz, sizeBytes: opts?.sizeBytes ?? 100 });
  await prisma.$executeRaw`UPDATE "Attachment"
    SET "scanStatus"='CLEAN',"storageStatus"='PROMOTION_PENDING',
        "scanLeaseToken"='scn_stale',"scanLeaseExpiresAt"=now()-interval '1 minute',
        "lastScannedAt"=now(),"updatedAt"=now()-interval '2 minutes'
    WHERE "id"=${f.attachmentId}`;
  return f;
}

describe("scan worker — SC7 promotion recovery", () => {
  it("quarantine payload present → promote → Phase C → CLEAN", async () => {
    const f = await mkSc7Residue();
    await writePayload(quarantinePath(f.biz, f.storageKey), "recovered-bytes");
    const scanner = new StubScanner();
    const anomalies: string[] = [];
    const rt = await makeRuntime({ scanner, anomalies });

    await rt.claimLoop.pollCycle();
    await settle(rt);

    const row = await attRow(f.attachmentId);
    expect(row?.scanStatus).toBe("CLEAN");
    expect(row?.storageStatus).toBe("CLEAN");
    expect(row?.scanLeaseToken).toBeNull();
    expect(scanner.sessions).toHaveLength(0); // SC7 needs NO scanner session
    expect(anomalies).toContain("sc7_claimed");
    expect(await fileExists(cleanPath(f.biz, f.storageKey))).toBe(true);
  });

  it("quarantine absent + clean payload with matching size → Phase C", async () => {
    const f = await mkSc7Residue({ sizeBytes: 64 });
    // No quarantine file; clean object already holds exactly sizeBytes.
    await writePayload(cleanPath(f.biz, f.storageKey), Buffer.alloc(64, 0x61));
    const rt = await makeRuntime();

    await rt.claimLoop.pollCycle();
    await settle(rt);

    const row = await attRow(f.attachmentId);
    expect(row?.storageStatus).toBe("CLEAN");
    expect(row?.scanStatus).toBe("CLEAN");
  });

  it("quarantine absent + clean size mismatch → RECONCILIATION_REQUIRED", async () => {
    const f = await mkSc7Residue({ sizeBytes: 64 });
    await writePayload(cleanPath(f.biz, f.storageKey), Buffer.alloc(10, 0x61)); // wrong size
    const rt = await makeRuntime();

    await rt.claimLoop.pollCycle();
    await settle(rt);

    const row = await attRow(f.attachmentId);
    expect(row?.storageStatus).toBe("RECONCILIATION_REQUIRED");
    expect(row?.scanStatus).toBe("CLEAN"); // verdict stands
  });

  it("quarantine absent + clean absent → RECONCILIATION_REQUIRED", async () => {
    const f = await mkSc7Residue(); // neither object exists
    const rt = await makeRuntime();

    await rt.claimLoop.pollCycle();
    await settle(rt);

    const row = await attRow(f.attachmentId);
    expect(row?.storageStatus).toBe("RECONCILIATION_REQUIRED");
  });

  it("SC7 consumes a concurrency slot and dispatches before SC1", async () => {
    const f7 = await mkSc7Residue();
    await writePayload(quarantinePath(f7.biz, f7.storageKey), "r");
    const f1 = await mkAttachment({ biz: f7.biz });
    await writePayload(quarantinePath(f1.biz, f1.storageKey), "s");
    const scanner = new StubScanner();
    const rt = await makeRuntime({ scanner, config: { maxConcurrent: 1 } });

    // maxConcurrent=1, cycle 0 → SC7 priority.
    await rt.claimLoop.pollCycle();
    await settle(rt);
    expect((await attRow(f7.attachmentId))?.storageStatus).toBe("CLEAN");
    // SC1 candidate untouched this cycle (single slot went to SC7).
    expect((await attRow(f1.attachmentId))?.scanStatus).toBe("PENDING");
    expect(scanner.sessions).toHaveLength(0);

    await rt.claimLoop.pollCycle();
    await settle(rt);
    expect((await attRow(f1.attachmentId))?.scanStatus).toBe("CLEAN");
    expect(scanner.sessions).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// DEGRADED gating + recovery probe (§8, §15.7–10)
// ---------------------------------------------------------------------------

describe("scan worker — DEGRADED and recovery", () => {
  it("invalid health ⇒ DEGRADED ⇒ no claims dispatched; heartbeats unaffected", async () => {
    const f = await mkAttachment();
    await writePayload(quarantinePath(f.biz, f.storageKey), "x");
    const scanner = new StubScanner();
    scanner.healthResult = UNHEALTHY;
    const rt = await makeRuntime({ scanner });

    await rt.monitor.tick();
    expect(rt.monitor.isDegraded()).toBe(true);

    await rt.claimLoop.pollCycle();
    await settle(rt);
    expect(scanner.sessions).toHaveLength(0);
    expect((await attRow(f.attachmentId))?.scanStatus).toBe("PENDING");
  });

  it("three consecutive connect failures ⇒ DEGRADED ⇒ dispatch stops", async () => {
    const biz = (await mkBusiness()).id;
    const fixtures = await Promise.all([mkAttachment({ biz }), mkAttachment({ biz }), mkAttachment({ biz })]);
    for (const f of fixtures) await writePayload(quarantinePath(f.biz, f.storageKey), "x");
    const scanner = new StubScanner();
    scanner.connectError = new ScannerConnectError("refused");
    const rt = await makeRuntime({ scanner, config: { maxConcurrent: 3, scanHeartbeatMs: 60_000 } });

    await rt.claimLoop.pollCycle(); // dispatches up to 3 → all connect-fail
    await settle(rt);
    expect(rt.monitor.isDegraded()).toBe(true);

    const f4 = await mkAttachment({ biz });
    await writePayload(quarantinePath(f4.biz, f4.storageKey), "x");
    await rt.claimLoop.pollCycle(); // DEGRADED → no new claims
    await settle(rt);
    expect((await attRow(f4.attachmentId))?.scanStatus).toBe("PENDING");
    expect(scanner.sessions).toHaveLength(0);
  });

  it("recovery probe restores eligibility without claiming or scanning", async () => {
    const f = await mkAttachment();
    await writePayload(quarantinePath(f.biz, f.storageKey), "x");
    const scanner = new StubScanner();
    scanner.connectError = new ScannerConnectError("refused");
    const rt = await makeRuntime({ scanner });

    // Drive to DEGRADED via 3 connect failures.
    for (let i = 0; i < 3; i++) rt.monitor.reportConnectFailure();
    expect(rt.monitor.isDegraded()).toBe(true);

    // Heal: probe succeeds on next health cycle.
    scanner.connectError = null;
    const sessionsBefore = scanner.sessions.length;
    await rt.monitor.tick();
    expect(rt.monitor.isDegraded()).toBe(false);
    // Probe opened+closed a session but never scanned or claimed.
    expect(scanner.sessions.length).toBe(sessionsBefore + 1);
    const probeSession = scanner.sessions[scanner.sessions.length - 1];
    expect(probeSession.scanCalls).toBe(0);
    expect(probeSession.closed).toBe(true);
    expect((await attRow(f.attachmentId))?.scanStatus).toBe("PENDING"); // untouched

    // Now dispatch works again.
    await rt.claimLoop.pollCycle();
    await settle(rt);
    expect((await attRow(f.attachmentId))?.scanStatus).toBe("CLEAN");
  });

  it("probe does not recover while health remains invalid", async () => {
    const scanner = new StubScanner();
    scanner.healthResult = UNHEALTHY;
    const rt = await makeRuntime({ scanner });
    for (let i = 0; i < 3; i++) rt.monitor.reportConnectFailure();
    await rt.monitor.tick(); // health invalid → no probe, stays DEGRADED
    expect(rt.monitor.isDegraded()).toBe(true);
    expect(scanner.sessions).toHaveLength(0); // no probe session opened
  });
});

// ---------------------------------------------------------------------------
// Lease renewal, fencing, shutdown (§7.3, §10, §15.13–15)
// ---------------------------------------------------------------------------

describe("scan worker — lease renewal and fencing", () => {
  it("lease renewal loss mid-scan ⇒ session closed, outcome discarded", async () => {
    const f = await mkAttachment();
    await writePayload(quarantinePath(f.biz, f.storageKey), "x");
    const scanner = new StubScanner();
    scanner.onScan = async () => {
      // Rotate the fencing token mid-scan → next SC2 renewal returns rc=0.
      await sleep(120);
      await prisma.$executeRaw`UPDATE "Attachment"
        SET "scanLeaseToken"='scn_rotated' WHERE "id"=${f.attachmentId}`;
      await sleep(200); // allow ≥1 renewal tick (50 ms cadence) to observe loss
    };
    scanner.outcome = { kind: "clean" };
    const rt = await makeRuntime({ scanner, config: { scanHeartbeatMs: 50 } });

    await rt.claimLoop.pollCycle();
    await settle(rt);

    const session = scanner.sessions[0];
    expect(session.closed).toBe(true); // aborted on lease loss
    const row = await attRow(f.attachmentId);
    expect(row?.scanStatus).toBe("SCANNING"); // verdict discarded — no mutation
    expect(row?.scanLeaseToken).toBe("scn_rotated");
    expect(row?.storageStatus).toBe("QUARANTINED");
    expect(await auditCount("ATTACHMENT_SCAN_PASSED", f.attachmentId)).toBe(0);
    expect(await auditCount("ATTACHMENT_SCAN_FAILED", f.attachmentId)).toBe(0);
  });

  it("graceful shutdown: drain deadline discards post-deadline outcomes", async () => {
    const scanner = new StubScanner();
    // Session whose scan() only resolves after close() — simulates a stuck scan.
    let releaseScan!: () => void;
    const scanGate = new Promise<void>((r) => (releaseScan = r));
    const stuckSession: TrackedSession = {
      closed: false,
      scanCalls: 0,
      async scan() {
        this.scanCalls += 1;
        await scanGate;
        return { kind: "error", errorClass: "INTERNAL", consumesAttempt: true } as ScanOutcome;
      },
      async close() {
        this.closed = true;
        releaseScan(); // socket death unblocks scan()
      },
    };
    scanner.openSession = async () => {
      scanner.sessions.push(stuckSession);
      return stuckSession;
    };
    const rt = await makeRuntime({
      scanner,
      config: { drainTimeoutMs: 80, scanHeartbeatMs: 60_000 },
    });
    await rt.start(); // heartbeat ALIVE + timers (poll interval huge → manual cycle)
    await sleep(150); // let the startup auto-poll finish with zero candidates

    const f = await mkAttachment();
    await writePayload(quarantinePath(f.biz, f.storageKey), "x");
    await rt.claimLoop.pollCycle();
    await sleep(30); // op is in-flight inside session.scan()
    expect(rt.claimLoop.inFlightCount).toBe(1);

    await rt.shutdown(); // 80 ms drain deadline → force-close → discard → STOPPED

    const row = await attRow(f.attachmentId);
    // Post-deadline outcome discarded — NO SC6 ERROR verdict committed.
    expect(row?.scanStatus).not.toBe("ERROR");
    expect(await auditCount("ATTACHMENT_SCAN_FAILED", f.attachmentId)).toBe(0);

    // STOPPED heartbeat written (best effort) — ALIVE/STOPPED only, never STALE.
    const hb = await prisma.workerHeartbeat.findUnique({ where: { workerId: rt.workerId } });
    expect(hb?.status).toBe("STOPPED");
    expect(hb?.status).not.toBe("STALE");
  });
});
