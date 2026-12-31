/**
 * Stage 6D.5-E integration tests — GET /api/v1/health/scanner
 * (contract v0.2 §4, §9.2). Real Postgres WorkerHeartbeat rows through the
 * real Express route; liveness endpoint independence verified.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import request from "supertest";
import type { Express } from "express";
import { prisma } from "../../src/lib/prisma";
import { Prisma } from "@prisma/client";
import { createTestApp } from "../helpers/app";
import { disconnectPrisma } from "../helpers/db";

const suffix = () => Math.random().toString(36).slice(2, 10);
const uid = (p: string) => `${p}_${suffix()}`;

let app: Express;

beforeAll(() => {
  app = createTestApp();
});

// The shared test DB may contain heartbeat rows left by other suites
// (e.g. real scan workers). Purge every row the endpoint could identify as
// a scan worker — workerId prefix OR metadata.role — before each test so
// aggregation assertions are deterministic.
beforeEach(async () => {
  await prisma.workerHeartbeat.deleteMany({
    where: {
      OR: [
        { workerId: { startsWith: "scan-" } },
        { metadata: { path: ["role"], equals: "scan-worker" } },
      ],
    },
  });
});

afterAll(async () => {
  await disconnectPrisma();
});

async function seedHeartbeat(opts: {
  status: "ALIVE" | "STOPPED" | "STALE";
  ageMs?: number;
  metadata?: Record<string, unknown> | null;
  workerId?: string;
}): Promise<string> {
  const workerId = opts.workerId ?? `scan-test-${suffix()}`;
  const lastBeatAt = new Date(Date.now() - (opts.ageMs ?? 0));
  const metadata = (opts.metadata ?? {
    hostname: "test-host",
    pid: 1234,
    role: "scan-worker",
    scannerStatus: "HEALTHY",
    degradedReason: null,
  }) as Prisma.InputJsonValue;
  await prisma.workerHeartbeat.upsert({
    where: { workerId },
    create: {
      workerId,
      businessId: null,
      lastBeatAt,
      status: opts.status,
      metadata,
    },
    update: { lastBeatAt, status: opts.status, metadata },
  });
  return workerId;
}

const HEALTHY_META = {
  hostname: "h",
  pid: 1,
  role: "scan-worker",
  scannerStatus: "HEALTHY",
  degradedReason: null,
};
const DEGRADED_META = {
  hostname: "h",
  pid: 2,
  role: "scan-worker",
  scannerStatus: "DEGRADED",
  degradedReason: "CONNECT_FAILURES",
};

describe("GET /api/v1/health (liveness — unchanged)", () => {
  it("remains lightweight and independent of scanner state", async () => {
    const res = await request(app).get("/api/v1/health");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
    expect(res.body.service).toBe("resolvex-server");
    // No scanner fields leak into liveness.
    expect(res.body.scannerStatus).toBeUndefined();
  });
});

describe("GET /api/v1/health/scanner", () => {
  it("zero workers ⇒ DEGRADED (never silently healthy)", async () => {
    // Ensure no scan-worker rows exist for this assertion window.

    const res = await request(app).get("/api/v1/health/scanner");
    expect(res.status).toBe(200);
    expect(res.body.scannerStatus).toBe("DEGRADED");
    expect(res.body.workerLiveness).toBe("NONE");
    expect(res.body.workers).toEqual({ active: 0, stale: 0, stopped: 0 });
  });

  it("fresh ALIVE + HEALTHY metadata ⇒ HEALTHY aggregate", async () => {
    await seedHeartbeat({ status: "ALIVE", metadata: HEALTHY_META });
    const res = await request(app).get("/api/v1/health/scanner");
    expect(res.body.scannerStatus).toBe("HEALTHY");
    expect(res.body.workerLiveness).toBe("ALIVE");
    expect(res.body.workers.active).toBeGreaterThanOrEqual(1);
  });

  it("fresh DEGRADED worker ⇒ aggregate DEGRADED with bounded reason", async () => {
    await seedHeartbeat({ status: "ALIVE", metadata: DEGRADED_META });
    const res = await request(app).get("/api/v1/health/scanner");
    expect(res.body.scannerStatus).toBe("DEGRADED");
    expect(res.body.degradedReasons).toContain("CONNECT_FAILURES");
  });

  it("stale ALIVE (age > WORKER_STALE_MS) is informational only", async () => {
    // Only a stale worker exists → no fresh health evidence ⇒ DEGRADED.

    await seedHeartbeat({ status: "ALIVE", ageMs: 120_000, metadata: HEALTHY_META });
    const res = await request(app).get("/api/v1/health/scanner");
    expect(res.body.scannerStatus).toBe("DEGRADED");
    expect(res.body.workers.stale).toBe(1);
    expect(res.body.workers.active).toBe(0);
    expect(res.body.workerLiveness).toBe("STALE");
  });

  it("STOPPED worker never counts as health-bearing", async () => {

    await seedHeartbeat({ status: "STOPPED", metadata: HEALTHY_META });
    const res = await request(app).get("/api/v1/health/scanner");
    expect(res.body.scannerStatus).toBe("DEGRADED");
    expect(res.body.workers.stopped).toBe(1);
    expect(res.body.workerLiveness).toBe("STOPPED");
  });

  it("fresh healthy + stale orphan ⇒ HEALTHY (no orphan poisoning)", async () => {

    await seedHeartbeat({ status: "ALIVE", metadata: HEALTHY_META });
    await seedHeartbeat({
      status: "ALIVE",
      ageMs: 300_000,
      metadata: { ...DEGRADED_META, degradedReason: "OLD_REASON" },
    });
    const res = await request(app).get("/api/v1/health/scanner");
    expect(res.body.scannerStatus).toBe("HEALTHY");
    expect(res.body.workers.active).toBe(1);
    expect(res.body.workers.stale).toBe(1);
    expect(res.body.degradedReasons ?? []).not.toContain("OLD_REASON");
  });

  it("fresh healthy + fresh DEGRADED ⇒ DEGRADED", async () => {

    await seedHeartbeat({ status: "ALIVE", metadata: HEALTHY_META });
    await seedHeartbeat({ status: "ALIVE", metadata: DEGRADED_META });
    const res = await request(app).get("/api/v1/health/scanner");
    expect(res.body.scannerStatus).toBe("DEGRADED");
  });

  it("malformed metadata on fresh worker ⇒ DEGRADED", async () => {

    await seedHeartbeat({
      status: "ALIVE",
      metadata: { role: "scan-worker", scannerStatus: "HEALTHY", degradedReason: "SHOULD_BE_NULL" },
    });
    const res = await request(app).get("/api/v1/health/scanner");
    expect(res.body.scannerStatus).toBe("DEGRADED");
    expect(res.body.degradedReasons).toContain("INVALID_METADATA");
  });

  it("non-scan-worker heartbeat rows are excluded from aggregation", async () => {

    // A foreign-role row that happens to use a scan- prefix is still assessed
    // (prefix fallback); a row with neither identifier is ignored.
    const foreignId = `other-${suffix()}`;
    await prisma.workerHeartbeat.create({
      data: {
        workerId: foreignId,
        status: "ALIVE",
        lastBeatAt: new Date(),
        metadata: { role: "unrelated", scannerStatus: "DEGRADED", degradedReason: "X" },
      },
    });
    const res = await request(app).get("/api/v1/health/scanner");
    // foreign row ignored → still zero workers → DEGRADED/NONE.
    expect(res.body.scannerStatus).toBe("DEGRADED");
    expect(res.body.workerLiveness).toBe("NONE");
    expect(res.body.workers.active).toBe(0);
  });

  it("response exposes no worker IDs, hostnames, pids or tenant data", async () => {

    const secretId = `scan-secret-${suffix()}`;
    await seedHeartbeat({
      status: "ALIVE",
      workerId: secretId,
      metadata: {
        hostname: "internal-scanner-host",
        pid: 424242,
        role: "scan-worker",
        scannerStatus: "DEGRADED",
        degradedReason: "CONNECT_FAILURES",
      },
    });
    const res = await request(app).get("/api/v1/health/scanner");
    const body = JSON.stringify(res.body);
    expect(body).not.toContain(secretId);
    expect(body).not.toContain("internal-scanner-host");
    expect(body).not.toContain("424242");
    expect(res.body.workers.active).toBe(1);
  });
});
