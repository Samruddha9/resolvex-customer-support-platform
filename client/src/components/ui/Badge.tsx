import type { ReactNode } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Inbox,
  type LucideIcon,
} from "lucide-react";

export type TicketStatus = "open" | "in-progress" | "waiting" | "resolved";
export type Priority = "low" | "medium" | "high" | "urgent";

const statusStyles: Record<TicketStatus, { bg: string; text: string; label: string; icon: LucideIcon }> = {
  open: { bg: "bg-status-open-bg", text: "text-status-open-text", label: "Open", icon: Inbox },
  "in-progress": { bg: "bg-status-progress-bg", text: "text-status-progress-text", label: "In Progress", icon: Clock },
  waiting: { bg: "bg-status-waiting-bg", text: "text-status-waiting-text", label: "Waiting", icon: Clock },
  resolved: { bg: "bg-status-resolved-bg", text: "text-status-resolved-text", label: "Resolved", icon: CheckCircle2 },
};

const priorityStyles: Record<Priority, { bg: string; text: string; label: string }> = {
  low: { bg: "bg-subtle", text: "text-secondary-text", label: "Low" },
  medium: { bg: "bg-pale-blue", text: "text-status-open-text", label: "Medium" },
  high: { bg: "bg-status-waiting-bg", text: "text-status-waiting-text", label: "High" },
  urgent: { bg: "bg-status-urgent-bg", text: "text-status-urgent-text", label: "Urgent" },
};

function Pill({ bg, text, className = "", children }: { bg: string; text: string; className?: string; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-space-2 py-0.5 font-support text-support-sm ${bg} ${text} ${className}`}>
      {children}
    </span>
  );
}

export function StatusBadge({ status, className = "" }: { status: TicketStatus; className?: string }) {
  const s = statusStyles[status];
  const Icon = s.icon;
  return (
    <Pill bg={s.bg} text={s.text} className={className}>
      <Icon className="w-3 h-3" aria-hidden="true" />
      {s.label}
    </Pill>
  );
}

export function PriorityBadge({ priority, className = "" }: { priority: Priority; className?: string }) {
  const p = priorityStyles[priority];
  return <Pill bg={p.bg} text={p.text} className={className}>{p.label}</Pill>;
}

export const ticketStatusMeta: Record<TicketStatus, { label: string; classes: string; dot: string }> = {
  open: { label: "Open", classes: "bg-status-open-bg text-status-open-text", dot: "bg-status-open" },
  "in-progress": { label: "In Progress", classes: "bg-status-progress-bg text-status-progress-text", dot: "bg-status-progress" },
  waiting: { label: "Waiting for Customer", classes: "bg-status-waiting-bg text-status-waiting-text", dot: "bg-status-waiting" },
  resolved: { label: "Resolved", classes: "bg-status-resolved-bg text-status-resolved-text", dot: "bg-status-resolved" },
};

export function StatusPill({ status }: { status: TicketStatus }) {
  const m = ticketStatusMeta[status];
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-space-2 py-space-1 font-support text-support-sm ${m.classes}`}>
      <span className={`w-1.5 h-1.5 rounded-full ${m.dot}`} />{m.label}
    </span>
  );
}

export function Badge({ tone = "neutral", children }: { tone?: "neutral" | "primary" | "success" | "warning" | "danger"; children: ReactNode }) {
  const tones = {
    neutral: "bg-subtle text-secondary-text",
    primary: "bg-pale-blue text-status-open-text",
    success: "bg-status-resolved-bg text-status-resolved-text",
    warning: "bg-status-waiting-bg text-status-waiting-text",
    danger: "bg-status-urgent-bg text-status-urgent-text",
  } as const;
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-space-2 py-0.5 font-support text-support-sm ${tones[tone]}`}>
      {children}
    </span>
  );
}

export { AlertCircle };
