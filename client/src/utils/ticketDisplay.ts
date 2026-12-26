import type {
  TicketCategory,
  TicketPriority,
  TicketStatus,
} from "../types/ticket";
import type {
  Priority as UiPriority,
  TicketStatus as UiTicketStatus,
} from "../components/ui/Badge";

/**
 * Display mappings between backend ticket enums (SCREAMING_SNAKE) and the
 * UI's kebab-case badge types and human-readable labels.
 * Shared Badge components are unchanged — callers map before rendering.
 */

export const TICKET_STATUS_LABELS: Record<TicketStatus, string> = {
  OPEN: "Open",
  IN_PROGRESS: "In Progress",
  WAITING: "Waiting for Customer",
  RESOLVED: "Resolved",
};

export const TICKET_PRIORITY_LABELS: Record<TicketPriority, string> = {
  LOW: "Low",
  MEDIUM: "Medium",
  HIGH: "High",
  URGENT: "Urgent",
};

export const TICKET_CATEGORY_LABELS: Record<TicketCategory, string> = {
  GENERAL: "General",
  TECHNICAL: "Technical",
  BILLING: "Billing",
  ACCOUNT: "Account",
  OTHER: "Other",
};

/** Select-option lists for filters and forms, in display order. */
export const TICKET_STATUS_OPTIONS: { value: TicketStatus; label: string }[] = [
  { value: "OPEN", label: TICKET_STATUS_LABELS.OPEN },
  { value: "IN_PROGRESS", label: TICKET_STATUS_LABELS.IN_PROGRESS },
  { value: "WAITING", label: TICKET_STATUS_LABELS.WAITING },
  { value: "RESOLVED", label: TICKET_STATUS_LABELS.RESOLVED },
];

export const TICKET_PRIORITY_OPTIONS: { value: TicketPriority; label: string }[] = [
  { value: "LOW", label: TICKET_PRIORITY_LABELS.LOW },
  { value: "MEDIUM", label: TICKET_PRIORITY_LABELS.MEDIUM },
  { value: "HIGH", label: TICKET_PRIORITY_LABELS.HIGH },
  { value: "URGENT", label: TICKET_PRIORITY_LABELS.URGENT },
];

export const TICKET_CATEGORY_OPTIONS: { value: TicketCategory; label: string }[] = [
  { value: "GENERAL", label: TICKET_CATEGORY_LABELS.GENERAL },
  { value: "TECHNICAL", label: TICKET_CATEGORY_LABELS.TECHNICAL },
  { value: "BILLING", label: TICKET_CATEGORY_LABELS.BILLING },
  { value: "ACCOUNT", label: TICKET_CATEGORY_LABELS.ACCOUNT },
  { value: "OTHER", label: TICKET_CATEGORY_LABELS.OTHER },
];

const STATUS_TO_UI: Record<TicketStatus, UiTicketStatus> = {
  OPEN: "open",
  IN_PROGRESS: "in-progress",
  WAITING: "waiting",
  RESOLVED: "resolved",
};

const PRIORITY_TO_UI: Record<TicketPriority, UiPriority> = {
  LOW: "low",
  MEDIUM: "medium",
  HIGH: "high",
  URGENT: "urgent",
};

/** Maps a backend ticket status to the Badge component's kebab-case type. */
export function toUiTicketStatus(status: TicketStatus): UiTicketStatus {
  return STATUS_TO_UI[status];
}

/** Maps a backend ticket priority to the Badge component's kebab-case type. */
export function toUiPriority(priority: TicketPriority): UiPriority {
  return PRIORITY_TO_UI[priority];
}
