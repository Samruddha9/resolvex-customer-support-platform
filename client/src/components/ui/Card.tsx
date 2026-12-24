import type { HTMLAttributes, ReactNode } from "react";

export function Card({ className = "", children, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={`bg-card border border-border rounded-card shadow-subtle ${className}`} {...rest}>
      {children}
    </div>
  );
}

export function CardHeader({ title, subtitle, action }: { title: ReactNode; subtitle?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-space-4 px-space-6 pt-space-6 pb-space-4">
      <div>
        <h3 className="font-card text-card-heading text-on-card">{title}</h3>
        {subtitle && <p className="font-support text-support-md text-secondary-text mt-0.5">{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}
