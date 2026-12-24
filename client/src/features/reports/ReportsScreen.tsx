import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { DashboardLayout } from "../../layouts/DashboardLayout";
import { Select } from "../../components/ui/controls";
import { priorityVolumeData, statusDistributionData, weeklyTrendData } from "../../data/sample";
const kpis = [
  { label: "Total ticket volume", value: "248", hint: "+12.4% vs prior period", valueClass: "text-on-card" },
  { label: "Avg. first-response time", value: "18m", hint: "4m faster than target", valueClass: "text-on-card" },
  { label: "Avg. resolution time", value: "4h 12m", hint: "-18% vs prior period", valueClass: "text-on-card" },
  { label: "SLA compliance", value: "96.2%", hint: "238 of 248 within SLA", valueClass: "text-status-resolved-text" },
];

const agentPerformance = [
  { agent: "Priya Sharma", resolved: 84, firstResponse: "14m", sla: "97.4%" },
  { agent: "Jordan Lee", resolved: 68, firstResponse: "19m", sla: "95.6%" },
  { agent: "Alex Morgan", resolved: 35, firstResponse: "22m", sla: "94.8%" },
];

export default function ReportsScreen() {
  return (
    <DashboardLayout title="Reports & Analytics" showNotifications={false}>
      <div className="max-w-[1440px] w-full mx-auto flex flex-col gap-space-6">
        <section className="flex flex-col sm:flex-row sm:items-center justify-between gap-space-4">
          <div>
            <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-surface">Support Performance Reports</h1>
            <p className="font-body text-body-md text-secondary-text">Analyze ticket volume, SLA compliance, and agent resolution efficiency.</p>
          </div>
          <Select aria-label="Date range" defaultValue="30" className="sm:w-64">
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days (Nov 21 – Dec 20)</option>
            <option value="90">Last 90 days</option>
          </Select>
        </section>

        <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-space-4">
          {kpis.map((k) => (
            <article key={k.label} className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-1">
              <span className="font-body text-body-medium text-secondary-text">{k.label}</span>
              <span className={`font-page text-page-heading tabular-nums ${k.valueClass}`}>{k.value}</span>
              <span className="font-support text-support-sm text-status-resolved-text">{k.hint}</span>
            </article>
          ))}
        </section>

        <section className="grid grid-cols-1 lg:grid-cols-12 gap-space-6">
          <div className="lg:col-span-8 rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-card text-card-heading text-on-card">Ticket creation vs. resolution trends</h2>
                <p className="font-support text-support-md text-secondary-text">Weekly totals over the past 4 weeks</p>
              </div>
              <div className="flex items-center gap-space-4 font-support text-support-sm text-on-card">
                <span className="inline-flex items-center gap-space-1"><span className="w-2.5 h-2.5 rounded-full bg-primary" />Created</span>
                <span className="inline-flex items-center gap-space-1"><span className="w-2.5 h-2.5 rounded-full bg-status-resolved" />Resolved</span>
              </div>
            </div>
            <div className="w-full h-48" role="img" aria-label="Line chart of weekly ticket creation versus resolution">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={weeklyTrendData} margin={{ top: 8, right: 16, left: -16, bottom: 0 }}>
                  <CartesianGrid stroke="#E2E8F0" vertical={false} />
                  <XAxis dataKey="week" tick={{ fontSize: 11, fill: "#64748B" }} axisLine={{ stroke: "#E2E8F0" }} tickLine={false} />
                  <YAxis tick={{ fontSize: 11, fill: "#64748B" }} axisLine={false} tickLine={false} />
                  <Tooltip />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Line type="monotone" dataKey="created" name="Created" stroke="#2563EB" strokeWidth={2.5} dot={false} />
                  <Line type="monotone" dataKey="resolved" name="Resolved" stroke="#16A34A" strokeWidth={2.5} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="lg:col-span-4 rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4">
            <h2 className="font-card text-card-heading text-on-card">Tickets by status</h2>
            <div className="flex items-center justify-center py-space-2">
              <div className="relative w-36 h-36" role="img" aria-label="Donut chart of tickets by status">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={statusDistributionData}
                      dataKey="value"
                      nameKey="name"
                      innerRadius="62%"
                      outerRadius="88%"
                      strokeWidth={0}
                      startAngle={90}
                      endAngle={-270}
                    >
                      {statusDistributionData.map((d) => (
                        <Cell key={d.name} fill={d.color} />
                      ))}
                    </Pie>
                    <Tooltip />
                  </PieChart>
                </ResponsiveContainer>
                <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                  <span className="font-page text-page-heading text-on-card tabular-nums">248</span>
                  <span className="font-support text-support-sm text-secondary-text">Total</span>
                </div>
              </div>
            </div>
            <div className="flex flex-col gap-space-2 font-support text-support-md">
              <div className="flex items-center justify-between"><span className="inline-flex items-center gap-space-2"><span className="w-2.5 h-2.5 rounded-full bg-status-resolved" />Resolved</span><span className="tabular-nums font-medium">187 (75%)</span></div>
              <div className="flex items-center justify-between"><span className="inline-flex items-center gap-space-2"><span className="w-2.5 h-2.5 rounded-full bg-status-open" />Open</span><span className="tabular-nums font-medium">42 (17%)</span></div>
              <div className="flex items-center justify-between"><span className="inline-flex items-center gap-space-2"><span className="w-2.5 h-2.5 rounded-full bg-status-progress" />In Progress</span><span className="tabular-nums font-medium">19 (8%)</span></div>
            </div>
          </div>
        </section>

        <section className="grid grid-cols-1 lg:grid-cols-12 gap-space-6">
          <div className="lg:col-span-5 rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4">
            <h2 className="font-card text-card-heading text-on-card">Tickets by priority</h2>
            <div className="h-52 pt-space-2" role="img" aria-label="Bar chart of ticket volume by priority">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={priorityVolumeData} layout="vertical" margin={{ top: 0, right: 16, left: 8, bottom: 0 }}>
                  <CartesianGrid stroke="#E2E8F0" horizontal={false} />
                  <XAxis type="number" tick={{ fontSize: 11, fill: "#64748B" }} axisLine={false} tickLine={false} />
                  <YAxis type="category" dataKey="name" tick={{ fontSize: 12, fill: "#0F172A" }} axisLine={false} tickLine={false} width={64} />
                  <Tooltip cursor={{ fill: "#F1F5F9" }} />
                  <Bar dataKey="value" radius={[0, 4, 4, 0]}>
                    {priorityVolumeData.map((d) => (
                      <Cell key={d.name} fill={d.fill} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="lg:col-span-7 rounded-md bg-card border border-border overflow-hidden">
            <div className="px-space-6 py-space-4 border-b border-border">
              <h2 className="font-card text-card-heading text-on-card">Agent workload &amp; performance</h2>
            </div>
            <table className="w-full text-left border-collapse">
              <thead className="bg-subtle border-b border-border">
                <tr>
                  {["Agent", "Resolved", "Avg. first response", "SLA met"].map((h, i) => (
                    <th key={h} scope="col" className={`px-space-4 py-space-2 font-support text-support-sm text-on-subtle ${i === 0 ? "px-space-6" : ""} ${i > 0 ? "text-right" : ""}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {agentPerformance.map((a) => (
                  <tr key={a.agent}>
                    <td className="px-space-6 py-space-4 font-body text-body-medium text-on-card">{a.agent}</td>
                    <td className="px-space-4 py-space-4 text-right tabular-nums font-body text-body-md">{a.resolved}</td>
                    <td className="px-space-4 py-space-4 text-right tabular-nums font-body text-body-md">{a.firstResponse}</td>
                    <td className="px-space-6 py-space-4 text-right tabular-nums font-body text-body-medium text-status-resolved-text">{a.sla}</td>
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
