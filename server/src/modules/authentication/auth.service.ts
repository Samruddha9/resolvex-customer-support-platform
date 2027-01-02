import { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { createSessionRecord } from "../../lib/sessions";
import { generateToken, hashToken } from "../../lib/tokens";
import { hashPassword, verifyPassword } from "../../lib/passwords";
import { uniqueWorkspaceSlug } from "../../lib/slugs";
import { env, resetTokenTtlMs } from "../../config/env";
import { AppError } from "../../middleware/error-handler";
import { encryptEmailSecret } from "../../lib/email-secret-crypto";
import {
  EmailDeliveryIntegrityError,
  insertEmailDeliverySecretTx,
  insertEmailDeliveryTx,
} from "../../lib/email-deliveries";
import { resolveEmailSecretKeyringFromEnv } from "../../integrations/email/runtime";
import type {
  RegisterInput,
  LoginInput,
  ForgotPasswordInput,
  ResetPasswordInput,
} from "./auth.schemas";

const INVALID_CREDENTIALS = () =>
  new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password.");

function isUniqueViolation(err: unknown, field?: string): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== "P2002") {
    return false;
  }
  if (!field) return true;
  const target = err.meta?.target;
  const fields = Array.isArray(target) ? target : [target];
  return fields.some((f) => String(f).includes(field));
}

interface SessionResult {
  token: string;
  user: { id: string; email: string; name: string };
  business: { id: string; name: string; slug: string };
  membership: { id: string; role: string };
}

function publicUser(user: { id: string; email: string; name: string }) {
  return { id: user.id, email: user.email, name: user.name };
}

export async function register(input: RegisterInput): Promise<SessionResult & { token: string }> {
  const email = input.email.toLowerCase();

  const existing = await prisma.user.findUnique({
    where: { email },
    select: { id: true },
  });
  if (existing) {
    throw new AppError(409, "EMAIL_TAKEN", "An account with this email already exists.");
  }

  const passwordHash = await hashPassword(input.password);
  const slugBaseTaken = async (slug: string) =>
    (await prisma.business.findUnique({ where: { slug }, select: { id: true } })) !== null;

  // Retry loop guards against slug races between the uniqueness probe and insert.
  for (let attempt = 0; attempt < 3; attempt++) {
    const slug = await uniqueWorkspaceSlug(input.businessName, slugBaseTaken);
    try {
      return await prisma.$transaction(async (tx) => {
        const business = await tx.business.create({
          data: { name: input.businessName.trim(), slug },
          select: { id: true, name: true, slug: true },
        });
        const user = await tx.user.create({
          data: { email, name: input.ownerName.trim(), passwordHash },
          select: { id: true, email: true, name: true },
        });
        const membership = await tx.membership.create({
          data: { businessId: business.id, userId: user.id, role: "OWNER" },
          select: { id: true, role: true },
        });
        const { token } = await createSessionRecord(tx, user.id);
        return {
          token,
          user: publicUser(user),
          business,
          membership,
        };
      });
    } catch (err) {
      if (isUniqueViolation(err, "email")) {
        throw new AppError(409, "EMAIL_TAKEN", "An account with this email already exists.");
      }
      if (isUniqueViolation(err, "slug") && attempt < 2) continue;
      throw err;
    }
  }
  throw new AppError(409, "SLUG_UNAVAILABLE", "Could not create the workspace. Please try again.");
}

export async function login(input: LoginInput): Promise<SessionResult & { token: string }> {
  const email = input.email.toLowerCase();

  const user = await prisma.user.findUnique({
    where: { email },
    include: {
      memberships: {
        where: { status: "ACTIVE" },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: 1,
        include: { business: true },
      },
    },
  });

  // Generic failure for unknown email or wrong password (no enumeration).
  const passwordOk =
    user !== null && (await verifyPassword(user.passwordHash, input.password));
  if (!user || !passwordOk) {
    throw INVALID_CREDENTIALS();
  }
  if (user.status !== "ACTIVE") {
    throw new AppError(403, "ACCOUNT_DEACTIVATED", "This account has been deactivated.");
  }

  const membership = user.memberships[0];
  if (!membership) {
    throw new AppError(403, "NO_MEMBERSHIP", "This account has no active workspace membership.");
  }

  const { token } = await createSessionRecord(prisma, user.id);
  const { business, ...membershipRest } = membership;
  return {
    token,
    user: publicUser(user),
    business: { id: business.id, name: business.name, slug: business.slug },
    membership: { id: membershipRest.id, role: membershipRest.role },
  };
}

export async function logout(tokenHashValue: string): Promise<void> {
  await prisma.session.updateMany({
    where: { tokenHash: tokenHashValue, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export async function forgotPassword(
  input: ForgotPasswordInput
): Promise<{ resetUrl?: string }> {
  const email = input.email.toLowerCase();
  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, status: true, email: true },
  });

  // Always succeed silently — never reveal whether the email exists.
  if (!user || user.status !== "ACTIVE") {
    return {};
  }

  const rawToken = generateToken();
  // S3d: the reset credential is only usable if the delivery can be
  // queued — fail closed when the secret keyring is unconfigured.
  const secretKeyring = resolveEmailSecretKeyringFromEnv();
  if (!secretKeyring) {
    throw new AppError(
      500,
      "EMAIL_DELIVERY_UNAVAILABLE",
      "Email delivery is not configured."
    );
  }

  await prisma.$transaction(async (tx) => {
    const now = new Date();
    // Invalidate all previous unused tokens for this user.
    await tx.passwordResetToken.updateMany({
      where: { userId: user.id, usedAt: null },
      data: { usedAt: now },
    });
    const token = await tx.passwordResetToken.create({
      data: {
        userId: user.id,
        tokenHash: hashToken(rawToken),
        expiresAt: new Date(now.getTime() + resetTokenTtlMs),
      },
    });

    // Phase 7A S3d (contract Rev 2.7 §14): PASSWORD_RESET delivery.
    // recipientUserId is always set — the §5 recipientVerified gate
    // applies (unverified staff ⇒ SUPPRESSED; no bare-email bypass).
    // The raw token exists only inside EmailDeliverySecret.
    const delivery = await insertEmailDeliveryTx(tx, {
      idempotencyKey: `email:password-reset:${token.id}`,
      kind: "PASSWORD_RESET",
      businessId: null,
      recipientEmail: user.email,
      recipientUserId: user.id,
      templateId: "password-reset",
      templateVersion: "v1",
      templateData: {},
    });
    if (!delivery.inserted) {
      throw new EmailDeliveryIntegrityError(
        "password-reset delivery idempotency conflict"
      );
    }
    await insertEmailDeliverySecretTx(
      tx,
      delivery.deliveryId,
      encryptEmailSecret(rawToken, secretKeyring)
    );
  });

  // Development/test only: expose the reset URL in the response.
  // Never exposed in production (approved Decision 10).
  if (!env.isProduction) {
    return { resetUrl: `${env.clientUrl}/reset-password?token=${rawToken}` };
  }
  return {};
}

export async function resetPassword(input: ResetPasswordInput): Promise<void> {
  const tokenHashValue = hashToken(input.token);

  const record = await prisma.passwordResetToken.findUnique({
    where: { tokenHash: tokenHashValue },
    select: { id: true, userId: true, usedAt: true, expiresAt: true },
  });

  if (
    !record ||
    record.usedAt !== null ||
    record.expiresAt <= new Date()
  ) {
    throw new AppError(400, "RESET_TOKEN_INVALID", "This reset link is invalid or has expired.");
  }

  const passwordHash = await hashPassword(input.password);

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: record.userId },
      data: { passwordHash },
    });
    await tx.passwordResetToken.update({
      where: { id: record.id },
      data: { usedAt: new Date() },
    });
    // Revoke all existing sessions for the user.
    await tx.session.updateMany({
      where: { userId: record.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  });
}
