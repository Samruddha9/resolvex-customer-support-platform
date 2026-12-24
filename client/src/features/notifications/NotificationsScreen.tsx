import { useMemo, useState } from "react";
import {
  AlertOctagon,
  CheckCheck,
  CheckCircle2,
  Clock,
  Inbox,
  MessageSquare,
  RotateCcw,
  UserCheck,
  type LucideIcon,
} from "lucide-react";
import { DashboardLayout } from "../../layouts/DashboardLayout";
import { Link } from "../../app/navigation";
interface Notice {
  id: string;
  title: React.ReactNode;
  detail: string;
  time: string;
  unread: boolean;
  ticket?: string;
  icon: LucideIcon;
  iconClass: string;
  kind: "all" | "sla" | "reply" | "ticket";
}

const notices: Notice[] = [
  {
    id: "n1",
    title: <>SLA breached on <span className="text-primary tabular-nums">RX-00246</span> · Product arrived damaged</>,
    detail: "Resolution target exceeded by 20 minutes. Assigned to Jordan Lee.",
    time: "6 mins ago", unread: true, ticket: "RX-00246", icon: AlertOctagon,
    iconClass: "bg-status-urgent-bg text-status-urgent-text", kind: "sla",
  },
  {
    id: "n2",
    title: <>New ticket created: <span className="text-primary tabular-nums">RX-00248</span> · Unable to access my order</>,
    detail: "Submitted by Sarah Johnson via Northstar Support Portal.",
    time: "8 mins ago", unread: true, ticket: "RX-00248", icon: Inbox,
    iconClass: "bg-status-open-bg text-status-open-text", kind: "ticket",
  },
  {
    id: "n3",
    title: <>Customer replied on <span className="text-primary tabular-nums">RX-00247</span> · Refund request</>,
    detail: "Rahul Mehta added a new message with order reference #NE-88412.",
    time: "24 mins ago", unread: true, ticket: "RX-00247", icon: MessageSquare,
    iconClass: "bg-status-progress-bg text-status-progress-text", kind: "reply",
  },
  {
    id: "n4",
    title: <>SLA deadline approaching on <span className="text-primary tabular-nums">RX-00244</span></>,
    detail: "First response due in 15 minutes. Currently unassigned.",
    time: "35 mins ago", unread: true, ticket: "RX-00244", icon: Clock,
    iconClass: "bg-status-waiting-bg text-status-waiting-text", kind: "sla",
  },
  {
    id: "n5",
    title: <>Ticket <span className="text-primary tabular-nums">RX-00247</span> assigned to Priya Sharma</>,
    detail: "Assigned by Alex Morgan.",
    time: "1 hr ago", unread: false, ticket: "RX-00247", icon: UserCheck,
    iconClass: "bg-subtle text-on-subtle", kind: "ticket",
  },
  {
    id: "n6",
    title: <>Ticket <span className="text-primary tabular-nums">RX-00242</span> reopened by customer</>,
    detail: "Customer replied after resolution confirmation.",
    time: "2 hrs ago", unread: false, ticket: "RX-00242", icon: RotateCcw,
    iconClass: "bg-subtle text-on-subtle", kind: "ticket",
  },
  {
    id: "n7",
    title: <>Ticket <span className="text-primary tabular-nums">RX-00245</span> marked as resolved</>,
    detail: "Resolved by Alex Morgan · Request for invoice copy.",
    time: "3 hrs ago", unread: false, ticket: "RX-00245", icon: CheckCircle2,
    iconClass: "bg-status-resolved-bg text-status-resolved-text", kind: "ticket",
  },
];

const filters = [
  { key: "all", label: "All" },
  { key: "unread", label: "Unread" },
  { key: "sla", label: "SLA Alerts" },
  { key: "reply", label: "Replies" },
] as const;

type FilterKey = (typeof filters)[number]["key"];

export default function NotificationsScreen() {
  const [readIds, setReadIds] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState<FilterKey>("all");

  const isUnread = (n: Notice) => n.unread && !readIds.has(n.id);
  const unreadCount = notices.filter(isUnread).length;

  const visible = useMemo(() => {
    const unread = (n: Notice) => n.unread && !readIds.has(n.id);
    return notices.filter((n) => {
      if (filter === "unread") return unread(n);
      if (filter === "sla") return n.kind === "sla";
      if (filter === "reply") return n.kind === "reply";
      return true;
    });
  }, [filter, readIds]);

  return (
    <DashboardLayout title="Notifications" showNotifications={false} navSections={["workspace", "tools"]}>
      <div className="max-w-4xl w-full mx-auto flex flex-col gap-space-6">
        <section className="flex flex-col sm:flex-row sm:items-center justify-between gap-space-4">
          <div>
            <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-surface">Notifications</h1>
            <p className="font-body text-body-md text-secondary-text">{unreadCount} unread alerts across ticket assignments, customer replies, and SLA deadlines.</p>
          </div>
          <button
            type="button"
            onClick={() => setReadIds(new Set(notices.map((n) => n.id)))}
            className="inline-flex items-center gap-space-2 rounded border border-border bg-card px-space-4 py-space-2 font-label text-label-lg text-on-card hover:bg-subtle"
          >
            <CheckCheck className="w-4 h-4 text-primary" aria-hidden="true" />
            <span>Mark all as read</span>
          </button>
        </section>

        <div className="flex flex-wrap items-center gap-space-2" role="group" aria-label="Filter notifications">
          {filters.map((f) => {
            const active = filter === f.key;
            const showCount = f.key === "all" || f.key === "unread";
            const count = f.key === "unread" ? unreadCount : notices.length;
            return (
              <button
                key={f.key}
                type="button"
                onClick={() => setFilter(f.key)}
                className={`rounded-full px-space-4 py-1.5 font-support text-support-sm ${active ? "bg-primary text-on-primary" : "bg-card border border-border text-on-card hover:bg-subtle"}`}
              >
                {f.label}{showCount ? ` (${count})` : ""}
              </button>
            );
          })}
        </div>

        <section className="rounded-md bg-card border border-border divide-y divide-border overflow-hidden">
          {visible.map((n) => {
            const unread = isUnread(n);
            const Icon = n.icon;
            const inner = (
              <>
                <div className="flex items-start gap-space-4">
                  <span className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${n.iconClass}`}>
                    <Icon className="w-4 h-4" aria-hidden="true" />
                  </span>
                  <div>
                    <p className={`font-body ${unread ? "text-body-medium" : "text-body-md"} text-on-card`}>{n.title}</p>
                    <p className="font-support text-support-md text-secondary-text">{n.detail}</p>
                  </div>
                </div>
                <div className="flex items-center gap-space-2 shrink-0">
                  <span className="font-support text-support-sm text-secondary-text tabular-nums">{n.time}</span>
                  {unread && <span className="w-2 h-2 rounded-full bg-primary" aria-label="Unread" />}
                </div>
              </>
            );
            const cls = `p-space-4 lg:p-space-6 flex items-start justify-between gap-space-4 ${unread ? "bg-pale-blue/25 hover:bg-pale-blue/40" : "hover:bg-surface"}`;
            return n.ticket ? (
              <Link key={n.id} to={`/tickets/${n.ticket}`} className={cls}>{inner}</Link>
            ) : (
              <div key={n.id} className={cls}>{inner}</div>
            );
          })}
          {visible.length === 0 && (
            <p className="p-space-8 text-center font-body text-body-md text-secondary-text">No notifications in this view.</p>
          )}
        </section>
      </div>
    </DashboardLayout>
  );
}
