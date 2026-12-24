import type { ReactNode } from "react";
import { Inbox, AlertCircle, Loader2 } from "lucide-react";
import { Button } from "./Button";

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-space-4">
      <div>
        <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-card">{title}</h1>
        {subtitle && <p className="font-body text-body-md text-secondary-text mt-1">{subtitle}</p>}
      </div>
      {actions && <div className="flex items-center gap-space-2">{actions}</div>}
    </div>
  );
}

export function StatCard({ label, value, hint, icon }: { label: string; value: ReactNode; hint?: string; icon?: ReactNode }) {
  return (
    <div className="bg-card border border-border rounded-card shadow-subtle p-space-6">
      <div className="flex items-center justify-between">
        <span className="font-support text-support-md text-secondary-text">{label}</span>
        {icon}
      </div>
      <p className="font-page text-page-heading-mobile lg:text-page-heading text-on-card tabular-nums mt-2">{value}</p>
      {hint && <p className="font-support text-support-sm text-secondary-text mt-1">{hint}</p>}
    </div>
  );
}

export function EmptyState({ title = "Nothing here yet", message, action }: { title?: string; message?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-space-2 py-space-12 text-center">
      <span className="w-12 h-12 rounded-full bg-subtle text-secondary-text flex items-center justify-center">
        <Inbox className="w-6 h-6" aria-hidden="true" />
      </span>
      <p className="font-card text-card-heading text-on-card">{title}</p>
      {message && <p className="font-body text-body-md text-secondary-text max-w-sm">{message}</p>}
      {action}
    </div>
  );
}

export function LoadingState({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-space-2 py-space-12 text-secondary-text" role="status">
      <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
      <span className="font-body text-body-md">{label}</span>
    </div>
  );
}

export function ErrorState({ message = "Something went wrong. Please try again.", onRetry }: { message?: string; onRetry?: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center gap-space-2 py-space-12 text-center" role="alert">
      <span className="w-12 h-12 rounded-full bg-status-urgent-bg text-status-urgent-text flex items-center justify-center">
        <AlertCircle className="w-6 h-6" aria-hidden="true" />
      </span>
      <p className="font-card text-card-heading text-on-card">Something went wrong</p>
      <p className="font-body text-body-md text-secondary-text max-w-sm">{message}</p>
      {onRetry && <Button variant="secondary" size="sm" className="mt-space-2" onClick={onRetry}>Try again</Button>}
    </div>
  );
}

export function Avatar({ initials, className = "" }: { initials: string; className?: string }) {
  return (
    <span className={`inline-flex items-center justify-center rounded-full bg-primary-navy text-on-primary-navy font-support text-support-sm shrink-0 ${className}`}>
      {initials}
    </span>
  );
}
