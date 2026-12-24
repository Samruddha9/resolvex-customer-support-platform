import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClockAlert,
  Inbox,
  Layers,
  Loader,
  Plus,
  PlusCircle,
  UserPlus,
} from "lucide-react";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { DashboardLayout } from "../../layouts/DashboardLayout";
import { Link } from "../../app/navigation";
import { PriorityBadge, StatusBadge } from "../../components/ui/Badge";
import { ticketTrendData, sampleTickets } from "../../data/sample";
const kpis = [
  { label: "Total Tickets", value: "248", hint: "+12% vs prior 30d", icon: Layers, iconClass: "bg-subtle text-primary-navy" },
  { label: "Open Tickets", value: "42", hint: "8 awaiting triage", icon: Inbox, iconClass: "bg-status-open-bg text-status-open-text" },
  { label: "In Progress", value: "19", hint: "Across 3 agents", icon: Loader, iconClass: "bg-status-progress-bg text-status-progress-text" },
  { label: "Resolved", value: "187", hint: "96.2% SLA met", icon: CheckCircle2, iconClass: "bg-status-resolved-bg text-status-resolved-text" },
];

const attentionCards = [
  {
    label: "Urgent tickets",
    value: "3",
    hint: "Review now",
    icon: AlertTriangle,
    className: "border-status-urgent bg-status-urgent-bg",
    textClass: "text-status-urgent-text",
  },
  {
    label: "Overdue tickets",
    value: "2",
    hint: "Past SLA target",
    icon: ClockAlert,
    className: "border-status-waiting bg-status-waiting-bg",
    textClass: "text-status-waiting-text",
  },
  {
    label: "Unassigned",
    value: "4",
    hint: "Assign agents",
    icon: UserPlus,
    className: "border-primary bg-pale-blue",
    textClass: "text-on-pale-blue",
  },
];

const workload = [
  { initials: "PS", name: "Priya Sharma", open: 16, pct: 72, bar: "bg-primary" },
  { initials: "JL", name: "Jordan Lee", open: 14, pct: 62, bar: "bg-status-progress" },
  { initials: "AM", name: "Alex Morgan", open: 8, pct: 36, bar: "bg-primary-navy" },
];

const quickActions = [
  { label: "Create new ticket", to: "/tickets/new", icon: PlusCircle },
  { label: "Invite support agent", to: "/team", icon: UserPlus },
  { label: "View unassigned tickets", to: "/tickets", icon: Inbox },
];


export default function BusinessDashboardScreen() {
  return (
    <DashboardLayout title="Business Dashboard" subtitle="Northstar Electronics" showSearch>
      <div className="max-w-[1440px] w-full mx-auto flex flex-col gap-space-6">
        {/* Welcome header */}
        <section className="flex flex-col sm:flex-row sm:items-center justify-between gap-space-4">
          <div>
            <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-surface">Good morning, Alex</h1>
            <p className="font-body text-body-md text-secondary-text">Here is your live support operations summary for Northstar Electronics.</p>
          </div>
          <div className="flex flex-wrap items-center gap-space-2">
            <div className="inline-flex items-center gap-space-2 rounded border border-border bg-card px-space-4 py-space-2 font-body text-body-medium text-on-card">
              <Calendar className="w-4 h-4 text-secondary-text" aria-hidden="true" />
              <span>Last 30 days</span>
              <ChevronDown className="w-4 h-4 text-secondary-text" aria-hidden="true" />
            </div>
            <Link to="/tickets/new" className="inline-flex items-center gap-space-2 rounded bg-primary text-on-primary px-space-4 py-space-2 font-label text-label-lg hover:bg-primary-hover">
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>Create ticket</span>
            </Link>
          </div>
        </section>

        {/* KPI cards */}
        <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-space-4" aria-label="Key performance indicators">
          {kpis.map((k) => (
            <article key={k.label} className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-2">
              <div className="flex items-center justify-between">
                <span className="font-body text-body-medium text-secondary-text">{k.label}</span>
                <span className={`w-8 h-8 rounded flex items-center justify-center ${k.iconClass}`}>
                  <k.icon className="w-4 h-4" aria-hidden="true" />
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-space-2">
                <span className="font-page text-page-heading text-on-card tabular-nums">{k.value}</span>
                <span className={`font-support text-support-sm ${k.label === "Resolved" ? "text-status-resolved-text" : k.label === "Total Tickets" ? "text-status-resolved-text" : "text-secondary-text"}`}>{k.hint}</span>
              </div>
            </article>
          ))}
        </section>

        {/* Attention + performance */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-space-6">
          <div className="lg:col-span-7 rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-card text-card-heading text-on-card">Needs immediate attention</h2>
                <p className="font-support text-support-md text-secondary-text">Actionable queues that impact customer SLA commitments</p>
              </div>
              <Link to="/tickets" className="font-label text-label-lg text-primary hover:underline">Open inbox</Link>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-space-4">
              {attentionCards.map((a) => (
                <Link key={a.label} to="/tickets" className={`rounded border p-space-4 flex flex-col gap-space-1 hover:opacity-95 ${a.className}`}>
                  <div className="flex items-center justify-between">
                    <span className={`font-support text-support-sm ${a.textClass}`}>{a.label}</span>
                    <a.icon className={`w-4 h-4 ${a.textClass}`} aria-hidden="true" />
                  </div>
                  <span className={`font-section text-section-heading tabular-nums ${a.textClass}`}>{a.value}</span>
                  <span className={`font-support text-support-sm ${a.textClass}`}>{a.hint}</span>
                </Link>
              ))}
            </div>
          </div>

          <div className="lg:col-span-5 rounded-md bg-card border border-border p-space-6 flex flex-col justify-between gap-space-4">
            <div>
              <h2 className="font-card text-card-heading text-on-card">Support performance</h2>
              <p className="font-support text-support-md text-secondary-text">Response &amp; resolution speed against SLA targets</p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-space-4">
              <div className="rounded bg-subtle p-space-4 flex flex-col gap-space-1">
                <span className="font-support text-support-sm text-on-subtle">Avg. first response</span>
                <span className="font-page text-page-heading text-on-subtle tabular-nums">18m</span>
                <span className="font-support text-support-sm text-status-resolved-text">Target: under 30m</span>
              </div>
              <div className="rounded bg-subtle p-space-4 flex flex-col gap-space-1">
                <span className="font-support text-support-sm text-on-subtle">Avg. resolution time</span>
                <span className="font-page text-page-heading text-on-subtle tabular-nums">4h 12m</span>
                <span className="font-support text-support-sm text-status-resolved-text">Target: under 8h</span>
              </div>
            </div>
          </div>
        </section>

        {/* Chart + workload */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-space-6">
          <div className="lg:col-span-8 rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-space-2">
              <div>
                <h2 className="font-card text-card-heading text-on-card">Ticket volume: Created vs. Resolved</h2>
                <p className="font-support text-support-md text-secondary-text">Daily comparison over the past 14 days</p>
              </div>
              <div className="flex items-center gap-space-4 font-support text-support-sm text-on-card">
                <span className="inline-flex items-center gap-space-1"><span className="w-2.5 h-2.5 rounded-full bg-primary" />Created</span>
                <span className="inline-flex items-center gap-space-1"><span className="w-2.5 h-2.5 rounded-full bg-status-resolved" />Resolved</span>
              </div>
            </div>
            <div className="w-full h-64" role="img" aria-label="Line chart comparing tickets created versus resolved">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={ticketTrendData} margin={{ top: 8, right: 16, left: -16, bottom: 0 }}>
                  <CartesianGrid stroke="#E2E8F0" vertical={false} />
                  <XAxis dataKey="day" tick={{ fontSize: 12, fill: "#64748B" }} axisLine={{ stroke: "#E2E8F0" }} tickLine={false} />
                  <YAxis tick={{ fontSize: 12, fill: "#64748B" }} axisLine={false} tickLine={false} allowDecimals={false} />
                  <Tooltip />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Line type="monotone" dataKey="created" name="Created" stroke="#2563EB" strokeWidth={2.5} dot={false} />
                  <Line type="monotone" dataKey="resolved" name="Resolved" stroke="#16A34A" strokeWidth={2.5} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="lg:col-span-4 flex flex-col gap-space-6">
            <div className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4">
              <div className="flex items-center justify-between">
                <h2 className="font-card text-card-heading text-on-card">Team workload</h2>
                <Link to="/team" className="font-support text-support-sm text-primary hover:underline">Manage team</Link>
              </div>
              <div className="flex flex-col gap-space-4">
                {workload.map((w) => (
                  <div key={w.name} className="flex flex-col gap-space-1">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-space-2">
                        <span className="w-7 h-7 rounded-full bg-pale-blue text-on-pale-blue flex items-center justify-center font-support text-support-sm">{w.initials}</span>
                        <span className="font-body text-body-medium text-on-card">{w.name}</span>
                      </div>
                      <span className="font-support text-support-sm text-secondary-text tabular-nums">{w.open} open</span>
                    </div>
                    <div className="w-full h-2 rounded-full bg-subtle overflow-hidden">
                      <div className={`h-full rounded-full ${w.bar}`} style={{ width: `${w.pct}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4">
              <h2 className="font-card text-card-heading text-on-card">Quick actions</h2>
              <div className="flex flex-col gap-space-2">
                {quickActions.map((a) => (
                  <Link key={a.label} to={a.to} className="flex items-center justify-between rounded border border-border px-space-4 py-space-2 hover:bg-subtle">
                    <span className="flex items-center gap-space-2 font-body text-body-medium text-on-card">
                      <a.icon className="w-4 h-4 text-primary" aria-hidden="true" />
                      {a.label}
                    </span>
                    <ChevronRight className="w-4 h-4 text-secondary-text" aria-hidden="true" />
                  </Link>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Recent activity table */}
        <section className="rounded-md bg-card border border-border overflow-hidden">
          <div className="px-space-6 py-space-4 border-b border-border flex items-center justify-between">
            <div>
              <h2 className="font-card text-card-heading text-on-card">Recent ticket activity</h2>
              <p className="font-support text-support-md text-secondary-text">Latest customer issues across your workspace</p>
            </div>
            <Link to="/tickets" className="font-label text-label-lg text-primary hover:underline">View all tickets</Link>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead className="bg-subtle border-b border-border">
                <tr>
                  <th scope="col" className="px-space-6 py-space-2 font-support text-support-sm text-on-subtle">Reference</th>
                  <th scope="col" className="px-space-6 py-space-2 font-support text-support-sm text-on-subtle">Subject</th>
                  <th scope="col" className="px-space-6 py-space-2 font-support text-support-sm text-on-subtle">Customer</th>
                  <th scope="col" className="px-space-6 py-space-2 font-support text-support-sm text-on-subtle">Priority</th>
                  <th scope="col" className="px-space-6 py-space-2 font-support text-support-sm text-on-subtle">Status</th>
                  <th scope="col" className="px-space-6 py-space-2 font-support text-support-sm text-on-subtle">Last updated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {sampleTickets.slice(0, 4).map((t) => (
                  <tr key={t.id} className="hover:bg-surface">
                    <td className="px-space-6 py-space-4 font-body text-body-medium text-primary tabular-nums">
                      <Link to={`/tickets/${t.reference}`} className="hover:underline">{t.reference}</Link>
                    </td>
                    <td className="px-space-6 py-space-4 font-body text-body-medium text-on-card">{t.subject}</td>
                    <td className="px-space-6 py-space-4 font-body text-body-md text-on-card">{t.customer}</td>
                    <td className="px-space-6 py-space-4"><PriorityBadge priority={t.priority} /></td>
                    <td className="px-space-6 py-space-4"><StatusBadge status={t.status} /></td>
                    <td className="px-space-6 py-space-4 font-support text-support-md text-secondary-text tabular-nums">{t.updatedAt}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </DashboardLayout>
  );
}
