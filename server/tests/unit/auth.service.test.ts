import { describe, it, expect, vi, beforeEach } from "vitest";
import argon2 from "argon2";

const prismaMock = vi.hoisted(() => ({
  user: {
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  business: {
    findUnique: vi.fn(),
    create: vi.fn(),
  },
  membership: {
    create: vi.fn(),
    findFirst: vi.fn(),
  },
  session: {
    create: vi.fn(),
    findUnique: vi.fn(),
    updateMany: vi.fn(),
  },
  passwordResetToken: {
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  $transaction: vi.fn(),
}));

vi.mock("../../src/lib/prisma", () => ({ prisma: prismaMock }));

// Phase 7A S3d: forgotPassword now queues an EmailDelivery + secret.
// Mock the delivery writer, secret crypto and keyring resolution so
// this unit test stays focused on token semantics.
vi.mock("../../src/lib/email-deliveries", () => ({
  insertEmailDeliveryTx: vi.fn().mockResolvedValue({
    inserted: true,
    deliveryId: "del-1",
  }),
  insertEmailDeliverySecretTx: vi.fn().mockResolvedValue(undefined),
  EmailDeliveryIntegrityError: class EmailDeliveryIntegrityError extends Error {},
}));
vi.mock("../../src/lib/email-secret-crypto", () => ({
  encryptEmailSecret: vi.fn().mockReturnValue({
    ciphertext: "ct",
    nonce: "nn",
    keyVersion: "v1",
  }),
}));
vi.mock("../../src/integrations/email/runtime", () => ({
  resolveEmailSecretKeyringFromEnv: vi.fn().mockReturnValue({ current: "v1" }),
}));

import {
  register,
  login,
  logout,
  forgotPassword,
  resetPassword,
} from "../../src/modules/authentication/auth.service";
import { hashToken } from "../../src/lib/tokens";

const validRegister = {
  businessName: "Northstar Electronics",
  ownerName: "Priya Sharma",
  email: "Priya@Example.com",
  password: "password123",
};

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.$transaction.mockImplementation((arg: unknown) =>
    typeof arg === "function" ? (arg as (tx: unknown) => unknown)(prismaMock) : Promise.all(arg as Promise<unknown>[])
  );
  prismaMock.session.create.mockResolvedValue({ id: "sess-1" });
});

describe("register", () => {
  it("creates business, user, owner membership and session atomically", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.business.findUnique.mockResolvedValue(null);
    prismaMock.business.create.mockResolvedValue({ id: "biz-1", name: "Northstar Electronics", slug: "northstar-electronics" });
    prismaMock.user.create.mockResolvedValue({ id: "user-1", email: "priya@example.com", name: "Priya Sharma" });
    prismaMock.membership.create.mockResolvedValue({ id: "mem-1", role: "OWNER" });

    const result = await register(validRegister);

    expect(result.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(result.user.email).toBe("priya@example.com"); // lowercased
    expect(result.business.slug).toBe("northstar-electronics");
    expect(result.membership.role).toBe("OWNER");

    // Password stored as argon2id hash, never plaintext.
    const createArg = prismaMock.user.create.mock.calls[0][0].data;
    expect(createArg.passwordHash).toMatch(/^\$argon2id\$/);
    expect(createArg.passwordHash).not.toBe(validRegister.password);

    // Session stores only the SHA-256 hash.
    const sessionArg = prismaMock.session.create.mock.calls[0][0].data;
    expect(sessionArg.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(sessionArg.tokenHash).not.toBe(result.token);
    expect(sessionArg.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it("rejects duplicate emails with 409", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: "existing" });
    await expect(register(validRegister)).rejects.toMatchObject({
      statusCode: 409,
      code: "EMAIL_TAKEN",
    });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });
});

describe("login", () => {
  let passwordHash: string;
  beforeEach(async () => {
    passwordHash = await argon2.hash("password123", { type: argon2.argon2id });
  });
  const makeUser = (overrides: Record<string, unknown> = {}) => ({
    id: "user-1",
    email: "priya@example.com",
    name: "Priya Sharma",
    passwordHash,
    status: "ACTIVE",
    memberships: [
      {
        id: "mem-1",
        role: "OWNER",
        business: { id: "biz-1", name: "Northstar", slug: "northstar" },
      },
    ],
    ...overrides,
  });

  it("returns user, business and membership on valid credentials", async () => {
    prismaMock.user.findUnique.mockResolvedValue(makeUser());
    const result = await login({ email: "priya@example.com", password: "password123" });
    expect(result.user.id).toBe("user-1");
    expect(result.business.slug).toBe("northstar");
    expect(result.membership.role).toBe("OWNER");
    expect(result.token).toBeTruthy();
  });

  it("selects memberships ordered oldest-first with ID tie-breaker", async () => {
    prismaMock.user.findUnique.mockResolvedValue(makeUser());
    await login({ email: "priya@example.com", password: "password123" });
    const include = prismaMock.user.findUnique.mock.calls[0][0].include;
    expect(include.memberships.orderBy).toEqual([{ createdAt: "asc" }, { id: "asc" }]);
    expect(include.memberships.take).toBe(1);
    expect(include.memberships.where).toEqual({ status: "ACTIVE" });
  });

  it("returns generic 401 for wrong password", async () => {
    prismaMock.user.findUnique.mockResolvedValue(makeUser());
    await expect(login({ email: "priya@example.com", password: "wrong" })).rejects.toMatchObject({
      statusCode: 401,
      code: "INVALID_CREDENTIALS",
    });
  });

  it("returns generic 401 for unknown email", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    await expect(login({ email: "ghost@example.com", password: "password123" })).rejects.toMatchObject({
      statusCode: 401,
      code: "INVALID_CREDENTIALS",
    });
  });

  it("rejects deactivated users", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ ...makeUser(), status: "DEACTIVATED" });
    await expect(login({ email: "priya@example.com", password: "password123" })).rejects.toMatchObject({
      statusCode: 403,
      code: "ACCOUNT_DEACTIVATED",
    });
  });

  it("rejects users with no active membership", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ ...makeUser(), memberships: [] });
    await expect(login({ email: "priya@example.com", password: "password123" })).rejects.toMatchObject({
      statusCode: 403,
      code: "NO_MEMBERSHIP",
    });
  });
});

describe("logout", () => {
  it("revokes the session by token hash", async () => {
    await logout("abc123");
    expect(prismaMock.session.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tokenHash: "abc123", revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      })
    );
  });
});

describe("forgotPassword", () => {
  it("creates a hashed, expiring token and returns a dev reset URL", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "user-1",
      status: "ACTIVE",
      email: "priya@example.com",
    });
    prismaMock.passwordResetToken.create.mockResolvedValue({ id: "prt-1" });
    const result = await forgotPassword({ email: "priya@example.com" });

    expect(result.resetUrl).toContain("/reset-password?token=");
    const rawToken = new URL(result.resetUrl!).searchParams.get("token")!;

    // Previous tokens invalidated, new token stored hashed only.
    expect(prismaMock.passwordResetToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "user-1", usedAt: null } })
    );
    const createArg = prismaMock.passwordResetToken.create.mock.calls[0][0].data;
    expect(createArg.tokenHash).toBe(hashToken(rawToken));
    expect(createArg.tokenHash).not.toBe(rawToken);
    expect(createArg.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(30 * 60 * 1000);
  });

  it("silently succeeds for unknown emails without creating tokens", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    const result = await forgotPassword({ email: "ghost@example.com" });
    expect(result.resetUrl).toBeUndefined();
    expect(prismaMock.passwordResetToken.create).not.toHaveBeenCalled();
  });

  it("silently succeeds for deactivated users", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: "user-1", status: "DEACTIVATED" });
    const result = await forgotPassword({ email: "priya@example.com" });
    expect(result.resetUrl).toBeUndefined();
    expect(prismaMock.passwordResetToken.create).not.toHaveBeenCalled();
  });
});

describe("resetPassword", () => {
  const validRecord = {
    id: "prt-1",
    userId: "user-1",
    usedAt: null,
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
  };

  it("updates password, consumes token and revokes sessions in one transaction", async () => {
    prismaMock.passwordResetToken.findUnique.mockResolvedValue(validRecord);
    await resetPassword({ token: "raw-token", password: "newpassword123" });

    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect(prismaMock.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "user-1" } })
    );
    const newHash = prismaMock.user.update.mock.calls[0][0].data.passwordHash;
    expect(newHash).toMatch(/^\$argon2id\$/);
    expect(prismaMock.passwordResetToken.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "prt-1" }, data: { usedAt: expect.any(Date) } })
    );
    expect(prismaMock.session.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: "user-1", revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      })
    );
  });

  it("rejects unknown, used and expired tokens", async () => {
    prismaMock.passwordResetToken.findUnique.mockResolvedValue(null);
    await expect(resetPassword({ token: "x", password: "newpassword123" })).rejects.toMatchObject({
      statusCode: 400,
      code: "RESET_TOKEN_INVALID",
    });

    prismaMock.passwordResetToken.findUnique.mockResolvedValue({ ...validRecord, usedAt: new Date() });
    await expect(resetPassword({ token: "x", password: "newpassword123" })).rejects.toMatchObject({
      code: "RESET_TOKEN_INVALID",
    });

    prismaMock.passwordResetToken.findUnique.mockResolvedValue({
      ...validRecord,
      expiresAt: new Date(Date.now() - 1000),
    });
    await expect(resetPassword({ token: "x", password: "newpassword123" })).rejects.toMatchObject({
      code: "RESET_TOKEN_INVALID",
    });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });
});
