import { apiFetch } from "./api";
import type {
  AcceptInvitationInput,
  AcceptInvitationResponse,
  CreateInvitationInput,
  InvitationMutationResponse,
  MemberMutationResponse,
  RevokeInvitationResponse,
  TeamAgent,
  TeamOverview,
} from "../types/team";

/**
 * Team Management API service (Phase 4A backend contract).
 * Owner-only endpoints rely on the session cookie sent via credentials: "include".
 * Invitation acceptance is public — the backend sets the session cookie on success.
 */
export const teamService = {
  getOverview(): Promise<TeamOverview> {
    return apiFetch<TeamOverview>("/team");
  },

  /** Active AGENT memberships of the current workspace (OWNER and AGENT). */
  listAgents(): Promise<{ agents: TeamAgent[] }> {
    return apiFetch<{ agents: TeamAgent[] }>("/team/agents");
  },

  createInvitation(input: CreateInvitationInput): Promise<InvitationMutationResponse> {
    return apiFetch<InvitationMutationResponse>("/team/invitations", { body: input });
  },

  resendInvitation(invitationId: string): Promise<InvitationMutationResponse> {
    return apiFetch<InvitationMutationResponse>(
      `/team/invitations/${encodeURIComponent(invitationId)}/resend`,
      { method: "POST" }
    );
  },

  revokeInvitation(invitationId: string): Promise<RevokeInvitationResponse> {
    return apiFetch<RevokeInvitationResponse>(
      `/team/invitations/${encodeURIComponent(invitationId)}/revoke`,
      { method: "POST" }
    );
  },

  activateMember(membershipId: string): Promise<MemberMutationResponse> {
    return apiFetch<MemberMutationResponse>(
      `/team/members/${encodeURIComponent(membershipId)}/activate`,
      { method: "POST" }
    );
  },

  deactivateMember(membershipId: string): Promise<MemberMutationResponse> {
    return apiFetch<MemberMutationResponse>(
      `/team/members/${encodeURIComponent(membershipId)}/deactivate`,
      { method: "POST" }
    );
  },

  acceptInvitation(input: AcceptInvitationInput): Promise<AcceptInvitationResponse> {
    return apiFetch<AcceptInvitationResponse>("/team/invitations/accept", { body: input });
  },
};
