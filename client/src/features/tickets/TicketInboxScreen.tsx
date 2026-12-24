import { useMemo, useState } from "react";
import { Plus, Search } from "lucide-react";
import { DashboardLayout } from "../../layouts/DashboardLayout";
import { Link } from "../../app/navigation";
import { PriorityBadge, StatusPill } from "../../components/ui/Badge";
import type { Priority } from "../../components/ui/Badge";
import { sampleTickets } from "../../data/sample";
const PAGE_SIZE = 5;

const statusFilterOptions: { value: string; label: string }[] = [
  { value: "", label: "All statuses" },
  { value: "open", label: "Open" },
  { value: "in-progress", label: "In Progress" },
  { value: "waiting", label: "Waiting for Customer" },
  { value: "resolved", label: "Resolved" },
];
const priorityFilterOptions: { value: string; label: string }[] = [
  { value: "", label: "All priorities" },
  { value: "urgent", label: "Urgent" },
  { value: "high", label: "High" },
  { value: "medium", label: "Medium" },
  { value: "low", label: "Low" },
];
const assigneeOptions = ["", "Priya Sharma", "Jordan Lee", "Alex Morgan", "Shweta Singh", "Unassigned"];
const categoryOptions = ["", "Order Access", "Refunds & Billing", "Shipping & Damage", "Invoices"];

const customerInitials: Record<string, string> = {
  "Sarah Johnson": "SJ",
  "Rahul Mehta": "RM",
  "Emily Davis": "ED",
  "Kapil Patil": "KP",
};
const customerTone: Record<string, string> = {
  "Sarah Johnson": "bg-pale-blue text-on-pale-blue",
  "Rahul Mehta": "bg-subtle text-on-subtle",
  "Emily Davis": "bg-status-progress-bg text-status-progress-text",
  "Kapil Patil": "bg-status-waiting-bg text-status-waiting-text",
};

const selectClass =
  "w-full rounded border border-border bg-card px-space-2 py-space-2 font-body text-body-md text-on-card focus:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary";
const inlineSelectClass = selectClass.replace("w-full ", "");

// Sample data is anchored to "today" = Dec 20, 2026 (see Stitch designs).
const SAMPLE_TODAY = new Date(2026, 11, 20).getTime();
const MONTH_INDEX: Record<string, number> = {
  Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5,
  Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11,
};

function createdTime(createdAt: string): number {
  const [month, day] = createdAt.split(" ");
  return new Date(2026, MONTH_INDEX[month] ?? 0, Number(day) || 1).getTime();
}

// Relative "updatedAt" strings ("8 mins ago", "1 hr ago", "Yesterday") → minutes-ago score.
function updatedScore(updatedAt: string): number {
  const n = parseInt(updatedAt, 10);
  if (updatedAt.includes("min")) return n;
  if (updatedAt.includes("hr")) return n * 60;
  if (updatedAt === "Yesterday") return 9999;
  return (n || 0) * 1440;
}

const priorityRank: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 };

export default function TicketInboxScreen() {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [priority, setPriority] = useState("");
  const [assignee, setAssignee] = useState("");
  const [category, setCategory] = useState("");
  const [dateRange, setDateRange] = useState("30");
  const [sort, setSort] = useState("updated-desc");
  const [selected, setSelected] = useState<Set<string>>(new Set(["RX-00248"]));
  const [page, setPage] = useState(1);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const cutoff = dateRange === "" ? null : SAMPLE_TODAY - Number(dateRange) * 24 * 60 * 60 * 1000;
    const rows = sampleTickets.filter((t) => {
      if (q && !`${t.reference} ${t.subject} ${t.customer}`.toLowerCase().includes(q)) return false;
      if (status && t.status !== status) return false;
      if (priority && t.priority !== priority) return false;
      if (assignee === "Unassigned" ? t.assignee !== null : assignee && t.assignee !== assignee) return false;
      if (category && t.category !== category) return false;
      if (cutoff !== null && createdTime(t.createdAt) < cutoff) return false;
      return true;
    });
    const sorted = [...rows];
    switch (sort) {
      case "updated-asc":
        sorted.sort((a, b) => updatedScore(b.updatedAt) - updatedScore(a.updatedAt));
        break;
      case "created-desc":
        sorted.sort((a, b) => createdTime(b.createdAt) - createdTime(a.createdAt));
        break;
      case "priority-desc":
        sorted.sort((a, b) => (priorityRank[a.priority] ?? 9) - (priorityRank[b.priority] ?? 9));
        break;
      default:
        sorted.sort((a, b) => updatedScore(a.updatedAt) - updatedScore(b.updatedAt));
        break;
    }
    return sorted;
  }, [query, status, priority, assignee, category, dateRange, sort]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount);
  const pageRows = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
  const rangeStart = filtered.length === 0 ? 0 : (safePage - 1) * PAGE_SIZE + 1;
  const rangeEnd = Math.min(safePage * PAGE_SIZE, filtered.length);

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleAll = () =>
    setSelected((prev) => (prev.size === pageRows.length ? new Set() : new Set(pageRows.map((t) => t.reference))));

  const allChecked = pageRows.length > 0 && pageRows.every((t) => selected.has(t.reference));

  return (
    <DashboardLayout title="Ticket Inbox" subtitle="All support requests">
      <div className="max-w-[1440px] w-full mx-auto flex flex-col gap-space-6">
        <section className="flex flex-col sm:flex-row sm:items-center justify-between gap-space-4">
          <div className="flex items-baseline gap-space-2">
            <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-surface">Ticket Inbox</h1>
            <span className="rounded-full bg-subtle px-space-2 py-space-1 font-support text-support-sm text-on-subtle tabular-nums">{filtered.length} tickets</span>
          </div>
          <Link to="/tickets/new" className="inline-flex items-center justify-center gap-space-2 rounded bg-primary text-on-primary px-space-4 py-space-2 font-label text-label-lg hover:bg-primary-hover">
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>Create ticket</span>
          </Link>
        </section>

        <section className="rounded-md bg-card border border-border p-space-4 flex flex-col gap-space-4">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-space-2">
            <div className="md:col-span-4 relative flex items-center">
              <Search className="w-4 h-4 text-secondary-text absolute left-space-4 pointer-events-none" aria-hidden="true" />
              <input
                type="search"
                value={query}
                onChange={(e) => { setQuery(e.target.value); setPage(1); }}
                placeholder="Search ticket ID, subject, or customer..."
                aria-label="Search tickets"
                className="w-full rounded border border-border bg-surface pl-10 pr-space-4 py-space-2 font-body text-body-md text-on-surface placeholder:text-secondary-text focus:border-primary focus:outline-none focus:ring-2 focus:ring-pale-blue"
              />
            </div>
            <div className="md:col-span-2">
              <select aria-label="Filter by status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className={selectClass}>
                {statusFilterOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
            <div className="md:col-span-2">
              <select aria-label="Filter by priority" value={priority} onChange={(e) => { setPriority(e.target.value); setPage(1); }} className={selectClass}>
                {priorityFilterOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
            <div className="md:col-span-2">
              <select aria-label="Filter by assignee" value={assignee} onChange={(e) => { setAssignee(e.target.value); setPage(1); }} className={selectClass}>
                {assigneeOptions.map((o) => <option key={o} value={o}>{o || "All assignees"}</option>)}
              </select>
            </div>
            <div className="md:col-span-2">
              <select aria-label="Filter by category" value={category} onChange={(e) => { setCategory(e.target.value); setPage(1); }} className={selectClass}>
                {categoryOptions.map((o) => <option key={o} value={o}>{o || "All categories"}</option>)}
              </select>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-space-2 pt-space-2 border-t border-border">
            <div className="flex flex-wrap items-center gap-space-2">
              <span className="font-support text-support-sm text-secondary-text">Date:</span>
              <select
                aria-label="Filter by date range"
                value={dateRange}
                onChange={(e) => { setDateRange(e.target.value); setPage(1); }}
                className={inlineSelectClass}
              >
                <option value="7">Last 7 days</option>
                <option value="30">Last 30 days</option>
                <option value="">All time</option>
              </select>
              <span className="font-support text-support-sm text-secondary-text ml-space-2">Sort:</span>
              <select
                aria-label="Sort tickets"
                value={sort}
                onChange={(e) => setSort(e.target.value)}
                className={inlineSelectClass}
              >
                <option value="updated-desc">Last updated (newest)</option>
                <option value="updated-asc">Last updated (oldest)</option>
                <option value="created-desc">Newest created</option>
                <option value="priority-desc">Priority: high to low</option>
              </select>
            </div>
            <span className="font-support text-support-sm text-secondary-text">
              {selected.size} selected ·{" "}
              <button type="button" disabled title="Bulk assignment is coming soon" className="text-secondary-text cursor-not-allowed">
                Assign agent
              </button>{" "}
              <span className="text-secondary-text">(coming soon)</span>
            </span>
          </div>
        </section>

        <section className="hidden lg:block rounded-md bg-card border border-border overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead className="bg-subtle border-b border-border">
                <tr>
                  <th scope="col" className="w-10 px-space-4 py-space-2"><input type="checkbox" aria-label="Select all tickets" checked={allChecked} onChange={toggleAll} className="rounded border-border-strong text-primary focus:ring-primary" /></th>
                  {["Ticket ID", "Subject", "Customer", "Category", "Priority", "Status", "Assigned agent", "Created", "Last updated"].map((h) => (
                    <th key={h} scope="col" className="px-space-4 py-space-2 font-support text-support-sm text-on-subtle">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {pageRows.map((t) => {
                  const isSel = selected.has(t.reference);
                  return (
                    <tr key={t.reference} aria-selected={isSel} className={`${isSel ? "bg-pale-blue/30" : ""} hover:bg-surface transition-colors duration-150`}>
                      <td className="px-space-4 py-space-4"><input type="checkbox" aria-label={`Select ${t.reference}`} checked={isSel} onChange={() => toggle(t.reference)} className="rounded border-border-strong text-primary focus:ring-primary" /></td>
                      <td className="px-space-4 py-space-4 font-body text-body-medium text-primary tabular-nums"><Link to={`/tickets/${t.reference}`} className="hover:underline">{t.reference}</Link></td>
                      <td className="px-space-4 py-space-4 font-body text-body-medium text-on-card">{t.subject}</td>
                      <td className="px-space-4 py-space-4">
                        <div className="flex items-center gap-space-2">
                          <span className={`w-6 h-6 rounded-full flex items-center justify-center font-support text-support-sm ${customerTone[t.customer] ?? "bg-subtle text-on-subtle"}`}>{customerInitials[t.customer] ?? t.customer.slice(0, 2)}</span>
                          <span className="font-body text-body-md text-on-card">{t.customer}</span>
                        </div>
                      </td>
                      <td className="px-space-4 py-space-4 font-body text-body-md text-on-card">{t.category}</td>
                      <td className="px-space-4 py-space-4"><PriorityBadge priority={t.priority as Priority} /></td>
                      <td className="px-space-4 py-space-4"><StatusPill status={t.status} /></td>
                      <td className="px-space-4 py-space-4 font-body text-body-md text-on-card">{t.assignee ?? <span className="text-secondary-text">Unassigned</span>}</td>
                      <td className="px-space-4 py-space-4 font-support text-support-md text-secondary-text tabular-nums">{t.createdAt}</td>
                      <td className="px-space-4 py-space-4 font-support text-support-md text-secondary-text tabular-nums">{t.updatedAt}</td>
                    </tr>
                  );
                })}
                {pageRows.length === 0 && (
                  <tr><td colSpan={10} className="px-space-6 py-space-8 text-center font-body text-body-md text-secondary-text">No tickets match the current filters.</td></tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="px-space-6 py-space-4 border-t border-border flex items-center justify-between">
            <span className="font-support text-support-md text-secondary-text tabular-nums">Showing {rangeStart}–{rangeEnd} of {filtered.length} tickets</span>
            <div className="flex items-center gap-space-2">
              <button type="button" disabled={safePage === 1} onClick={() => setPage(safePage - 1)} className="rounded border border-border bg-card px-space-2 py-1 font-support text-support-sm text-secondary-text disabled:opacity-50">Previous</button>
              {Array.from({ length: pageCount }, (_, i) => i + 1).map((p) => (
                <button key={p} type="button" onClick={() => setPage(p)} className={`rounded px-space-2 py-1 font-support text-support-sm tabular-nums ${p === safePage ? "bg-primary text-on-primary" : "border border-border bg-card text-on-card hover:bg-subtle"}`}>{p}</button>
              ))}
              <button type="button" disabled={safePage === pageCount} onClick={() => setPage(safePage + 1)} className="rounded border border-border bg-card px-space-2 py-1 font-support text-support-sm text-on-card disabled:opacity-50">Next</button>
            </div>
          </div>
        </section>

        <section className="lg:hidden flex flex-col gap-space-4">
          {pageRows.map((t) => {
            return (
              <Link key={t.reference} to={`/tickets/${t.reference}`} className="rounded-md bg-card border border-border p-space-4 flex flex-col gap-space-2">
                <div className="flex items-center justify-between">
                  <span className="font-body text-body-medium text-primary tabular-nums">{t.reference}</span>
                  <StatusPill status={t.status} />
                </div>
                <p className="font-card text-card-heading text-on-card">{t.subject}</p>
                <div className="flex items-center justify-between font-support text-support-md text-secondary-text">
                  <span>{t.customer}{t.assignee ? ` · ${t.assignee}` : ""}</span>
                  <span className="tabular-nums">{t.updatedAt}</span>
                </div>
              </Link>
            );
          })}
          {pageRows.length === 0 && (
            <div className="rounded-md bg-card border border-border p-space-6 text-center font-body text-body-md text-secondary-text">No tickets match the current filters.</div>
          )}
        </section>
      </div>
    </DashboardLayout>
  );
}
