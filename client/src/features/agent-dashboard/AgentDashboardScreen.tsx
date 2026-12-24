import { Inbox, Hourglass, AlertCircle } from "lucide-react";
import { DashboardLayout, agentUser } from "../../layouts/DashboardLayout";
import { Link } from "../../app/navigation";
const recentlyAssigned = [
  { reference: "RX-00248", subject: "Unable to access my order", customer: "Sarah Johnson", assigned: "Assigned 8 mins ago", priority: "Urgent", status: "Open" },
  { reference: "RX-00247", subject: "Refund request for cancelled order", customer: "Rahul Mehta", assigned: "Assigned 24 mins ago", priority: "High", status: "In Progress" },
];

const replies = [
  { initials: "ED", tone: "bg-pale-blue text-on-pale-blue", text: "Emily Davis replied on", ref: "RX-00246", when: "12 mins ago", quote: "I've attached two photos of the dented packaging and serial label." },
  { initials: "RM", tone: "bg-subtle text-on-subtle", text: "Rahul Mehta replied on", ref: "RX-00247", when: "41 mins ago", quote: "Order #NE-88412 was cancelled yesterday, checking on refund timing." },
];

const priorityBreakdown = [
  { label: "Urgent", dot: "bg-status-urgent", count: "2" },
  { label: "High", dot: "bg-status-waiting", count: "4" },
  { label: "Medium", dot: "bg-primary", count: "7" },
  { label: "Low", dot: "bg-secondary-text", count: "3" },
];

const priorityClasses: Record<string, string> = {
  Urgent: "bg-status-urgent-bg text-status-urgent-text",
  High: "bg-status-waiting-bg text-status-waiting-text",
  Medium: "bg-primary/10 text-primary",
  Low: "bg-subtle text-on-subtle",
};
const statusClasses: Record<string, string> = {
  Open: "bg-status-open-bg text-status-open-text",
  "In Progress": "bg-status-progress-bg text-status-progress-text",
  Waiting: "bg-status-waiting-bg text-status-waiting-text",
};

export default function AgentDashboardScreen() {
  return (
    <DashboardLayout
      title="Agent Dashboard"
      subtitle="My Queue"
      showSearch
      searchPlaceholder="Search my tickets..."
      user={agentUser}
      agentView
    >
      <div className="max-w-[1440px] w-full mx-auto flex flex-col gap-space-6">
        <section className="flex flex-col sm:flex-row sm:items-center justify-between gap-space-4">
          <div>
            <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-surface">Welcome back, Priya</h1>
            <p className="font-body text-body-md text-secondary-text">You have 16 assigned tickets in your queue, including 1 overdue item.</p>
          </div>
          <Link to="/tickets" className="inline-flex items-center gap-space-2 rounded bg-primary text-on-primary px-space-4 py-space-2 font-label text-label-lg hover:bg-primary-hover">
            <Inbox className="w-4 h-4" aria-hidden="true" />
            <span>Open assigned inbox</span>
          </Link>
        </section>

        <section className="grid grid-cols-1 sm:grid-cols-3 gap-space-4">
          <article className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-2">
            <div className="flex items-center justify-between">
              <span className="font-body text-body-medium text-secondary-text">Assigned open tickets</span>
              <span className="w-8 h-8 rounded bg-status-open-bg text-status-open-text flex items-center justify-center"><Inbox className="w-4 h-4" aria-hidden="true" /></span>
            </div>
            <div className="flex items-baseline justify-between">
              <span className="font-page text-page-heading text-on-card tabular-nums">10</span>
              <span className="font-support text-support-sm text-secondary-text">2 urgent priority</span>
            </div>
          </article>

          <article className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-2">
            <div className="flex items-center justify-between">
              <span className="font-body text-body-medium text-secondary-text">Waiting for customer</span>
              <span className="w-8 h-8 rounded bg-status-waiting-bg text-status-waiting-text flex items-center justify-center"><Hourglass className="w-4 h-4" aria-hidden="true" /></span>
            </div>
            <div className="flex items-baseline justify-between">
              <span className="font-page text-page-heading text-on-card tabular-nums">5</span>
              <span className="font-support text-support-sm text-secondary-text">Follow-up scheduled</span>
            </div>
          </article>

          <article className="rounded-md bg-card border border-status-urgent p-space-6 flex flex-col gap-space-2">
            <div className="flex items-center justify-between">
              <span className="font-body text-body-medium text-status-urgent-text">Overdue tickets</span>
              <span className="w-8 h-8 rounded bg-status-urgent-bg text-status-urgent-text flex items-center justify-center"><AlertCircle className="w-4 h-4" aria-hidden="true" /></span>
            </div>
            <div className="flex items-baseline justify-between">
              <span className="font-page text-page-heading text-status-urgent-text tabular-nums">1</span>
              <span className="font-support text-support-sm text-status-urgent-text">RX-00246 due 20m ago</span>
            </div>
          </article>
        </section>

        <section className="grid grid-cols-1 lg:grid-cols-12 gap-space-6">
          <div className="lg:col-span-8 flex flex-col gap-space-6">
            <div className="rounded-md bg-card border border-border overflow-hidden">
              <div className="px-space-6 py-space-4 border-b border-border flex items-center justify-between">
                <h2 className="font-card text-card-heading text-on-card">Recently assigned to you</h2>
                <Link to="/tickets" className="font-support text-support-md text-primary hover:underline">View all</Link>
              </div>
              <div className="divide-y divide-border">
                {recentlyAssigned.map((t) => (
                  <Link key={t.reference} to="/tickets/RX-00248" className="px-space-6 py-space-4 flex items-center justify-between gap-space-4 hover:bg-surface">
                    <div className="flex flex-col gap-space-1 min-w-0">
                      <div className="flex items-center gap-space-2">
                        <span className="font-body text-body-medium text-primary tabular-nums">{t.reference}</span>
                        <span className="font-body text-body-medium text-on-card truncate">{t.subject}</span>
                      </div>
                      <span className="font-support text-support-md text-secondary-text">{t.customer} · {t.assigned}</span>
                    </div>
                    <div className="flex items-center gap-space-2 shrink-0">
                      <span className={`rounded-full px-space-2 py-space-1 font-support text-support-sm ${priorityClasses[t.priority]}`}>{t.priority}</span>
                      <span className={`rounded-full px-space-2 py-space-1 font-support text-support-sm ${statusClasses[t.status]}`}>{t.status}</span>
                    </div>
                  </Link>
                ))}
              </div>
            </div>

            <div className="rounded-md bg-card border border-border overflow-hidden">
              <div className="px-space-6 py-space-4 border-b border-border">
                <h2 className="font-card text-card-heading text-on-card">Recent customer replies</h2>
              </div>
              <div className="divide-y divide-border">
                {replies.map((r) => (
                  <Link key={r.ref} to="/tickets/RX-00246" className="px-space-6 py-space-4 flex items-start gap-space-4 hover:bg-surface">
                    <div className={`w-9 h-9 rounded-full flex items-center justify-center font-support text-support-sm shrink-0 ${r.tone}`}>{r.initials}</div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-space-2">
                        <p className="font-body text-body-medium text-on-card">{r.text} <span className="text-primary tabular-nums">{r.ref}</span></p>
                        <span className="font-support text-support-sm text-secondary-text tabular-nums">{r.when}</span>
                      </div>
                      <p className="font-body text-body-md text-secondary-text truncate">&ldquo;{r.quote}&rdquo;</p>
                    </div>
                  </Link>
                ))}
              </div>
            </div>
          </div>

          <div className="lg:col-span-4 flex flex-col gap-space-6">
            <div className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4">
              <h2 className="font-card text-card-heading text-on-card">Priority breakdown</h2>
              <div className="flex flex-col gap-space-2">
                {priorityBreakdown.map((p) => (
                  <div key={p.label} className="flex items-center justify-between py-space-1">
                    <span className="inline-flex items-center gap-space-2 font-body text-body-md text-on-card"><span className={`w-2.5 h-2.5 rounded-full ${p.dot}`} />{p.label}</span>
                    <span className="font-body text-body-medium text-on-card tabular-nums">{p.count}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4">
              <h2 className="font-card text-card-heading text-on-card">Personal workload summary</h2>
              <div className="rounded bg-subtle p-space-4 flex flex-col gap-space-2">
                <div className="flex items-center justify-between">
                  <span className="font-support text-support-md text-on-subtle">Resolved this week</span>
                  <span className="font-card text-card-heading text-on-subtle tabular-nums">28</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="font-support text-support-md text-on-subtle">Avg. response time</span>
                  <span className="font-card text-card-heading text-status-resolved-text tabular-nums">14 mins</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="font-support text-support-md text-on-subtle">SLA compliance</span>
                  <span className="font-card text-card-heading text-status-resolved-text tabular-nums">97.4%</span>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </DashboardLayout>
  );
}
