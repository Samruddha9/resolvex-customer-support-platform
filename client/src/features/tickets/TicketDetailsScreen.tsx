import { useMemo, useState } from "react";
import { ArrowLeft, Lock, Paperclip, Send } from "lucide-react";
import { DashboardLayout, agentUser } from "../../layouts/DashboardLayout";
import { Link } from "../../app/navigation";
import { PriorityBadge, Badge, ticketStatusMeta } from "../../components/ui/Badge";
import type { TicketStatus, Priority } from "../../components/ui/Badge";
import { Select, Textarea } from "../../components/ui/controls";
import { sampleTickets } from "../../data/sample";
import type { ScreenProps } from "../../app/router";

type ComposerMode = "public" | "internal";

interface ThreadMessage {
  id: string;
  kind: "customer" | "agent" | "internal";
  author: string;
  role?: string;
  time: string;
  body: string;
  attachment?: string | null;
}

const statusOptions: { value: TicketStatus; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "in-progress", label: "In Progress" },
  { value: "waiting", label: "Waiting for Customer" },
  { value: "resolved", label: "Resolved" },
];
const priorityOptions: { value: Priority; label: string }[] = [
  { value: "urgent", label: "Urgent" },
  { value: "high", label: "High" },
  { value: "medium", label: "Medium" },
  { value: "low", label: "Low" },
];
const assigneeOptions = ["Priya Sharma", "Jordan Lee", "Alex Morgan", "Unassigned"];

const initialThread: ThreadMessage[] = [
  {
    id: "c1", kind: "customer", author: "Sarah Johnson", role: "Customer", time: "8:14 AM",
    body: "Hi Northstar team, I placed an order (#NE-88491) for a wireless studio headset this morning. When I click the confirmation link in my email, it says the order reference cannot be found. Can you confirm if my order went through?",
    attachment: "receipt_NE88491.pdf (214 KB)",
  },
  {
    id: "n1", kind: "internal", author: "Alex Morgan", time: "8:22 AM",
    body: "@Priya I checked Stripe and the payment settled at 8:09 AM. The fulfillment webhook delayed syncing #NE-88491 to the portal by 10 minutes—it's live now. Please confirm with Sarah.",
  },
  {
    id: "a1", kind: "agent", author: "Priya Sharma", role: "Support Agent · Public reply", time: "8:28 AM",
    body: "Hi Sarah, thanks for reaching out! Your order #NE-88491 is confirmed and paid. There was a brief sync delay with our tracking portal, which has now been resolved. Could you try refreshing your order link and let me know if it loads for you?",
  },
];

const activity = [
  { text: "Priya Sharma sent a public reply", time: "8:28 AM" },
  { text: "Alex Morgan added an internal note", time: "8:22 AM" },
  { text: "Priority set to Urgent · Assigned to Priya Sharma", time: "8:16 AM" },
  { text: "Ticket RX-00248 created by Sarah Johnson", time: "8:14 AM" },
];

export default function TicketDetailsScreen({ params }: ScreenProps) {
  const ticketId = params.ticketId ?? "RX-00248";
  const base = useMemo(
    () => sampleTickets.find((t) => t.reference === ticketId || t.id === ticketId) ?? sampleTickets[0],
    [ticketId]
  );

  const [status, setStatus] = useState<TicketStatus>(base.status);
  const [priority, setPriority] = useState<Priority>(base.priority);
  const [assignee, setAssignee] = useState(base.assignee ?? "Unassigned");
  const [thread, setThread] = useState<ThreadMessage[]>(initialThread);
  const [mode, setMode] = useState<ComposerMode>("public");
  const [draft, setDraft] = useState("");

  const pill = ticketStatusMeta[status];

  const send = () => {
    const body = draft.trim();
    if (!body) return;
    setThread((prev) => [
      ...prev,
      {
        id: `m-${prev.length}`,
        kind: mode === "public" ? "agent" : "internal",
        author: agentUser.name,
        role: mode === "public" ? "Support Agent · Public reply" : undefined,
        time: "Just now",
        body,
      },
    ]);
    setDraft("");
  };

  const header = (
    <header className="h-16 bg-card border-b border-border px-space-4 lg:px-space-8 flex items-center justify-between gap-space-4 sticky top-0 z-20">
      <div className="flex items-center gap-space-4 min-w-0">
        <Link to="/tickets" className="inline-flex items-center gap-space-1 rounded border border-border px-space-2 py-1 font-body text-body-medium text-on-card hover:bg-subtle shrink-0">
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          <span>Inbox</span>
        </Link>
        <div className="flex items-center gap-space-2 min-w-0">
          <span className="font-body text-body-medium text-primary tabular-nums shrink-0">{base.reference}</span>
          <span className="font-card text-card-heading text-on-card truncate">{base.subject}</span>
        </div>
      </div>
      <div className="flex items-center gap-space-2 shrink-0">
        <span className={`inline-flex items-center gap-1 rounded-full px-space-2 py-space-1 font-support text-support-sm ${pill.classes}`}>
          <span className={`w-1.5 h-1.5 rounded-full ${pill.dot}`} />{pill.label}
        </span>
        {status !== "resolved" && (
          <button
            type="button"
            onClick={() => setStatus("resolved")}
            className="rounded bg-status-resolved-bg border border-status-resolved text-status-resolved-text px-space-4 py-space-2 font-label text-label-lg hover:opacity-90"
          >
            Mark resolved
          </button>
        )}
      </div>
    </header>
  );

  return (
    <DashboardLayout user={{ ...agentUser, badgeLabel: "Owner" }} headerContent={header}>
      <div className="max-w-[1440px] w-full mx-auto grid grid-cols-1 lg:grid-cols-12 gap-space-6 items-start">
        <section className="lg:col-span-8 flex flex-col gap-space-6">
          <div className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-2">
            <div className="flex flex-wrap items-center justify-between gap-space-2">
              <div className="flex items-center gap-space-2">
                <span className="font-support text-support-sm text-secondary-text tabular-nums">{base.reference}</span>
                <PriorityBadge priority={priority} />
                <Badge tone="neutral">{base.category}</Badge>
              </div>
              <span className="font-support text-support-sm text-secondary-text tabular-nums">Created {base.createdAt}, 2026 at 8:14 AM</span>
            </div>
            <h1 className="font-section text-section-heading text-on-card">{base.subject}</h1>
            <p className="font-body text-body-md text-secondary-text">Reported by <span className="text-on-card font-medium">{base.customer}</span> ({base.email})</p>
          </div>

          <div className="flex flex-col gap-space-4">
            {thread.map((m) => {
              if (m.kind === "internal") {
                return (
                  <article key={m.id} className="rounded-md bg-note-bg border border-note-border p-space-6 flex flex-col gap-space-2">
                    <header className="flex items-center justify-between gap-space-2">
                      <div className="flex items-center gap-space-2">
                        <span className="inline-flex items-center gap-space-1 rounded-full bg-card border border-note-border px-space-2 py-0.5 font-support text-support-sm text-note-text">
                          <Lock className="w-3 h-3" aria-hidden="true" />
                          <span>Internal note · Private to team</span>
                        </span>
                        <span className="font-body text-body-medium text-note-text">{m.author}</span>
                      </div>
                      <span className="font-support text-support-sm text-note-text tabular-nums">{m.time}</span>
                    </header>
                    <p className="font-body text-body-md text-note-text max-w-prose">{m.body}</p>
                  </article>
                );
              }
              const isCustomer = m.kind === "customer";
              return (
                <article key={m.id} className={`rounded-md p-space-6 flex flex-col gap-space-4 ${isCustomer ? "bg-card border border-border" : "bg-pale-blue/35 border border-pale-blue"}`}>
                  <header className="flex items-center justify-between gap-space-2">
                    <div className="flex items-center gap-space-2">
                      <div className={`w-8 h-8 rounded-full flex items-center justify-center font-support text-support-sm ${isCustomer ? "bg-pale-blue text-on-pale-blue" : "bg-primary text-on-primary"}`}>
                        {m.author.split(" ").map((w) => w[0]).join("").slice(0, 2)}
                      </div>
                      <div>
                        <p className="font-body text-body-medium text-on-card">
                          {m.author} <span className={`font-support text-support-sm ml-space-1 ${isCustomer ? "text-secondary-text" : "text-primary"}`}>{m.role}</span>
                        </p>
                      </div>
                    </div>
                    <span className={`font-support text-support-sm tabular-nums ${isCustomer ? "text-secondary-text" : "text-on-pale-blue"}`}>{m.time}</span>
                  </header>
                  <p className="font-body text-body-md text-on-card max-w-prose text-pretty">{m.body}</p>
                  {m.attachment && (
                    <div className="flex items-center gap-space-2 pt-space-2 border-t border-border">
                      <span className="inline-flex items-center gap-space-2 rounded border border-border bg-surface px-space-2 py-1 font-support text-support-sm text-on-surface">
                        <Paperclip className="w-3.5 h-3.5 text-secondary-text" aria-hidden="true" />
                        <span>{m.attachment}</span>
                      </span>
                    </div>
                  )}
                </article>
              );
            })}
          </div>

          <div className="rounded-md bg-card border border-border overflow-hidden">
            <div className="px-space-4 py-space-2 bg-subtle border-b border-border flex items-center justify-between">
              <div className="flex items-center gap-space-2" role="tablist" aria-label="Composer type">
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "public"}
                  onClick={() => setMode("public")}
                  className={`rounded px-space-4 py-1.5 font-label text-label-lg ${mode === "public" ? "bg-card border border-border text-primary" : "text-on-subtle hover:bg-card"}`}
                >
                  Public reply
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "internal"}
                  onClick={() => setMode("internal")}
                  className={`inline-flex items-center gap-space-1 rounded px-space-4 py-1.5 font-body text-body-medium ${mode === "internal" ? "bg-card border border-border text-primary" : "text-on-subtle hover:bg-card"}`}
                >
                  <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Internal note</span>
                </button>
              </div>
              <Link to="/settings/canned-responses" className="font-support text-support-sm text-primary hover:underline">Insert canned response</Link>
            </div>
            <div className="p-space-4 flex flex-col gap-space-4">
              <Textarea
                rows={4}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={mode === "public" ? `Write a public reply to ${base.customer}...` : "Write an internal note for your team..."}
                aria-label={mode === "public" ? "Public reply" : "Internal note"}
              />
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  disabled
                  title="File attachments are coming soon"
                  className="inline-flex items-center gap-space-2 rounded border border-border bg-card px-space-4 py-space-2 font-body text-body-medium text-secondary-text cursor-not-allowed opacity-60"
                >
                  <Paperclip className="w-4 h-4" aria-hidden="true" />
                  <span>Attach file</span>
                  <span className="font-support text-support-sm">(soon)</span>
                </button>
                <button type="button" onClick={send} className="inline-flex items-center gap-space-2 rounded bg-primary text-on-primary px-space-4 py-space-2 font-label text-label-lg hover:bg-primary-hover">
                  <Send className="w-4 h-4" aria-hidden="true" />
                  <span>{mode === "public" ? "Send reply" : "Add note"}</span>
                </button>
              </div>
            </div>
          </div>
        </section>

        <aside className="lg:col-span-4 flex flex-col gap-space-6">
          <div className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4">
            <h2 className="font-card text-card-heading text-on-card">Ticket details</h2>
            <div className="flex flex-col gap-space-4">
              <label className="flex flex-col gap-space-1">
                <span className="font-support text-support-sm text-secondary-text">Status</span>
                <Select value={status} onChange={(e) => setStatus(e.target.value as TicketStatus)}>
                  {statusOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </Select>
              </label>
              <label className="flex flex-col gap-space-1">
                <span className="font-support text-support-sm text-secondary-text">Priority</span>
                <Select value={priority} onChange={(e) => setPriority(e.target.value as Priority)}>
                  {priorityOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </Select>
              </label>
              <label className="flex flex-col gap-space-1">
                <span className="font-support text-support-sm text-secondary-text">Assignee</span>
                <Select value={assignee} onChange={(e) => setAssignee(e.target.value)}>
                  {assigneeOptions.map((o) => <option key={o} value={o}>{o}</option>)}
                </Select>
              </label>
              <div className="flex items-center justify-between pt-space-2 border-t border-border">
                <span className="font-support text-support-sm text-secondary-text">Category</span>
                <span className="font-body text-body-medium text-on-card">{base.category}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="font-support text-support-sm text-secondary-text">Created date</span>
                <span className="font-body text-body-md text-on-card tabular-nums">{base.createdAt}, 2026</span>
              </div>
            </div>
          </div>

          <div className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4">
            <h2 className="font-card text-card-heading text-on-card">SLA status</h2>
            <div className="flex flex-col gap-space-2">
              <div className="flex items-center justify-between rounded bg-status-resolved-bg px-space-4 py-space-2">
                <span className="font-support text-support-sm text-status-resolved-text">First response</span>
                <span className="font-support text-support-sm text-status-resolved-text tabular-nums">Met (14m)</span>
              </div>
              <div className={`flex items-center justify-between rounded px-space-4 py-space-2 ${status === "resolved" ? "bg-status-resolved-bg" : "bg-status-waiting-bg"}`}>
                <span className={`font-support text-support-sm ${status === "resolved" ? "text-status-resolved-text" : "text-status-waiting-text"}`}>Resolution target</span>
                <span className={`font-support text-support-sm tabular-nums ${status === "resolved" ? "text-status-resolved-text" : "text-status-waiting-text"}`}>{status === "resolved" ? "Met" : "Due in 2h 15m"}</span>
              </div>
            </div>
          </div>

          <div className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4">
            <div className="flex items-center justify-between">
              <h2 className="font-card text-card-heading text-on-card">Customer</h2>
              <Link to="/customers" className="font-support text-support-sm text-primary hover:underline">View profile</Link>
            </div>
            <div className="flex items-center gap-space-4">
              <div className="w-10 h-10 rounded-full bg-pale-blue text-on-pale-blue flex items-center justify-center font-body text-body-medium">
                {base.customer.split(" ").map((w) => w[0]).join("")}
              </div>
              <div>
                <p className="font-body text-body-medium text-on-card">{base.customer}</p>
                <p className="font-support text-support-md text-secondary-text">{base.email}</p>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-space-2 pt-space-2 border-t border-border">
              <div>
                <span className="font-support text-support-sm text-secondary-text">Total tickets</span>
                <p className="font-card text-card-heading text-on-card tabular-nums">4</p>
              </div>
              <div>
                <span className="font-support text-support-sm text-secondary-text">Last interaction</span>
                <p className="font-body text-body-md text-on-card">Today</p>
              </div>
            </div>
          </div>

          <div className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4">
            <h2 className="font-card text-card-heading text-on-card">Activity history</h2>
            <ul className="flex flex-col gap-space-4 border-l border-border pl-space-4">
              {activity.map((a) => (
                <li key={a.time + a.text} className="flex flex-col gap-0.5">
                  <span className="font-support text-support-md text-on-card">{a.text}</span>
                  <span className="font-support text-support-sm text-secondary-text tabular-nums">{a.time}</span>
                </li>
              ))}
            </ul>
          </div>
        </aside>
      </div>
    </DashboardLayout>
  );
}
