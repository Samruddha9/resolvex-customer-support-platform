import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Request, Response, NextFunction } from "express";

const prismaMock = vi.hoisted(() => ({
  session: {
    findUnique: vi.fn(),
  },
  membership: {
    findFirst: vi.fn(),
  },
}));

vi.mock("../../src/lib/prisma", () => ({ prisma: prismaMock }));

import { requireAuth } from "../../src/middleware/authentication";
import { requireMembership, requireRole } from "../../src/middleware/authorization";
import { originCheck } from "../../src/middleware/origin-check";
import { errorHandler, notFoundHandler, AppError } from "../../src/middleware/error-handler";
import { env } from "../../src/config/env";
import { hashToken } from "../../src/lib/tokens";

const COOKIE_NAME = env.sessionCookieName;
const ALLOWED_ORIGIN = "http://localhost:5173"; // matches .env.test CLIENT_URL

function makeReq(overrides: Record<string, unknown> = {}): Request {
  return {
    cookies: {},
    method: "GET",
    get: () => undefined,
    ...overrides,
  } as unknown as Request;
}

function makeRes(): Response {
  return {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  } as unknown as Response;
}

function makeNext() {
  return vi.fn() as unknown as NextFunction & ReturnType<typeof vi.fn>;
}

const activeUser = {
  id: "user-1",
  email: "priya@example.com",
  name: "Priya Sharma",
  passwordHash: "hash",
  status: "ACTIVE",
  createdAt: new Date(),
};

const validSession = {
  id: "sess-1",
  userId: "user-1",
  tokenHash: "whatever",
  expiresAt: new Date(Date.now() + 60_000),
  revokedAt: null,
  createdAt: new Date(),
  user: activeUser,
};

const activeMembership = {
  id: "mem-1",
  businessId: "biz-1",
  userId: "user-1",
  role: "OWNER",
  status: "ACTIVE",
  createdAt: new Date(),
  business: { id: "biz-1", name: "Northstar", slug: "northstar" },
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("requireAuth", () => {
  it("rejects requests with no session cookie (401 UNAUTHENTICATED)", async () => {
    const next = makeNext();
    await requireAuth(makeReq(), makeRes(), next);
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 401, code: "UNAUTHENTICATED" })
    );
    expect(prismaMock.session.findUnique).not.toHaveBeenCalled();
  });

  it("rejects an unknown token hash (401 SESSION_INVALID)", async () => {
    prismaMock.session.findUnique.mockResolvedValue(null);
    const req = makeReq({ cookies: { [COOKIE_NAME]: "unknown-token" } });
    const next = makeNext();
    await requireAuth(req, makeRes(), next);
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 401, code: "SESSION_INVALID" })
    );
  });

  it("looks up sessions by SHA-256 hash, never the raw token", async () => {
    prismaMock.session.findUnique.mockResolvedValue(null);
    const rawToken = "raw-opaque-token";
    const req = makeReq({ cookies: { [COOKIE_NAME]: rawToken } });
    await requireAuth(req, makeRes(), makeNext());
    expect(prismaMock.session.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tokenHash: hashToken(rawToken) } })
    );
    const queriedHash = prismaMock.session.findUnique.mock.calls[0][0].where.tokenHash;
    expect(queriedHash).not.toBe(rawToken);
    expect(queriedHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("rejects a revoked session", async () => {
    prismaMock.session.findUnique.mockResolvedValue({
      ...validSession,
      revokedAt: new Date(),
    });
    const req = makeReq({ cookies: { [COOKIE_NAME]: "tok" } });
    const next = makeNext();
    await requireAuth(req, makeRes(), next);
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 401, code: "SESSION_INVALID" })
    );
  });

  it("rejects an expired session", async () => {
    prismaMock.session.findUnique.mockResolvedValue({
      ...validSession,
      expiresAt: new Date(Date.now() - 1000),
    });
    const req = makeReq({ cookies: { [COOKIE_NAME]: "tok" } });
    const next = makeNext();
    await requireAuth(req, makeRes(), next);
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 401, code: "SESSION_INVALID" })
    );
  });

  it("rejects a session whose user is deactivated", async () => {
    prismaMock.session.findUnique.mockResolvedValue({
      ...validSession,
      user: { ...activeUser, status: "DEACTIVATED" },
    });
    const req = makeReq({ cookies: { [COOKIE_NAME]: "tok" } });
    const next = makeNext();
    await requireAuth(req, makeRes(), next);
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 401, code: "SESSION_INVALID" })
    );
  });

  it("attaches user and oldest active membership on success", async () => {
    prismaMock.session.findUnique.mockResolvedValue(validSession);
    prismaMock.membership.findFirst.mockResolvedValue(activeMembership);

    const req = makeReq({ cookies: { [COOKIE_NAME]: "tok" } });
    const next = makeNext();
    await requireAuth(req, makeRes(), next);

    expect(next).toHaveBeenCalledWith();
    expect(next).toHaveBeenCalledTimes(1);
    expect(req.user?.id).toBe("user-1");
    expect(req.membership?.id).toBe("mem-1");
    expect(req.membership?.business?.slug).toBe("northstar");

    // Decision 17: oldest ACTIVE membership, createdAt asc + id tie-breaker.
    expect(prismaMock.membership.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: "user-1", status: "ACTIVE" },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      })
    );
  });

  it("continues with req.membership undefined when no active membership exists", async () => {
    prismaMock.session.findUnique.mockResolvedValue(validSession);
    prismaMock.membership.findFirst.mockResolvedValue(null);

    const req = makeReq({ cookies: { [COOKIE_NAME]: "tok" } });
    const next = makeNext();
    await requireAuth(req, makeRes(), next);

    expect(next).toHaveBeenCalledWith();
    expect(req.user?.id).toBe("user-1");
    expect(req.membership).toBeUndefined();
  });
});

describe("requireMembership", () => {
  it("rejects unauthenticated requests", () => {
    const next = makeNext();
    requireMembership(makeReq(), makeRes(), next);
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 401, code: "UNAUTHENTICATED" })
    );
  });

  it("rejects authenticated users without an active membership", () => {
    const req = makeReq();
    req.user = activeUser as Request["user"];
    const next = makeNext();
    requireMembership(req, makeRes(), next);
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 403, code: "NO_MEMBERSHIP" })
    );
  });

  it("allows authenticated users with an active membership", () => {
    const req = makeReq();
    req.user = activeUser as Request["user"];
    req.membership = activeMembership as Request["membership"];
    const next = makeNext();
    requireMembership(req, makeRes(), next);
    expect(next).toHaveBeenCalledWith();
  });
});

describe("requireRole", () => {
  const guard = requireRole("OWNER");

  it("allows an OWNER membership", () => {
    const req = makeReq();
    req.membership = { ...activeMembership, role: "OWNER" } as Request["membership"];
    const next = makeNext();
    guard(req, makeRes(), next);
    expect(next).toHaveBeenCalledWith();
  });

  it("rejects an AGENT when only OWNER is allowed", () => {
    const req = makeReq();
    req.membership = { ...activeMembership, role: "AGENT" } as Request["membership"];
    const next = makeNext();
    guard(req, makeRes(), next);
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 403, code: "FORBIDDEN" })
    );
  });

  it("allows multiple configured roles", () => {
    const guardBoth = requireRole("OWNER", "AGENT");
    const req = makeReq();
    req.membership = { ...activeMembership, role: "AGENT" } as Request["membership"];
    const next = makeNext();
    guardBoth(req, makeRes(), next);
    expect(next).toHaveBeenCalledWith();
  });

  it("rejects requests with no membership context", () => {
    const next = makeNext();
    guard(makeReq(), makeRes(), next);
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 403, code: "FORBIDDEN" })
    );
  });
});

describe("originCheck", () => {
  it("allows safe GET requests regardless of Origin", () => {
    const req = makeReq({
      method: "GET",
      get: (h: string) => (h === "origin" ? "http://evil.example" : undefined),
    });
    const next = makeNext();
    originCheck(req, makeRes(), next);
    expect(next).toHaveBeenCalledWith();
  });

  it("allows POST with the configured client origin", () => {
    const req = makeReq({
      method: "POST",
      get: (h: string) => (h === "origin" ? ALLOWED_ORIGIN : undefined),
    });
    const next = makeNext();
    originCheck(req, makeRes(), next);
    expect(next).toHaveBeenCalledWith();
  });

  it("rejects POST with a mismatched origin (403 ORIGIN_REJECTED)", () => {
    const req = makeReq({
      method: "POST",
      get: (h: string) => (h === "origin" ? "http://evil.example" : undefined),
    });
    const next = makeNext();
    originCheck(req, makeRes(), next);
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 403, code: "ORIGIN_REJECTED" })
    );
  });

  it("allows POST without an Origin header (non-browser client)", () => {
    const req = makeReq({ method: "POST", get: () => undefined });
    const next = makeNext();
    originCheck(req, makeRes(), next);
    expect(next).toHaveBeenCalledWith();
  });

  it("rejects PUT with a mismatched origin", () => {
    const req = makeReq({
      method: "PUT",
      get: (h: string) => (h === "origin" ? "http://evil.example" : undefined),
    });
    const next = makeNext();
    originCheck(req, makeRes(), next);
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 403, code: "ORIGIN_REJECTED" })
    );
  });
});

describe("error handling", () => {
  it("returns the AppError status and error envelope", () => {
    const res = makeRes();
    const err = new AppError(409, "EMAIL_TAKEN", "Email already registered.");
    errorHandler(err, makeReq(), res, makeNext());
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({
      error: { code: "EMAIL_TAKEN", message: "Email already registered." },
    });
  });

  it("returns a generic 500 for unexpected errors", () => {
    const res = makeRes();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    errorHandler(new Error("db exploded"), makeReq(), res, makeNext());
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      error: { code: "INTERNAL_ERROR", message: "An unexpected error occurred." },
    });
    spy.mockRestore();
  });

  it("notFoundHandler returns 404 NOT_FOUND", () => {
    const res = makeRes();
    notFoundHandler(makeReq(), res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({
      error: { code: "NOT_FOUND", message: "Resource not found." },
    });
  });
});
