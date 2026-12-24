import type { ReactNode } from "react";
import { ArrowLeft, Compass } from "lucide-react";
import { Link } from "../app/navigation";

interface CustomerPortalLayoutProps {
  children: ReactNode;
  /** "nav" shows Track ticket / Submit request; "back" shows a back link */
  headerMode?: "nav" | "back";
  backTo?: string;
  backLabel?: string;
  subtitle?: string;
  /** Tailwind max-width class for the header container */
  containerClass?: string;
}

export function CustomerPortalLayout({
  children,
  headerMode = "nav",
  backTo = "/support/northstar-electronics",
  backLabel = "Back to portal",
  subtitle,
  containerClass = "max-w-5xl",
}: CustomerPortalLayoutProps) {
  return (
    <div className="min-h-screen flex flex-col bg-surface">
      {/* Branded business header — no internal sidebar */}
      <header className="bg-card border-b border-border sticky top-0 z-20">
        <div className={`${containerClass} mx-auto px-space-4 lg:px-space-8 h-16 flex items-center justify-between gap-space-4`}>
          <Link to="/support/northstar-electronics" className="flex items-center gap-space-2">
            <div className="w-9 h-9 rounded bg-primary-navy text-on-primary-navy flex items-center justify-center shrink-0">
              <Compass className="w-5 h-5" aria-hidden="true" />
            </div>
            <div>
              <span className="font-card text-card-heading text-primary-navy">Northstar Electronics</span>
              <span className="hidden sm:inline font-support text-support-sm text-secondary-text ml-space-2">
                {subtitle ?? (headerMode === "nav" ? "Support Center" : "Ticket Tracker")}
              </span>
            </div>
          </Link>

          {headerMode === "nav" ? (
            <nav className="flex items-center gap-space-2 sm:gap-space-4" aria-label="Customer support navigation">
              <Link to="/support/ticket/RX-00248" className="font-body text-body-medium text-on-card hover:text-primary px-space-2 py-1">
                Track ticket
              </Link>
              <Link
                to="/support/northstar-electronics/submit"
                className="rounded bg-primary text-on-primary px-space-4 py-space-2 font-label text-label-lg hover:bg-primary-hover"
              >
                Submit request
              </Link>
            </nav>
          ) : (
            <Link to={backTo} className="inline-flex items-center gap-space-1 font-body text-body-medium text-on-card hover:text-primary">
              <ArrowLeft className="w-4 h-4" aria-hidden="true" />
              <span>{backLabel}</span>
            </Link>
          )}
        </div>
      </header>

      {children}
    </div>
  );
}
