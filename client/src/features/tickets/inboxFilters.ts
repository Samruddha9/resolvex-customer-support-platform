import type {
  TicketCategory,
  TicketListQuery,
  TicketPriority,
  TicketSortDirection,
  TicketSortField,
  TicketStatus,
} from "../../types/ticket";

/**
 * Ticket Inbox filter state <-> URL query params <-> GET /tickets query.
 * Pure helpers (no React/network) mirroring the ticketForm.ts convention.
 *
 * The URL is the source of truth for committed inbox state (Decision D-A):
 * defaults are omitted from the query string so URLs stay clean and
 * Back/Forward restores filters naturally.
 */

export const INBOX_PAGE_SIZE = 20;

export type InboxDateRange = "" | "7" | "30";
export type InboxSort = "updated-desc" | "updated-asc" | "created-desc" | "priority-desc";

export interface InboxFilterState {
  q: string;
  status: TicketStatus | "";
  priority: TicketPriority | "";
  category: TicketCategory | "";
  /** "" = all assignees, "unassigned" = sentinel, otherwise a membershipId. */
  assigneeId: string;
  dateRange: InboxDateRange;
  sort: InboxSort;
  /** Deep-link support for Stage 5C-5 (no picker UI in the inbox). */
  customerId: string;
  page: number;
}

export const DEFAULT_INBOX_FILTERS: InboxFilterState = {
  q: "",
  status: "",
  priority: "",
  category: "",
  assigneeId: "",
  dateRange: "",
  sort: "updated-desc",
  customerId: "",
  page: 1,
};

export const INBOX_SORT_OPTIONS: { value: InboxSort; label: string }[] = [
  { value: "updated-desc", label: "Last updated (newest)" },
  { value: "updated-asc", label: "Last updated (oldest)" },
  { value: "created-desc", label: "Newest created" },
  { value: "priority-desc", label: "Priority: high to low" },
];

const SORT_MAP: Record<InboxSort, { sortBy: TicketSortField; sortDir: TicketSortDirection }> = {
  "updated-desc": { sortBy: "updatedAt", sortDir: "desc" },
  "updated-asc": { sortBy: "updatedAt", sortDir: "asc" },
  "created-desc": { sortBy: "createdAt", sortDir: "desc" },
  "priority-desc": { sortBy: "priority", sortDir: "desc" },
};

const TICKET_STATUSES: readonly string[] = ["OPEN", "IN_PROGRESS", "WAITING", "RESOLVED"];
const TICKET_PRIORITIES: readonly string[] = ["LOW", "MEDIUM", "HIGH", "URGENT"];
const TICKET_CATEGORIES: readonly string[] = [
  "GENERAL",
  "TECHNICAL",
  "BILLING",
  "ACCOUNT",
  "OTHER",
];
const DATE_RANGES: readonly InboxDateRange[] = ["", "7", "30"];
const INBOX_SORTS: readonly InboxSort[] = [
  "updated-desc",
  "updated-asc",
  "created-desc",
  "priority-desc",
];

function pickEnum<T extends string>(value: string | null, allowed: readonly string[]): T | "" {
  return value !== null && allowed.includes(value) ? (value as T) : "";
}

/** Parses committed inbox state from URL search params; invalid values fall back to defaults. */
export function parseInboxSearchParams(params: URLSearchParams): InboxFilterState {
  const pageRaw = Number(params.get("page"));
  const dateRaw = params.get("date");
  const sortRaw = params.get("sort");
  return {
    q: (params.get("q") ?? "").trim(),
    status: pickEnum<TicketStatus>(params.get("status"), TICKET_STATUSES),
    priority: pickEnum<TicketPriority>(params.get("priority"), TICKET_PRIORITIES),
    category: pickEnum<TicketCategory>(params.get("category"), TICKET_CATEGORIES),
    assigneeId: params.get("assignee") ?? "",
    dateRange: DATE_RANGES.includes(dateRaw as InboxDateRange)
      ? (dateRaw as InboxDateRange)
      : "",
    sort: INBOX_SORTS.includes(sortRaw as InboxSort) ? (sortRaw as InboxSort) : "updated-desc",
    customerId: params.get("customerId") ?? "",
    page: Number.isInteger(pageRaw) && pageRaw >= 1 ? pageRaw : 1,
  };
}

/** Serializes committed state to a URL query string; default values are omitted. */
export function inboxFiltersToSearchString(state: InboxFilterState): string {
  const params = new URLSearchParams();
  if (state.q) params.set("q", state.q);
  if (state.status) params.set("status", state.status);
  if (state.priority) params.set("priority", state.priority);
  if (state.category) params.set("category", state.category);
  if (state.assigneeId) params.set("assignee", state.assigneeId);
  if (state.dateRange) params.set("date", state.dateRange);
  if (state.sort !== "updated-desc") params.set("sort", state.sort);
  if (state.customerId) params.set("customerId", state.customerId);
  if (state.page > 1) params.set("page", String(state.page));
  return params.toString();
}

/** Maps committed state to the GET /tickets query. `now` anchors relative date presets. */
export function inboxFiltersToQuery(
  state: InboxFilterState,
  now: Date = new Date()
): TicketListQuery {
  const { sortBy, sortDir } = SORT_MAP[state.sort];
  const days = state.dateRange === "" ? null : Number(state.dateRange);
  return {
    q: state.q || undefined,
    status: state.status || undefined,
    priority: state.priority || undefined,
    category: state.category || undefined,
    customerId: state.customerId || undefined,
    assigneeId: state.assigneeId || undefined,
    from: days === null ? undefined : new Date(now.getTime() - days * 86400000).toISOString(),
    sortBy,
    sortDir,
    page: state.page,
    pageSize: INBOX_PAGE_SIZE,
  };
}

/** True when any filter (not sort/page) differs from defaults. */
export function hasActiveInboxFilters(state: InboxFilterState): boolean {
  return Boolean(
    state.q ||
      state.status ||
      state.priority ||
      state.category ||
      state.assigneeId ||
      state.dateRange ||
      state.customerId
  );
}
