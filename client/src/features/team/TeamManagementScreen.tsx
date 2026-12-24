import { useState, type FormEvent } from "react";
import { UserPlus } from "lucide-react";
import { DashboardLayout } from "../../layouts/DashboardLayout";
import { Modal } from "../../components/ui/Modal";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/controls";
import { sampleAgents, type SampleAgent } from "../../data/sample";
const avatarTone: Record<string, string> = {
  "Alex Morgan": "bg-primary-navy text-on-primary-navy",
  "Priya Sharma": "bg-pale-blue text-on-pale-blue",
  "Jordan Lee": "bg-status-progress-bg text-status-progress-text",
  "Nadia Khan": "bg-subtle text-on-subtle",
};

const statusClasses: Record<SampleAgent["status"], string> = {
  Active: "bg-status-resolved-bg text-status-resolved-text",
  "Invite pending": "bg-status-waiting-bg text-status-waiting-text",
  Deactivated: "bg-subtle text-on-subtle",
};

type ConfirmAction = { kind: "resend" | "deactivate"; member: SampleAgent } | null;

export default function TeamManagementScreen() {
  const [members, setMembers] = useState<SampleAgent[]>(sampleAgents);
  const [role, setRole] = useState<"agent" | "owner">("agent");
  const [sent, setSent] = useState(false);
  const [resentId, setResentId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmAction>(null);

  const focusInviteForm = () => {
    const input = document.getElementById("invite-email");
    input?.scrollIntoView({ behavior: "smooth", block: "center" });
    input?.focus();
  };

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSent(true);
    window.setTimeout(() => setSent(false), 2500);
    e.currentTarget.reset();
  };

  const confirmAction = () => {
    if (!confirm) return;
    if (confirm.kind === "deactivate") {
      setMembers((prev) => prev.map((m) => (m.id === confirm.member.id ? { ...m, status: "Deactivated" as const } : m)));
    } else {
      setResentId(confirm.member.id);
      window.setTimeout(() => setResentId((cur) => (cur === confirm.member.id ? null : cur)), 2500);
    }
    setConfirm(null);
  };

  return (
    <DashboardLayout title="Team Management" showNotifications={false}>
      <div className="max-w-[1440px] w-full mx-auto flex flex-col gap-space-6">
        <section className="flex flex-col sm:flex-row sm:items-center justify-between gap-space-4">
          <div>
            <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-surface">Support Team</h1>
            <p className="font-body text-body-md text-secondary-text">Manage owners, support agents, roles, and active workspace invitations.</p>
          </div>
          <button type="button" onClick={focusInviteForm} className="inline-flex items-center justify-center gap-space-2 rounded bg-primary text-on-primary px-space-4 py-space-2 font-label text-label-lg hover:bg-primary-hover">
            <UserPlus className="w-4 h-4" aria-hidden="true" />
            <span>Invite agent</span>
          </button>
        </section>

        <section className="grid grid-cols-1 lg:grid-cols-12 gap-space-6 items-start">
          <div className="lg:col-span-8 rounded-md bg-card border border-border overflow-hidden overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead className="bg-subtle border-b border-border">
                <tr>
                  {["Member", "Role", "Status", "Assigned", "Action"].map((h, i) => (
                    <th key={h} scope="col" className={`px-space-4 py-space-2 font-support text-support-sm text-on-subtle ${i >= 3 ? "text-right" : ""}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {members.map((m) => {
                  const initials = m.name.split(" ").map((w) => w[0]).join("");
                  return (
                    <tr key={m.id}>
                      <td className="px-space-4 py-space-4">
                        <div className="flex items-center gap-space-2">
                          <span className={`w-8 h-8 rounded-full flex items-center justify-center font-support text-support-sm ${avatarTone[m.name] ?? "bg-subtle text-on-subtle"}`}>{initials}</span>
                          <div>
                            <p className="font-body text-body-medium text-on-card">{m.name}</p>
                            <p className="font-support text-support-sm text-secondary-text">{m.email}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-space-4 py-space-4">
                        <span className={`rounded-full px-space-2 py-0.5 font-support text-support-sm ${m.role === "Owner" ? "bg-pale-blue text-on-pale-blue" : "bg-subtle text-on-subtle"}`}>
                          {m.role === "Owner" ? "Owner" : "Support Agent"}
                        </span>
                      </td>
                      <td className="px-space-4 py-space-4">
                        <span className={`rounded-full px-space-2 py-0.5 font-support text-support-sm ${statusClasses[m.status]}`}>{m.status === "Invite pending" ? "Invite pending" : m.status}</span>
                      </td>
                      <td className={`px-space-4 py-space-4 font-body text-body-medium text-right tabular-nums ${m.assigned === 0 ? "text-secondary-text" : "text-on-card"}`}>{m.assigned}</td>
                      <td className="px-space-4 py-space-4 text-right">
                        {m.role === "Owner" ? (
                          <span className="font-support text-support-sm text-secondary-text">Primary owner</span>
                        ) : m.status === "Invite pending" ? (
                          <button
                            type="button"
                            onClick={() => setConfirm({ kind: "resend", member: m })}
                            className="rounded border border-border px-space-2 py-1 font-support text-support-sm text-primary hover:bg-subtle"
                          >
                            {resentId === m.id ? "Sent" : "Resend"}
                          </button>
                        ) : m.status === "Deactivated" ? (
                          <span className="font-support text-support-sm text-secondary-text">Deactivated</span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirm({ kind: "deactivate", member: m })}
                            className="rounded border border-border px-space-2 py-1 font-support text-support-sm text-on-card hover:bg-subtle"
                          >
                            Deactivate
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <aside className="lg:col-span-4 rounded-lg bg-card border border-border p-space-6 flex flex-col gap-space-4">
            <div className="flex items-center justify-between">
              <h2 className="font-card text-card-heading text-on-card">Invite team member</h2>
              <span className="font-support text-support-sm text-secondary-text">Email invitation</span>
            </div>
            <form className="flex flex-col gap-space-4" onSubmit={submit}>
              <label className="flex flex-col gap-space-1">
                <span className="font-body text-body-medium text-on-card">Work email address</span>
                <Input id="invite-email" type="email" placeholder="agent@northstarelectronics.com" required />
              </label>

              <div className="flex flex-col gap-space-2" role="radiogroup" aria-label="Role permissions">
                <span className="font-body text-body-medium text-on-card">Role permissions</span>
                <label className={`rounded border p-space-4 flex items-start gap-space-2 cursor-pointer ${role === "agent" ? "border-primary bg-pale-blue/30" : "border-border bg-card"}`}>
                  <input type="radio" name="role" checked={role === "agent"} onChange={() => setRole("agent")} className="mt-1 text-primary focus:ring-primary" />
                  <div>
                    <p className="font-body text-body-medium text-on-card">Support Agent</p>
                    <p className="font-support text-support-sm text-on-card">Can view assigned tickets, reply to customers, and add internal notes. No billing or SLA settings.</p>
                  </div>
                </label>
                <label className={`rounded border p-space-4 flex items-start gap-space-2 cursor-pointer ${role === "owner" ? "border-primary bg-pale-blue/30" : "border-border bg-card"}`}>
                  <input type="radio" name="role" checked={role === "owner"} onChange={() => setRole("owner")} className="mt-1 text-primary focus:ring-primary" />
                  <div>
                    <p className="font-body text-body-medium text-on-card">Workspace Owner / Admin</p>
                    <p className="font-support text-support-sm text-secondary-text">Full access to team, reports, SLA rules, and workspace settings.</p>
                  </div>
                </label>
              </div>

              <button type="submit" className="w-full rounded bg-primary text-on-primary px-space-4 py-space-2 font-label text-label-lg hover:bg-primary-hover">
                {sent ? "Invitation sent" : "Send invitation"}
              </button>
            </form>
          </aside>
        </section>
      </div>

      <Modal
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        title={confirm?.kind === "resend" ? "Resend invitation" : "Deactivate member"}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirm(null)}>Cancel</Button>
            <Button variant={confirm?.kind === "deactivate" ? "danger" : "primary"} onClick={confirmAction}>
              {confirm?.kind === "resend" ? "Resend invitation" : "Deactivate"}
            </Button>
          </>
        }
      >
        {confirm?.kind === "resend" ? (
          <p className="font-body text-body-md text-on-card">
            Resend the workspace invitation to <span className="font-medium">{confirm.member.email}</span>? This is a frontend demo — no email will actually be sent.
          </p>
        ) : (
          <p className="font-body text-body-md text-on-card">
            Deactivate <span className="font-medium">{confirm?.member.name}</span>? They will lose access to this workspace. This change is local to this demo session.
          </p>
        )}
      </Modal>
    </DashboardLayout>
  );
}
