import type { AuthSession, MembershipRole } from "./auth";

/** Membership lifecycle states returned by the team API. */
export type MembershipStatus = "ACTIVE" | "DEACTIVATED";

/** Invitation lifecycle states. The overview endpoint only returns non-expired PENDING invitations. */
export type InvitationStatus = "PENDING" | "ACCEPTED" | "REVOKED" | "EXPIRED";

/** Team member DTO from GET /api/v1/team and member mutation responses. */
export interface TeamMember {
  membershipId: string;
  userId: string;
  name: string;
  email: string;
  role: MembershipRole;
  status: MembershipStatus;
  /** ISO 8601 timestamp (JSON-serialized Date). */
  createdAt: string;
}

/** Invitation DTO. Internal fields (tokenHash, pendingKey) are never exposed. */
export interface TeamInvitation {
  invitationId: string;
  email: string;
  role: MembershipRole;
  status: InvitationStatus;
  /** ISO 8601 timestamp. */
  expiresAt: string;
  /** ISO 8601 timestamp. */
  createdAt: string;
}

/** GET /api/v1/team response. */
export interface TeamOverview {
  members: TeamMember[];
  invitations: TeamInvitation[];
}

/**
 * Active AGENT membership from GET /api/v1/team/agents.
 * Used for ticket assignee pickers; `membershipId` is the assigneeId value.
 */
export interface TeamAgent {
  membershipId: string;
  userId: string;
  name: string;
  email: string;
}

export interface CreateInvitationInput {
  email: string;
}

/**
 * Response for invitation creation and resend.
 * `invitationUrl` is present only outside production (development/test delivery).
 */
export interface InvitationMutationResponse {
  invitation: TeamInvitation;
  invitationUrl?: string;
}

/** POST /api/v1/team/invitations/:id/revoke response. */
export interface RevokeInvitationResponse {
  invitation: TeamInvitation;
}

/** Response for member activation and deactivation. */
export interface MemberMutationResponse {
  member: TeamMember;
}

/** POST /api/v1/team/invitations/accept — existing account with password proof. */
export interface AcceptInvitationExistingInput {
  mode: "existing";
  token: string;
  password: string;
}

/** POST /api/v1/team/invitations/accept — new account signup. */
export interface AcceptInvitationSignupInput {
  mode: "signup";
  token: string;
  name: string;
  password: string;
}

export type AcceptInvitationInput =
  | AcceptInvitationExistingInput
  | AcceptInvitationSignupInput;

/**
 * Successful acceptance returns the standard auth payload and sets the
 * session cookie — identical in shape to login/register responses.
 */
export type AcceptInvitationResponse = AuthSession;
