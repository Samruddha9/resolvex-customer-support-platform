import type { RouteDef } from "./router";

import LoginScreen from "../features/authentication/LoginScreen";
import RegisterScreen from "../features/authentication/RegisterScreen";
import ForgotPasswordScreen from "../features/authentication/ForgotPasswordScreen";
import ResetPasswordScreen from "../features/authentication/ResetPasswordScreen";
import AcceptInvitationScreen from "../features/authentication/AcceptInvitationScreen";
import BusinessDashboardScreen from "../features/dashboard/BusinessDashboardScreen";
import AgentDashboardScreen from "../features/agent-dashboard/AgentDashboardScreen";
import TicketInboxScreen from "../features/tickets/TicketInboxScreen";
import TicketDetailsScreen from "../features/tickets/TicketDetailsScreen";
import CreateTicketScreen from "../features/tickets/CreateTicketScreen";
import SupportPortalScreen from "../features/customer-portal/SupportPortalScreen";
import TicketSubmitScreen from "../features/customer-portal/TicketSubmitScreen";
import TicketTrackingScreen from "../features/customer-portal/TicketTrackingScreen";
import CustomerAccessScreen from "../features/customer-portal/CustomerAccessScreen";
import VerifyEmailScreen from "../features/customer-portal/VerifyEmailScreen";
import CustomerManagementScreen from "../features/customers/CustomerManagementScreen";
import TeamManagementScreen from "../features/team/TeamManagementScreen";
import ReportsScreen from "../features/reports/ReportsScreen";
import NotificationsScreen from "../features/notifications/NotificationsScreen";
import SlaSettingsScreen from "../features/settings/SlaSettingsScreen";
import CannedResponsesScreen from "../features/settings/CannedResponsesScreen";
import WorkspaceSettingsScreen from "../features/settings/WorkspaceSettingsScreen";
import NotFoundScreen from "../features/not-found/NotFoundScreen";

export const routes: RouteDef[] = [
  // Authentication (guest-only)
  { path: "/login", layout: "auth", component: LoginScreen, guard: "guest" },
  { path: "/register", layout: "auth", component: RegisterScreen, guard: "guest" },
  { path: "/forgot-password", layout: "auth", component: ForgotPasswordScreen, guard: "guest" },
  // Unguarded: accessible to both authenticated and unauthenticated users.
  { path: "/reset-password", layout: "auth", component: ResetPasswordScreen },
  // Public invitation acceptance — token arrives via ?token= query param.
  { path: "/accept-invitation", layout: "auth", component: AcceptInvitationScreen },

  // Internal workspace (protected)
  { path: "/dashboard", layout: "dashboard", component: BusinessDashboardScreen, guard: "protected" },
  { path: "/agent-dashboard", layout: "dashboard", component: AgentDashboardScreen, guard: "protected" },
  { path: "/tickets", layout: "dashboard", component: TicketInboxScreen, guard: "protected" },
  { path: "/tickets/new", layout: "dashboard", component: CreateTicketScreen, guard: "protected" },
  { path: "/tickets/:ticketId", layout: "dashboard", component: TicketDetailsScreen, guard: "protected" },
  { path: "/customers", layout: "dashboard", component: CustomerManagementScreen, guard: "protected" },
  { path: "/team", layout: "dashboard", component: TeamManagementScreen, guard: "protected" },
  { path: "/reports", layout: "dashboard", component: ReportsScreen, guard: "protected" },
  { path: "/notifications", layout: "dashboard", component: NotificationsScreen, guard: "protected" },
  { path: "/settings/sla", layout: "dashboard", component: SlaSettingsScreen, guard: "protected" },
  { path: "/settings/canned-responses", layout: "dashboard", component: CannedResponsesScreen, guard: "protected" },
  { path: "/settings", layout: "dashboard", component: WorkspaceSettingsScreen, guard: "protected" },

  // Customer portal (public). /support/access must precede /support/:businessSlug
  // so the literal segment is not captured as a slug.
  { path: "/support/access", layout: "portal", component: CustomerAccessScreen },
  { path: "/support/:businessSlug", layout: "portal", component: SupportPortalScreen },
  { path: "/support/:businessSlug/submit", layout: "portal", component: TicketSubmitScreen },
  { path: "/support/:businessSlug/verify-email", layout: "portal", component: VerifyEmailScreen },
  { path: "/support/ticket/:ticketId", layout: "portal", component: TicketTrackingScreen },

  // Fallback
  { path: "/404", layout: "bare", component: NotFoundScreen },
];

export const ROOT_PATH = "/";
