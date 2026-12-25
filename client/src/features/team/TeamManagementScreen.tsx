import { useEffect, useState, type FormEvent } from "react";
import { Copy, X } from "lucide-react";
import { DashboardLayout } from "../../layouts/DashboardLayout";
import { Modal } from "../../components/ui/Modal";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/controls";
import { Avatar, EmptyState, ErrorState, LoadingState } from "../../components/ui/Feedback";
import { useAuth } from "../../app/providers/AuthProvider";
import { useNavigate } from "../../app/navigation";
import { teamService } from "../../services/team";
import { ApiError } from "../../services/api";
import type { MembershipStatus, TeamMember, TeamOverview } from "../../types/team";

const roleLabel: Record<TeamMember["role"], string> = {
  OWNER: "Owner",
  AGENT: "Support Agent",
};

const statusClasses: Record<MembershipStatus, string> = {
  ACTIVE: "bg-status-resolved-bg text-status-resolved-text",
  DEACTIVATED: "bg-subtle text-on-subtle",
};

const statusLabel: Record<MembershipStatus, string> = {
  ACTIVE: "Active",
  DEACTIVATED: "Deactivated",
};

type FetchState =
  | { kind: "loading" }
  | { kind: "error"; error: unknown }
  | { kind: "ready"; overview: TeamOverview };

type ConfirmAction =
  | { kind: "revoke"; invitationId: string; label: string }
  | { kind: "deactivate"; membershipId: string; label: string }
  | null;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

const initialsOf = (name: string) =>
  name
    .split(" ")
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

interface MutationError {
  message: string;
  /** True when the displayed overview may be stale and should be refreshed. */
  refresh: boolean;
}

function describeMutationError(err: unknown, validationMessage?: string): MutationError {
  if (err instanceof ApiError) {
    switch (err.code) {
      case "VALIDATION_ERROR":
        return { message: validationMessage ?? "Please check the details and try again.", refresh: false };
      case "INVITATION_PENDING_EXISTS":
        return { message: "A pending invitation already exists for this email. Resend or revoke it instead.", refresh: false };
      case "MEMBER_ALREADY_EXISTS":
        return { message: "This email already belongs to a member of the workspace.", refresh: false };
      case "USER_DEACTIVATED":
        return { message: "This account is deactivated and cannot be invited.", refresh: false };
      case "INVITATION_NOT_FOUND":
        return { message: "Invitation not found. The list has been refreshed.", refresh: true };
      case "INVITATION_NOT_PENDING":
        return { message: "Only pending invitations can be modified. The list has been refreshed.", refresh: true };
      case "INVITATION_EXPIRED":
        return { message: "This invitation has expired. Create a new invitation instead.", refresh: true };
      case "INVITATION_STATE_CONFLICT":
        return { message: "The invitation changed while updating. The list has been refreshed.", refresh: true };
      case "MEMBERSHIP_NOT_FOUND":
        return { message: "Member not found. The list has been refreshed.", refresh: true };
      case "OWNER_IMMUTABLE":
        return { message: "Owner memberships cannot be modified.", refresh: false };
      case "MEMBERSHIP_ALREADY_ACTIVE":
        return { message: "This member is already active. The list has been refreshed.", refresh: true };
      case "MEMBERSHIP_ALREADY_DEACTIVATED":
        return { message: "This member is already deactivated. The list has been refreshed.", refresh: true };
      case "MEMBERSHIP_STATE_CONFLICT":
        return { message: "The member status changed while updating. The list has been refreshed.", refresh: true };
      case "RATE_LIMITED":
        return { message: "Too many requests. Please wait a moment and try again.", refresh: false };
      case "FORBIDDEN":
      case "NO_MEMBERSHIP":
        return { message: "You don't have permission to manage this workspace's team.", refresh: false };
      default:
        break;
    }
    if (err.status >= 500) {
      return { message: "Something went wrong on our side. Please try again.", refresh: false };
    }
  }
  return { message: "We couldn't complete the action. Check your connection and try again.", refresh: false };
}

export default function TeamManagementScreen() {
  const { status, user, business, membership } = useAuth();
  const navigate = useNavigate();
  const isOwner = membership?.role === "OWNER";

  const [fetchState, setFetchState] = useState<FetchState>({ kind: "loading" });
  const [reloadKey, setReloadKey] = useState(0);

  const [inviteEmail, setInviteEmail] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [pendingKeys, setPendingKeys] = useState<Record<string, true>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmAction>(null);

  // Fail closed: any non-OWNER (AGENT, missing membership, stale role) leaves /team.
  useEffect(() => {
    if (status === "authed" && !isOwner) {
      navigate(membership?.role === "AGENT" ? "/agent-dashboard" : "/dashboard");
    }
  }, [status, isOwner, membership?.role, navigate]);

  useEffect(() => {
    if (status !== "authed" || !isOwner) return;
    let cancelled = false;
    teamService
      .getOverview()
      .then((overview) => {
        if (!cancelled) setFetchState({ kind: "ready", overview });
      })
      .catch((error: unknown) => {
        if (!cancelled) setFetchState({ kind: "error", error });
      });
    return () => {
      cancelled = true;
    };
  }, [status, isOwner, reloadKey]);

  const error = fetchState.kind === "error" ? fetchState.error : null;
  // A 403 means the session's role/membership went stale — redirect, don't render data.
  const forbidden = error instanceof ApiError && error.status === 403;
  useEffect(() => {
    if (forbidden) {
      navigate(membership?.role === "AGENT" ? "/agent-dashboard" : "/dashboard");
    }
  }, [forbidden, membership?.role, navigate]);

  if (status !== "authed" || !isOwner || forbidden) return null;

  const retry = () => {
    setFetchState({ kind: "loading" });
    setReloadKey((k) => k + 1);
  };

  const refreshOverview = () => setReloadKey((k) => k + 1);

  const isPending = (key: string) => pendingKeys[key] === true;

  const runAction = async (
    key: string,
    action: () => Promise<{ invitationUrl?: string } | { member: unknown } | { invitation: unknown } | void>,
    successMessage: string,
    validationMessage?: string
  ): Promise<boolean> => {
    if (isPending(key)) return false;
    setPendingKeys((p) => ({ ...p, [key]: true }));
    setActionError(null);
    setNotice(null);
    setInviteLink(null);
    setLinkCopied(false);
    try {
      const result = await action();
      const url =
        result && typeof result === "object" && "invitationUrl" in result
          ? result.invitationUrl
          : undefined;
      if (url) setInviteLink(url);
      setNotice(successMessage);
      refreshOverview();
      return true;
    } catch (err) {
      const described = describeMutationError(err, validationMessage);
      setActionError(described.message);
      if (described.refresh) refreshOverview();
      return false;
    } finally {
      setPendingKeys((p) => {
        const next = { ...p };
        delete next[key];
        return next;
      });
    }
  };

  const submitInvite = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const email = inviteEmail.trim();
    if (!email || email.length > 254 || !EMAIL_PATTERN.test(email)) {
      setEmailError("Enter a valid email address (maximum 254 characters).");
      return;
    }
    setEmailError(null);
    void runAction(
      "invite",
      () => teamService.createInvitation({ email }),
      "Invitation created.",
      "Enter a valid email address (maximum 254 characters)."
    ).then((ok) => {
      // Clear the field only after a successful submission.
      if (ok) setInviteEmail("");
    });
  };

  const copyInviteLink = async () => {
    if (!inviteLink) return;
    try {
      await navigator.clipboard.writeText(inviteLink);
      setLinkCopied(true);
    } catch {
      setActionError("Couldn't copy the link. Please copy it manually.");
    }
  };

  const confirmAction = () => {
    if (!confirm) return;
    if (confirm.kind === "revoke") {
      void runAction(
        `revoke:${confirm.invitationId}`,
        () => teamService.revokeInvitation(confirm.invitationId),
        "Invitation revoked."
      );
    } else {
      void runAction(
        `deactivate:${confirm.membershipId}`,
        () => teamService.deactivateMember(confirm.membershipId),
        "Member deactivated."
      );
    }
    setConfirm(null);
  };

  const overview = fetchState.kind === "ready" ? fetchState.overview : null;

  return (
    <DashboardLayout
      title="Team Management"
      showNotifications={false}
      user={{
        name: user?.name ?? "",
        initials: user ? initialsOf(user.name) : "",
        roleLabel: "Owner",
        workspace: business?.name ?? "",
      }}
    >
      <div className="max-w-[1440px] w-full mx-auto flex flex-col gap-space-6">
        <section>
          <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-surface">Support Team</h1>
          <p className="font-body text-body-md text-secondary-text">Manage owners, support agents, roles, and active workspace invitations.</p>
        </section>

        {notice && (
          <p role="status" className="rounded-md bg-status-resolved-bg px-space-4 py-space-2 font-body text-body-md text-status-resolved-text">
            {notice}
          </p>
        )}
        {actionError && (
          <p role="alert" className="rounded-md bg-status-urgent-bg px-space-4 py-space-2 font-body text-body-md text-status-urgent-text">
            {actionError}
          </p>
        )}

        {fetchState.kind === "loading" ? (
          <LoadingState label="Loading team…" />
        ) : fetchState.kind === "error" ? (
          <ErrorState
            message={
              error instanceof ApiError && error.status === 429
                ? "Too many requests. Please wait a moment and try again."
                : "We couldn't load your team. Please try again."
            }
            onRetry={retry}
          />
        ) : (
          <>
            <section className="rounded-md bg-card border border-border p-space-6">
              <h2 className="font-card text-card-heading text-on-card">Invite team member</h2>
              <p className="font-support text-support-sm text-secondary-text mt-1 mb-space-4">
                Send an email invitation to join this workspace as a Support Agent.
              </p>
              <form className="flex flex-col sm:flex-row sm:items-end gap-space-3" onSubmit={submitInvite} noValidate>
                <label className="flex flex-col gap-space-1 flex-1">
                  <span className="font-body text-body-medium text-on-card">Work email address</span>
                  <Input
                    type="email"
                    placeholder="agent@company.com"
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    maxLength={254}
                    required
                    aria-invalid={emailError ? true : undefined}
                  />
                </label>
                <Button type="submit" disabled={isPending("invite")}>
                  {isPending("invite") ? "Sending…" : "Send invitation"}
                </Button>
              </form>
              {emailError && (
                <p className="font-support text-support-sm text-status-urgent-text mt-space-2">{emailError}</p>
              )}
              {inviteLink && (
                <div className="mt-space-4 rounded-md border border-border bg-subtle/50 p-space-4 flex flex-col gap-space-2">
                  <div className="flex items-center justify-between gap-space-2">
                    <p className="font-body text-body-medium text-on-card">Invitation link</p>
                    <button
                      type="button"
                      onClick={() => {
                        setInviteLink(null);
                        setLinkCopied(false);
                      }}
                      aria-label="Dismiss invitation link"
                      className="p-1 rounded text-secondary-text hover:text-on-card hover:bg-subtle"
                    >
                      <X className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>
                  <div className="flex flex-col sm:flex-row gap-space-2">
                    <Input readOnly value={inviteLink} onFocus={(e) => e.currentTarget.select()} aria-label="Invitation link" />
                    <Button type="button" variant="secondary" onClick={copyInviteLink} className="shrink-0">
                      <Copy className="w-4 h-4" aria-hidden="true" />
                      {linkCopied ? "Copied!" : "Copy link"}
                    </Button>
                  </div>
                  <p className="font-support text-support-sm text-secondary-text">
                    Share this link with the invitee. It won't be shown again.
                  </p>
                </div>
              )}
            </section>

            <section className="rounded-md bg-card border border-border overflow-hidden overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead className="bg-subtle border-b border-border">
                  <tr>
                    {["Member", "Role", "Status", "Joined", "Actions"].map((h, i) => (
                      <th key={h} scope="col" className={`px-space-4 py-space-2 font-support text-support-sm text-on-subtle ${i >= 3 ? "text-right" : ""}`}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {overview && overview.members.length > 0 ? (
                    overview.members.map((m) => (
                      <tr key={m.membershipId}>
                        <td className="px-space-4 py-space-4">
                          <div className="flex items-center gap-space-2">
                            <Avatar initials={initialsOf(m.name)} className="w-8 h-8 bg-subtle text-on-subtle" />
                            <div>
                              <p className="font-body text-body-medium text-on-card">{m.name}</p>
                              <p className="font-support text-support-sm text-secondary-text">{m.email}</p>
                            </div>
                          </div>
                        </td>
                        <td className="px-space-4 py-space-4">
                          <span className={`rounded-full px-space-2 py-0.5 font-support text-support-sm ${m.role === "OWNER" ? "bg-pale-blue text-on-pale-blue" : "bg-subtle text-on-subtle"}`}>
                            {roleLabel[m.role]}
                          </span>
                        </td>
                        <td className="px-space-4 py-space-4">
                          <span className={`rounded-full px-space-2 py-0.5 font-support text-support-sm ${statusClasses[m.status]}`}>
                            {statusLabel[m.status]}
                          </span>
                        </td>
                        <td className="px-space-4 py-space-4 font-body text-body-medium text-right tabular-nums text-on-card">
                          {formatDate(m.createdAt)}
                        </td>
                        <td className="px-space-4 py-space-4 text-right">
                          {m.role === "OWNER" ? (
                            <span className="font-support text-support-sm text-secondary-text">—</span>
                          ) : m.status === "DEACTIVATED" ? (
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              disabled={isPending(`activate:${m.membershipId}`)}
                              onClick={() =>
                                void runAction(
                                  `activate:${m.membershipId}`,
                                  () => teamService.activateMember(m.membershipId),
                                  "Member activated."
                                )
                              }
                            >
                              {isPending(`activate:${m.membershipId}`) ? "Activating…" : "Activate"}
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              disabled={isPending(`deactivate:${m.membershipId}`)}
                              onClick={() => setConfirm({ kind: "deactivate", membershipId: m.membershipId, label: m.name })}
                            >
                              Deactivate
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={5}>
                        <EmptyState title="No team members" message="Members of this workspace will appear here." />
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </section>

            <section className="rounded-md bg-card border border-border p-space-6">
              <h2 className="font-card text-card-heading text-on-card mb-space-4">Pending Invitations</h2>
              {overview && overview.invitations.length > 0 ? (
                <ul className="flex flex-col divide-y divide-border">
                  {overview.invitations.map((inv) => (
                    <li key={inv.invitationId} className="flex flex-col sm:flex-row sm:items-center justify-between gap-space-2 py-space-3">
                      <div className="min-w-0">
                        <p className="font-body text-body-medium text-on-card truncate">{inv.email}</p>
                        <p className="font-support text-support-sm text-secondary-text">
                          Invited {formatDate(inv.createdAt)} · Expires {formatDate(inv.expiresAt)}
                        </p>
                      </div>
                      <div className="flex items-center gap-space-2 self-start sm:self-auto">
                        <span className="rounded-full px-space-2 py-0.5 font-support text-support-sm bg-subtle text-on-subtle">
                          {roleLabel[inv.role]}
                        </span>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={isPending(`resend:${inv.invitationId}`)}
                          onClick={() =>
                            void runAction(
                              `resend:${inv.invitationId}`,
                              () => teamService.resendInvitation(inv.invitationId),
                              "Invitation resent."
                            )
                          }
                        >
                          {isPending(`resend:${inv.invitationId}`) ? "Sending…" : "Resend"}
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          className="text-status-urgent-text border-status-urgent/40 hover:bg-status-urgent-bg"
                          disabled={isPending(`revoke:${inv.invitationId}`)}
                          onClick={() => setConfirm({ kind: "revoke", invitationId: inv.invitationId, label: inv.email })}
                        >
                          Revoke
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState title="No pending invitations" message="Invitations sent to join this workspace will appear here." />
              )}
            </section>
          </>
        )}
      </div>

      <Modal
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        title={confirm?.kind === "revoke" ? "Revoke invitation" : "Deactivate member"}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirm(null)}>Cancel</Button>
            <Button variant="danger" onClick={confirmAction}>
              {confirm?.kind === "revoke" ? "Revoke invitation" : "Deactivate"}
            </Button>
          </>
        }
      >
        {confirm?.kind === "revoke" ? (
          <p className="font-body text-body-md text-on-card">
            Revoke the pending invitation for <span className="font-medium">{confirm.label}</span>? The invitation link will stop working immediately.
          </p>
        ) : (
          <p className="font-body text-body-md text-on-card">
            Deactivate <span className="font-medium">{confirm?.label}</span>? They will lose access to this workspace. You can reactivate them later.
          </p>
        )}
      </Modal>
    </DashboardLayout>
  );
}
