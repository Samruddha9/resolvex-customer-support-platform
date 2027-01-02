import { Prisma } from "@prisma/client";
import type {
  InvitationStatus,
  MembershipRole,
  MembershipStatus,
  UserStatus,
} from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { createSessionRecord } from "../../lib/sessions";
import { generateToken, hashToken } from "../../lib/tokens";
import { hashPassword, verifyPassword } from "../../lib/passwords";
import { env } from "../../config/env";
import { AppError } from "../../middleware/error-handler";
import { encryptEmailSecret } from "../../lib/email-secret-crypto";
import {
  EmailDeliveryIntegrityError,
  insertEmailDeliverySecretTx,
  insertEmailDeliveryTx,
} from "../../lib/email-deliveries";
import { resolveEmailSecretKeyringFromEnv } from "../../integrations/email/runtime";
import { normalizeEmailAddress } from "../../lib/email-recipient-hash";
import type {
  AcceptInvitationInput,
  CreateInvitationInput,
} from "./team.schemas";

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const INVITATION_ROLE: MembershipRole = "AGENT";

const invitationSelect = {
  id: true,
  email: true,
  role: true,
  status: true,
  expiresAt: true,
  createdAt: true,
} as const;

const memberInclude = {
  user: { select: { id: true, name: true, email: true } },
} as const;

const businessSelect = { id: true, name: true, slug: true } as const;

export interface TeamMemberDto {
  membershipId: string;
  userId: string;
  name: string;
  email: string;
  role: MembershipRole;
  status: MembershipStatus;
  createdAt: Date;
}

export interface TeamInvitationDto {
  invitationId: string;
  email: string;
  role: MembershipRole;
  status: InvitationStatus;
  expiresAt: Date;
  createdAt: Date;
}

export interface TeamOverviewDto {
  members: TeamMemberDto[];
  invitations: TeamInvitationDto[];
}

export interface InvitationMutationResult {
  invitation: TeamInvitationDto;
  invitationUrl?: string;
}

export interface AcceptInvitationResult {
  token: string;
  user: { id: string; email: string; name: string };
  business: { id: string; name: string; slug: string };
  membership: { id: string; role: MembershipRole };
}

function toMemberDto(
  membership: Prisma.MembershipGetPayload<{ include: typeof memberInclude }>
): TeamMemberDto {
  return {
    membershipId: membership.id,
    userId: membership.userId,
    name: membership.user.name,
    email: membership.user.email,
    role: membership.role,
    status: membership.status,
    createdAt: membership.createdAt,
  };
}

function toInvitationDto(
  invitation: Prisma.InvitationGetPayload<{ select: typeof invitationSelect }>
): TeamInvitationDto {
  return {
    invitationId: invitation.id,
    email: invitation.email,
    role: invitation.role,
    status: invitation.status,
    expiresAt: invitation.expiresAt,
    createdAt: invitation.createdAt,
  };
}

function pendingKeyFor(businessId: string, email: string): string {
  return `${businessId}:${email}`;
}

function invitationUrl(token: string): string | undefined {
  if (env.isProduction) return undefined;
  return `${env.clientUrl}/accept-invitation?token=${encodeURIComponent(token)}`;
}

function invitationInvalid(): AppError {
  return new AppError(
    400,
    "INVITATION_INVALID",
    "This invitation link is invalid or has expired."
  );
}

function isUniqueViolation(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002"
  );
}

/**
 * Phase 7A S3d — TEAM_INVITATION delivery (contract Rev 2.7 §14.5,
 * the ONLY approved recipient-verification bootstrap exception).
 * recipientUserId is the existing account's id when one exists, else
 * null — the gate then applies normally to existing users. The raw
 * invitation token exists only inside EmailDeliverySecret. The
 * idempotency key embeds the current tokenHash so every resend/rotation
 * produces a distinct delivery while retries stay idempotent.
 */
async function queueTeamInvitationDeliveryTx(
  tx: Prisma.TransactionClient,
  args: {
    invitationId: string;
    businessId: string;
    email: string;
    recipientUserId: string | null;
    tokenHash: string;
    rawToken: string;
  }
): Promise<void> {
  const secretKeyring = resolveEmailSecretKeyringFromEnv();
  if (!secretKeyring) {
    throw new AppError(
      500,
      "EMAIL_DELIVERY_UNAVAILABLE",
      "Email delivery is not configured."
    );
  }
  const business = await tx.business.findUnique({
    where: { id: args.businessId },
    select: { name: true },
  });
  const delivery = await insertEmailDeliveryTx(tx, {
    idempotencyKey: `email:team-invitation:${args.invitationId}:${args.tokenHash}`,
    kind: "TEAM_INVITATION",
    businessId: args.businessId,
    recipientEmail: args.email,
    recipientUserId: args.recipientUserId,
    templateId: "team-invitation",
    templateVersion: "v1",
    templateData: { businessName: business?.name ?? "ResolveX" },
  });
  if (!delivery.inserted) {
    throw new EmailDeliveryIntegrityError(
      "team-invitation delivery idempotency conflict"
    );
  }
  await insertEmailDeliverySecretTx(
    tx,
    delivery.deliveryId,
    encryptEmailSecret(args.rawToken, secretKeyring)
  );
}

function uniqueTarget(err: unknown): string {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError)) return "";
  const target = err.meta?.target;
  return Array.isArray(target) ? target.join(",") : String(target ?? "");
}

export interface TeamAgentDto {
  membershipId: string;
  userId: string;
  name: string;
  email: string;
}

/** Active AGENT memberships of the given business, for assignee pickers. */
export async function listAgents(businessId: string): Promise<TeamAgentDto[]> {
  const memberships = await prisma.membership.findMany({
    where: { businessId, role: "AGENT", status: "ACTIVE" },
    include: memberInclude,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return memberships.map((m) => ({
    membershipId: m.id,
    userId: m.userId,
    name: m.user.name,
    email: m.user.email,
  }));
}

export async function getTeamOverview(businessId: string): Promise<TeamOverviewDto> {
  const now = new Date();
  const [memberships, invitations] = await Promise.all([
    prisma.membership.findMany({
      where: { businessId },
      include: memberInclude,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }),
    prisma.invitation.findMany({
      where: {
        businessId,
        status: "PENDING",
        expiresAt: { gt: now },
      },
      select: invitationSelect,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    }),
  ]);

  return {
    members: memberships.map(toMemberDto),
    invitations: invitations.map(toInvitationDto),
  };
}

export async function createInvitation(
  actorUserId: string,
  businessId: string,
  input: CreateInvitationInput
): Promise<InvitationMutationResult> {
  const email = input.email.trim().toLowerCase();
  const now = new Date();

  const existingUser = await prisma.user.findUnique({
    where: { email },
    select: { id: true, status: true },
  });
  if (existingUser) {
    const membership = await prisma.membership.findUnique({
      where: { businessId_userId: { businessId, userId: existingUser.id } },
      select: { id: true },
    });
    if (membership) {
      throw new AppError(
        409,
        "MEMBER_ALREADY_EXISTS",
        "This email already belongs to a member of the workspace."
      );
    }
    if (existingUser.status !== "ACTIVE") {
      throw new AppError(
        409,
        "USER_DEACTIVATED",
        "This account is deactivated and cannot be invited."
      );
    }
  }

  const activePending = await prisma.invitation.findFirst({
    where: {
      businessId,
      email,
      status: "PENDING",
      expiresAt: { gt: now },
    },
    select: { id: true },
  });
  if (activePending) {
    throw new AppError(
      409,
      "INVITATION_PENDING_EXISTS",
      "A pending invitation already exists for this email."
    );
  }

  const rawToken = generateToken();
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(now.getTime() + INVITATION_TTL_MS);

  try {
    const invitation = await prisma.$transaction(async (tx) => {
      await tx.invitation.updateMany({
        where: {
          businessId,
          email,
          status: "PENDING",
          expiresAt: { lte: now },
        },
        data: { status: "EXPIRED", pendingKey: null },
      });

      const created = await tx.invitation.create({
        data: {
          businessId,
          email,
          role: INVITATION_ROLE,
          status: "PENDING",
          tokenHash,
          pendingKey: pendingKeyFor(businessId, email),
          expiresAt,
        },
        select: invitationSelect,
      });

      await tx.auditLog.create({
        data: {
          businessId,
          actorUserId,
          action: "INVITATION_CREATED",
          targetType: "INVITATION",
          targetId: created.id,
          metadata: { email, role: INVITATION_ROLE },
        },
      });

      // Phase 7A S3d: TEAM_INVITATION delivery, atomic with creation.
      await queueTeamInvitationDeliveryTx(tx, {
        invitationId: created.id,
        businessId,
        email,
        recipientUserId: existingUser?.id ?? null,
        tokenHash,
        rawToken,
      });

      return created;
    });

    return {
      invitation: toInvitationDto(invitation),
      invitationUrl: invitationUrl(rawToken),
    };
  } catch (err) {
    if (isUniqueViolation(err) && uniqueTarget(err).includes("pendingKey")) {
      throw new AppError(
        409,
        "INVITATION_PENDING_EXISTS",
        "A pending invitation already exists for this email."
      );
    }
    throw err;
  }
}

export async function resendInvitation(
  actorUserId: string,
  businessId: string,
  invitationId: string
): Promise<InvitationMutationResult> {
  const now = new Date();

  return prisma.$transaction(async (tx) => {
    const current = await tx.invitation.findFirst({
      where: {
        id: invitationId,
        businessId,
        status: "PENDING",
        expiresAt: { gt: now },
      },
      select: {
        id: true,
        businessId: true,
        email: true,
        tokenHash: true,
      },
    });

    if (!current) {
      const existing = await tx.invitation.findFirst({
        where: { id: invitationId, businessId },
        select: { id: true, status: true, expiresAt: true },
      });
      if (!existing) {
        throw new AppError(404, "INVITATION_NOT_FOUND", "Invitation not found.");
      }
      if (existing.status !== "PENDING") {
        throw new AppError(
          409,
          "INVITATION_NOT_PENDING",
          "Only pending invitations can be resent."
        );
      }
      throw new AppError(
        409,
        "INVITATION_EXPIRED",
        "This invitation has expired. Create a new invitation instead."
      );
    }

    const rawToken = generateToken();
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(now.getTime() + INVITATION_TTL_MS);

    const updated = await tx.invitation.updateMany({
      where: {
        id: current.id,
        tokenHash: current.tokenHash,
        status: "PENDING",
        expiresAt: { gt: now },
      },
      data: {
        tokenHash,
        expiresAt,
        pendingKey: pendingKeyFor(current.businessId, current.email),
      },
    });

    if (updated.count !== 1) {
      throw new AppError(
        409,
        "INVITATION_STATE_CONFLICT",
        "The invitation changed while being resent. Refresh and try again."
      );
    }

    const invitation = await tx.invitation.findUniqueOrThrow({
      where: { id: current.id },
      select: invitationSelect,
    });

    await tx.auditLog.create({
      data: {
        businessId,
        actorUserId,
        action: "INVITATION_RESENT",
        targetType: "INVITATION",
        targetId: current.id,
        metadata: { email: current.email, role: INVITATION_ROLE },
      },
    });

    // Phase 7A S3d: rotation-safe delivery — the new tokenHash makes the
    // idempotency key distinct from every prior resend.
    const invitee = await tx.user.findUnique({
      where: { email: current.email },
      select: { id: true },
    });
    await queueTeamInvitationDeliveryTx(tx, {
      invitationId: current.id,
      businessId: current.businessId,
      email: current.email,
      recipientUserId: invitee?.id ?? null,
      tokenHash,
      rawToken,
    });

    return {
      invitation: toInvitationDto(invitation),
      invitationUrl: invitationUrl(rawToken),
    };
  });
}

export async function revokeInvitation(
  actorUserId: string,
  businessId: string,
  invitationId: string
): Promise<TeamInvitationDto> {
  return prisma.$transaction(async (tx) => {
    const current = await tx.invitation.findFirst({
      where: { id: invitationId, businessId },
      select: {
        id: true,
        businessId: true,
        email: true,
        status: true,
        tokenHash: true,
      },
    });

    if (!current) {
      throw new AppError(404, "INVITATION_NOT_FOUND", "Invitation not found.");
    }
    if (current.status !== "PENDING") {
      throw new AppError(
        409,
        "INVITATION_NOT_PENDING",
        "Only pending invitations can be revoked."
      );
    }

    const updated = await tx.invitation.updateMany({
      where: {
        id: current.id,
        tokenHash: current.tokenHash,
        status: "PENDING",
      },
      data: { status: "REVOKED", pendingKey: null },
    });

    if (updated.count !== 1) {
      throw new AppError(
        409,
        "INVITATION_STATE_CONFLICT",
        "The invitation changed while being revoked. Refresh and try again."
      );
    }

    const invitation = await tx.invitation.findUniqueOrThrow({
      where: { id: current.id },
      select: invitationSelect,
    });

    await tx.auditLog.create({
      data: {
        businessId,
        actorUserId,
        action: "INVITATION_REVOKED",
        targetType: "INVITATION",
        targetId: current.id,
        metadata: { email: current.email },
      },
    });

    return toInvitationDto(invitation);
  });
}

async function setMembershipStatus(
  actorUserId: string,
  businessId: string,
  membershipId: string,
  status: "ACTIVE" | "DEACTIVATED"
): Promise<TeamMemberDto> {
  return prisma.$transaction(async (tx) => {
    const membership = await tx.membership.findFirst({
      where: { id: membershipId, businessId },
      include: memberInclude,
    });

    if (!membership) {
      throw new AppError(404, "MEMBERSHIP_NOT_FOUND", "Member not found.");
    }
    if (membership.role !== "AGENT") {
      throw new AppError(
        403,
        "OWNER_IMMUTABLE",
        "Owner memberships cannot be modified through team management."
      );
    }

    const fromStatus: MembershipStatus = status === "ACTIVE" ? "DEACTIVATED" : "ACTIVE";
    if (membership.status === status) {
      throw new AppError(
        409,
        status === "ACTIVE" ? "MEMBERSHIP_ALREADY_ACTIVE" : "MEMBERSHIP_ALREADY_DEACTIVATED",
        status === "ACTIVE"
          ? "This member is already active."
          : "This member is already deactivated."
      );
    }

    const updated = await tx.membership.updateMany({
      where: {
        id: membership.id,
        businessId,
        status: fromStatus,
      },
      data: { status },
    });

    if (updated.count !== 1) {
      throw new AppError(
        409,
        "MEMBERSHIP_STATE_CONFLICT",
        "The member status changed while updating. Refresh and try again."
      );
    }

    const updatedMembership = await tx.membership.findUniqueOrThrow({
      where: { id: membership.id },
      include: memberInclude,
    });

    await tx.auditLog.create({
      data: {
        businessId,
        actorUserId,
        action: status === "ACTIVE" ? "MEMBER_ACTIVATED" : "MEMBER_DEACTIVATED",
        targetType: "MEMBERSHIP",
        targetId: membership.id,
        metadata: { from: fromStatus, to: status },
      },
    });

    return toMemberDto(updatedMembership);
  });
}

export function activateMember(
  actorUserId: string,
  businessId: string,
  membershipId: string
): Promise<TeamMemberDto> {
  return setMembershipStatus(actorUserId, businessId, membershipId, "ACTIVE");
}

export function deactivateMember(
  actorUserId: string,
  businessId: string,
  membershipId: string
): Promise<TeamMemberDto> {
  return setMembershipStatus(actorUserId, businessId, membershipId, "DEACTIVATED");
}

export async function acceptInvitation(
  input: AcceptInvitationInput
): Promise<AcceptInvitationResult> {
  const tokenHash = hashToken(input.token);
  const invitation = await prisma.invitation.findUnique({
    where: { tokenHash },
    select: {
      id: true,
      businessId: true,
      email: true,
      role: true,
      status: true,
      expiresAt: true,
    },
  });

  if (
    !invitation ||
    invitation.role !== INVITATION_ROLE ||
    invitation.status !== "PENDING" ||
    invitation.expiresAt <= new Date()
  ) {
    throw invitationInvalid();
  }

  const email = invitation.email;
  let existingUser: {
    id: string;
    email: string;
    name: string;
    status: UserStatus;
    passwordHash: string;
  } | null = null;
  let passwordHash: string | undefined;

  if (input.mode === "existing") {
    existingUser = await prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        email: true,
        name: true,
        status: true,
        passwordHash: true,
      },
    });
    if (!existingUser) {
      throw new AppError(
        400,
        "INVITATION_ACCOUNT_NOT_FOUND",
        "No ResolveX account exists for this invitation email."
      );
    }
    if (existingUser.status !== "ACTIVE") {
      throw new AppError(403, "ACCOUNT_DEACTIVATED", "This account has been deactivated.");
    }
    const passwordOk = await verifyPassword(existingUser.passwordHash, input.password);
    if (!passwordOk) {
      throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password.");
    }
  } else {
    const existing = await prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });
    if (existing) {
      throw new AppError(
        409,
        "ACCOUNT_EXISTS",
        "An account already exists for this email. Sign in to accept the invitation."
      );
    }
    passwordHash = await hashPassword(input.password);
  }

  try {
    return await prisma.$transaction(async (tx) => {
      if (input.mode === "existing" && existingUser) {
        const existingMembership = await tx.membership.findUnique({
          where: {
            businessId_userId: {
              businessId: invitation.businessId,
              userId: existingUser.id,
            },
          },
          select: { id: true },
        });
        if (existingMembership) {
          throw new AppError(
            409,
            "MEMBER_ALREADY_EXISTS",
            "This user is already a member of the workspace."
          );
        }
      }

      const consumed = await tx.invitation.updateMany({
        where: {
          id: invitation.id,
          tokenHash,
          role: INVITATION_ROLE,
          status: "PENDING",
          expiresAt: { gt: new Date() },
        },
        data: {
          status: "ACCEPTED",
          acceptedAt: new Date(),
          pendingKey: null,
        },
      });

      if (consumed.count !== 1) {
        throw invitationInvalid();
      }

      let acceptedUser: {
        id: string;
        email: string;
        name: string;
        status: UserStatus;
      };

      if (input.mode === "existing") {
        const freshUser = await tx.user.findUnique({
          where: { id: existingUser!.id },
          select: {
            id: true,
            email: true,
            name: true,
            status: true,
            emailVerifiedEmail: true,
            emailVerifiedAt: true,
          },
        });
        if (!freshUser || freshUser.status !== "ACTIVE") {
          throw new AppError(403, "ACCOUNT_DEACTIVATED", "This account has been deactivated.");
        }
        acceptedUser = freshUser;

        // Phase 7A S3d (contract Rev 2.7 §14.2): successful invitation
        // acceptance proves mailbox possession — mark the email verified.
        // Only the accepting user is affected; unrelated users untouched.
        const verifiedEmail = normalizeEmailAddress(freshUser.email);
        const alreadyVerified =
          freshUser.emailVerifiedAt !== null &&
          normalizeEmailAddress(freshUser.emailVerifiedEmail ?? "") ===
            verifiedEmail;
        if (!alreadyVerified) {
          await tx.user.update({
            where: { id: freshUser.id },
            data: {
              emailVerifiedEmail: verifiedEmail,
              emailVerifiedAt: new Date(),
            },
          });
        }
      } else {
        acceptedUser = await tx.user.create({
          data: {
            email,
            name: input.name.trim(),
            passwordHash: passwordHash!,
            // Proven mailbox possession via the emailed invitation link.
            emailVerifiedEmail: normalizeEmailAddress(email),
            emailVerifiedAt: new Date(),
          },
          select: { id: true, email: true, name: true, status: true },
        });
      }

      const membership = await tx.membership.create({
        data: {
          businessId: invitation.businessId,
          userId: acceptedUser.id,
          role: INVITATION_ROLE,
          status: "ACTIVE",
        },
        select: { id: true, role: true },
      });

      const { token } = await createSessionRecord(tx, acceptedUser.id);

      await tx.auditLog.create({
        data: {
          businessId: invitation.businessId,
          actorUserId: acceptedUser.id,
          action: "INVITATION_ACCEPTED",
          targetType: "INVITATION",
          targetId: invitation.id,
          metadata: { membershipId: membership.id, role: INVITATION_ROLE },
        },
      });

      const activeMembership = await tx.membership.findFirst({
        where: { userId: acceptedUser.id, status: "ACTIVE" },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          role: true,
          business: { select: businessSelect },
        },
      });

      if (!activeMembership) {
        throw new AppError(500, "INTERNAL_ERROR", "Unable to establish workspace session.");
      }

      return {
        token,
        user: {
          id: acceptedUser.id,
          email: acceptedUser.email,
          name: acceptedUser.name,
        },
        business: activeMembership.business,
        membership: { id: activeMembership.id, role: activeMembership.role },
      };
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      const target = uniqueTarget(err);
      if (target.includes("email")) {
        throw new AppError(
          409,
          "ACCOUNT_EXISTS",
          "An account already exists for this email. Sign in to accept the invitation."
        );
      }
      throw new AppError(
        409,
        "MEMBER_ALREADY_EXISTS",
        "This user is already a member of the workspace."
      );
    }
    throw err;
  }
}
