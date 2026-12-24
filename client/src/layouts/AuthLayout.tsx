import { useState, type ReactNode } from "react";
import { Eye, LifeBuoy, type LucideIcon } from "lucide-react";

export function PasswordInput({ id, ...rest }: { id?: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative flex items-center">
      <input id={id} type={visible ? "text" : "password"} {...rest} className={`w-full rounded border border-border bg-card pl-space-4 pr-10 py-space-2 font-body text-body-md text-on-card placeholder:text-secondary-text focus:border-primary focus:outline-none focus:ring-2 focus:ring-pale-blue ${rest.className ?? ""}`} />
      <button
        type="button"
        aria-label={visible ? "Hide password" : "Show password"}
        onClick={() => setVisible((v) => !v)}
        className="absolute right-space-2 p-space-1 text-secondary-text hover:text-on-card rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        <Eye className="w-4 h-4" aria-hidden="true" />
      </button>
    </div>
  );
}

function BrandMark({ size = "md" }: { size?: "md" | "lg" }) {
  const box = size === "lg" ? "w-10 h-10" : "w-9 h-9";
  const icon = size === "lg" ? "w-6 h-6" : "w-5 h-5";
  return (
    <div className={`rounded bg-primary flex items-center justify-center shrink-0 ${box}`}>
      <LifeBuoy className={`${icon} text-on-primary`} aria-hidden="true" />
    </div>
  );
}

export interface BrandFeature {
  icon: LucideIcon;
  title: string;
  description: string;
}

interface SplitAuthLayoutProps {
  variant?: "split";
  headline: string;
  subcopy: string;
  features?: BrandFeature[];
  brandSlot?: ReactNode;
  footerNote?: string;
  footerRight?: ReactNode;
  children: ReactNode;
}

interface CenteredAuthLayoutProps {
  variant: "centered";
  children: ReactNode;
}

export function AuthLayout(props: SplitAuthLayoutProps | CenteredAuthLayoutProps) {
  if (props.variant === "centered") {
    return (
      <div className="min-h-screen flex flex-col justify-between p-space-6 lg:p-space-12 bg-surface">
        <header className="max-w-md w-full mx-auto flex items-center justify-center pt-space-4">
          <div className="flex items-center gap-space-2">
            <div className="w-9 h-9 rounded bg-primary-navy flex items-center justify-center">
              <LifeBuoy className="w-5 h-5 text-on-primary-navy" aria-hidden="true" />
            </div>
            <span className="font-section text-section-heading text-primary-navy">ResolveX</span>
          </div>
        </header>
        <main className="max-w-md w-full mx-auto my-space-8">{props.children}</main>
        <footer className="max-w-md w-full mx-auto text-center">
          <p className="font-support text-support-sm text-secondary-text">
            ResolveX Workspace Platform · WCAG 2.2 AA
          </p>
        </footer>
      </div>
    );
  }

  const { headline, subcopy, features, children } = props;

  return (
    <div className="min-h-screen grid grid-cols-1 lg:grid-cols-12 bg-surface">
      {/* Left branded panel */}
      <aside className="lg:col-span-5 bg-primary-navy text-on-primary-navy p-space-8 lg:p-space-12 flex flex-col justify-between gap-space-8">
        <div className="flex flex-col gap-space-8">
          <div className="flex items-center gap-space-2">
            <BrandMark size="lg" />
            <span className="font-section text-section-heading text-on-primary-navy">ResolveX</span>
          </div>

          <div className="flex flex-col gap-space-4 max-w-md">
            <h1 className="font-page text-page-heading text-on-primary-navy text-balance">{headline}</h1>
            <p className="font-body text-body-lg text-pale-blue text-pretty">{subcopy}</p>
          </div>

          {props.brandSlot ?? (
            <ul className="flex flex-col gap-space-4 max-w-md">
              {(features ?? []).map((f) => (
                <li key={f.title} className="flex items-start gap-space-4">
                  <span className="w-8 h-8 rounded bg-primary/20 text-soft-blue flex items-center justify-center shrink-0">
                    <f.icon className="w-4 h-4" aria-hidden="true" />
                  </span>
                  <div>
                    <p className="font-body text-body-medium text-on-primary-navy">{f.title}</p>
                    <p className="font-support text-support-md text-pale-blue">{f.description}</p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="pt-space-6 border-t border-on-primary-navy/15 flex items-center justify-between gap-space-4">
          <span className="font-support text-support-sm text-pale-blue">{props.footerNote ?? "ResolveX Workspace Platform"}</span>
          {props.footerRight !== undefined ? props.footerRight : <span className="font-support text-support-sm text-soft-blue">WCAG 2.2 AA</span>}
        </div>
      </aside>

      {/* Right form area */}
      <main className="lg:col-span-7 bg-surface flex items-center justify-center p-space-6 lg:p-space-12">
        {children}
      </main>
    </div>
  );
}
