import { useState, type ReactNode } from "react";
import {
  LayoutDashboard,
  Inbox,
  Users,
  UserCog,
  BarChart3,
  Bell,
  Menu,
  Search,
  MessageSquareQuote,
  Clock,
  Settings,
  LifeBuoy,
  LogOut,
  Loader2,
  type LucideIcon,
} from "lucide-react";
import { Link, useNavigate, usePathname } from "../app/navigation";
import { useAuth } from "../app/providers/AuthProvider";
import { Avatar } from "../components/ui/Feedback";

export interface NavItem {
  label: string;
  to: string;
  icon: LucideIcon;
  badge?: number;
  badgeTone?: "primary" | "danger";
  badgeUrgent?: number;
}

export interface NavSection {
  label: string;
  items: NavItem[];
}

export interface DashboardUser {
  name: string;
  initials: string;
  roleLabel: string;
  workspace: string;
  badgeLabel?: string;
}

export const ownerUser: DashboardUser = {
  name: "Alex Morgan",
  initials: "AM",
  roleLabel: "Owner",
  workspace: "Northstar Electronics",
};

export const agentUser: DashboardUser = {
  name: "Priya Sharma",
  initials: "PS",
  roleLabel: "Support Agent",
  workspace: "Northstar Electronics",
};

export type NavSectionKey = "workspace" | "people" | "insights" | "tools" | "administration";

export const allNavSections: NavSectionKey[] = ["workspace", "people", "insights", "tools", "administration"];

function buildNav(agentView: boolean): Record<NavSectionKey, NavSection> {
  if (agentView) {
    return {
      workspace: {
        label: "My Workspace",
        items: [
          { label: "My Dashboard", to: "/agent-dashboard", icon: LayoutDashboard },
          { label: "Ticket Inbox", to: "/tickets", icon: Inbox, badge: 16, badgeUrgent: 2 },
        ],
      },
      people: { label: "Directory", items: [{ label: "Customers", to: "/customers", icon: Users }] },
      insights: { label: "Insights", items: [] },
      tools: {
        label: "Tools",
        items: [
          { label: "Notifications", to: "/notifications", icon: Bell, badge: 2, badgeTone: "danger" },
          { label: "Canned Responses", to: "/settings/canned-responses", icon: MessageSquareQuote },
        ],
      },
      administration: { label: "Administration", items: [] },
    };
  }
  return {
    workspace: {
      label: "Workspace",
      items: [
        { label: "Dashboard", to: "/dashboard", icon: LayoutDashboard },
        { label: "Ticket Inbox", to: "/tickets", icon: Inbox, badge: 42, badgeTone: "primary" },
      ],
    },
    people: {
      label: "People",
      items: [
        { label: "Customers", to: "/customers", icon: Users },
        { label: "Team", to: "/team", icon: UserCog },
      ],
    },
    insights: { label: "Insights", items: [{ label: "Reports", to: "/reports", icon: BarChart3 }] },
    tools: {
      label: "Tools",
      items: [
        { label: "Notifications", to: "/notifications", icon: Bell, badge: 4, badgeTone: "danger" },
        { label: "Canned Responses", to: "/settings/canned-responses", icon: MessageSquareQuote },
      ],
    },
    administration: {
      label: "Administration",
      items: [
        { label: "SLA Settings", to: "/settings/sla", icon: Clock },
        { label: "Workspace Settings", to: "/settings", icon: Settings },
      ],
    },
  };
}

function Logo({ dark = false }: { dark?: boolean }) {
  return (
    <div className="flex items-center gap-space-2">
      <div className="w-8 h-8 rounded bg-primary flex items-center justify-center shrink-0">
        <LifeBuoy className="w-5 h-5 text-on-primary" aria-hidden="true" />
      </div>
      <span className={`font-card text-card-heading ${dark ? "text-on-primary-navy" : "text-primary-navy"}`}>ResolveX</span>
    </div>
  );
}

function NavSections({ nav, agentView, onNavigate }: { nav: NavSection[]; agentView: boolean; onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <nav className="flex-1 px-space-4 py-space-6 flex flex-col gap-space-6 overflow-y-auto" aria-label={agentView ? "Agent navigation" : "Primary navigation"}>
      {nav.map((section) => (
        <div key={section.label} className="flex flex-col gap-space-1">
          <span className="px-space-2 font-support text-support-sm text-soft-blue">{section.label}</span>
          {section.items.map((item) => {
            const active = pathname === item.to || pathname.startsWith(item.to + "/");
            return (
              <Link
                key={item.to}
                to={item.to}
                onClick={onNavigate}
                aria-current={active ? "page" : undefined}
                className={`flex items-center justify-between px-space-2 py-space-2 rounded font-body text-body-medium ${
                  active
                    ? "bg-primary text-on-primary"
                    : "text-pale-blue hover:bg-on-primary-navy/10 hover:text-on-primary-navy"
                }`}
              >
                <span className="flex items-center gap-space-2">
                  <item.icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>{item.label}</span>
                </span>
                {item.badge !== undefined && (
                  <span className="flex items-center gap-1">
                    <span
                      className={`font-support text-support-sm px-space-2 py-0.5 rounded-full tabular-nums ${
                        active
                          ? "bg-primary-navy text-on-primary-navy"
                          : item.badgeTone === "danger"
                            ? "bg-status-urgent text-on-status-urgent"
                            : "bg-primary/20 text-on-primary-navy"
                      }`}
                    >
                      {item.badge}
                    </span>
                    {item.badgeUrgent !== undefined && (
                      <span className="font-support text-support-sm px-space-2 py-0.5 rounded-full tabular-nums bg-status-urgent text-on-status-urgent">
                        {item.badgeUrgent}
                      </span>
                    )}
                  </span>
                )}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

function SidebarFooter({ user }: { user: DashboardUser }) {
  const { logout } = useAuth();
  const navigate = useNavigate();
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  const handleSignOut = async () => {
    if (signingOut) return;
    setSignOutError(null);
    setSigningOut(true);
    try {
      // Only navigate away when the server confirms session revocation.
      await logout();
      navigate("/login");
    } catch {
      // Logout failed — remain signed in; state is unchanged.
      setSignOutError("Couldn't sign out. Check your connection and try again.");
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className="p-space-4 border-t border-on-primary-navy/10">
      <div className="flex items-center gap-space-2 px-space-2 py-space-2">
        <Avatar initials={user.initials} className="w-8 h-8 bg-primary text-on-primary" />
        <div className="min-w-0 flex-1">
          <p className="font-body text-body-medium text-on-primary-navy truncate">{user.name}</p>
          <p className="font-support text-support-sm text-pale-blue truncate">{user.roleLabel === "Owner" ? user.workspace : user.roleLabel}</p>
        </div>
        <button
          type="button"
          onClick={handleSignOut}
          disabled={signingOut}
          aria-busy={signingOut}
          aria-label="Sign out"
          title="Sign out"
          className="p-space-2 rounded text-pale-blue hover:text-on-primary-navy hover:bg-on-primary-navy/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-soft-blue disabled:opacity-50 disabled:pointer-events-none"
        >
          {signingOut ? (
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
          ) : (
            <LogOut className="w-4 h-4" aria-hidden="true" />
          )}
        </button>
      </div>
      {signOutError && (
        <p
          role="alert"
          className="mx-space-2 mt-space-1 rounded bg-status-urgent-bg px-space-2 py-1 font-support text-support-sm text-status-urgent-text"
        >
          {signOutError}
        </p>
      )}
    </div>
  );
}

export function Sidebar({ user, agentView = false, navSections, onNavigate }: { user: DashboardUser; agentView?: boolean; navSections?: NavSectionKey[]; onNavigate?: () => void }) {
  const all = buildNav(agentView);
  const keys: NavSectionKey[] = agentView ? ["workspace", "people", "tools"] : (navSections ?? allNavSections);
  const nav = keys.map((k) => all[k]).filter((s) => s.items.length > 0);
  return (
    <div className="flex flex-col h-full bg-primary-navy text-on-primary-navy">
      <div className="h-16 px-space-6 flex items-center justify-between border-b border-on-primary-navy/10">
        <Logo />
        <span className="font-support text-support-sm text-pale-blue bg-primary/20 px-space-2 py-0.5 rounded-full">{user.badgeLabel ?? (user.roleLabel === "Owner" ? "Owner" : "Agent")}</span>
      </div>
      <NavSections nav={nav} agentView={agentView} onNavigate={onNavigate} />
      <SidebarFooter user={user} />
    </div>
  );
}

interface DashboardLayoutProps {
  title?: string;
  subtitle?: string;
  showSearch?: boolean;
  searchPlaceholder?: string;
  user?: DashboardUser;
  agentView?: boolean;
  showNotifications?: boolean;
  navSections?: NavSectionKey[];
  headerContent?: ReactNode;
  children: ReactNode;
}

export function DashboardLayout({ title, subtitle, showSearch = false, searchPlaceholder = "Search tickets or customers...", user = ownerUser, agentView = false, showNotifications = true, navSections, headerContent, children }: DashboardLayoutProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const pathname = usePathname();

  // Close drawer on navigation (adjust state during render, per React docs)
  const [lastPath, setLastPath] = useState(pathname);
  if (lastPath !== pathname) {
    setLastPath(pathname);
    setMenuOpen(false);
  }

  return (
    <div className="min-h-screen flex bg-surface">
      {/* Desktop sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:shrink-0 sticky top-0 h-screen">
        <Sidebar user={user} agentView={agentView} navSections={navSections} />
      </aside>

      {/* Mobile drawer */}
      {menuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation menu">
          <div className="absolute inset-0 bg-primary-navy/50" onClick={() => setMenuOpen(false)} />
          <div className="absolute inset-y-0 left-0 w-72">
            <Sidebar user={user} agentView={agentView} navSections={navSections} onNavigate={() => setMenuOpen(false)} />
          </div>
        </div>
      )}

      <div className="flex-1 flex flex-col min-w-0">
        {headerContent ?? (
        <header className="h-16 bg-card border-b border-border px-space-4 lg:px-space-8 flex items-center justify-between gap-space-4 sticky top-0 z-20">
          <div className="flex items-center gap-space-4">
            <button
              type="button"
              aria-label="Open navigation menu"
              onClick={() => setMenuOpen(true)}
              className="lg:hidden p-space-2 rounded border border-border text-on-card"
            >
              <Menu className="w-5 h-5" aria-hidden="true" />
            </button>
            <div>
              <span className="font-card text-card-heading text-on-card">{title}</span>
              {subtitle && <span className="hidden sm:inline font-support text-support-md text-secondary-text ml-space-2">· {subtitle}</span>}
            </div>
          </div>
          <div className="flex items-center gap-space-4">
            {showSearch && (
              <div className="hidden md:flex relative items-center w-64">
                <Search className="w-4 h-4 text-secondary-text absolute left-space-4 pointer-events-none" aria-hidden="true" />
                <input
                  type="search"
                  placeholder={searchPlaceholder}
                  aria-label={searchPlaceholder}
                  className="w-full rounded border border-border bg-surface pl-10 pr-space-4 py-1.5 font-body text-body-md text-on-surface placeholder:text-secondary-text focus:border-primary focus:outline-none focus:ring-2 focus:ring-pale-blue"
                />
              </div>
            )}
            {showNotifications && (
              <Link to="/notifications" aria-label="Notifications" className="relative p-space-2 rounded border border-border bg-card text-on-card hover:bg-subtle">
                <Bell className="w-4 h-4" aria-hidden="true" />
                <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-status-urgent" />
              </Link>
            )}
            <div className="flex items-center gap-space-2 pl-space-2 border-l border-border">
              <Avatar initials={user.initials} className={`w-8 h-8 ${agentView ? "bg-pale-blue text-on-pale-blue" : ""}`} />
              <span className="hidden sm:inline font-body text-body-medium text-on-card">{user.name}</span>
            </div>
          </div>
        </header>
        )}
        <main className="flex-1 p-space-4 lg:p-space-8">{children}</main>
      </div>
    </div>
  );
}
