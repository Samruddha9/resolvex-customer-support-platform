import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus, Search } from "lucide-react";
import { DashboardLayout } from "../../layouts/DashboardLayout";
import { Link, useNavigate, useSearchParams } from "../../app/navigation";
import { PriorityBadge, StatusPill } from "../../components/ui/Badge";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/Feedback";
import { teamService } from "../../services/team";
import { ticketsService } from "../../services/tickets";
import type { TicketListResponse } from "../../types/ticket";
import type { TeamAgent } from "../../types/team";
import { formatDate, formatDateTime } from "../../utils/dates";
import {
  TICKET_CATEGORY_LABELS,
  TICKET_CATEGORY_OPTIONS,
  TICKET_PRIORITY_OPTIONS,
  TICKET_STATUS_OPTIONS,
  toUiPriority,
  toUiTicketStatus,
} from "../../utils/ticketDisplay";
import {
  DEFAULT_INBOX_FILTERS,
  INBOX_PAGE_SIZE,
  INBOX_SORT_OPTIONS,
  hasActiveInboxFilters,
  inboxFiltersToQuery,
  inboxFiltersToSearchString,
  parseInboxSearchParams,
  type InboxDateRange,
  type InboxFilterState,
  type InboxSort,
} from "./inboxFilters";

const SEARCH_DEBOUNCE_MS = 300;

const statusFilterOptions = [
  { value: "", label: "All statuses" },
  ...TICKET_STATUS_OPTIONS,
];
const priorityFilterOptions = [
  { value: "", label: "All priorities" },
  ...TICKET_PRIORITY_OPTIONS,
];
const categoryFilterOptions = [
  { value: "", label: "All categories" },
  ...TICKET_CATEGORY_OPTIONS,
];
const dateRangeOptions: { value: InboxDateRange; label: string }[] = [
  { value: "7", label: "Last 7 days" },
  { value: "30", label: "Last 30 days" },
  { value: "", label: "All time" },
];

const selectClass =
  "w-full rounded border border-border bg-card px-space-2 py-space-2 font-body text-body-md text-on-card focus:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary";
const inlineSelectClass = selectClass.replace("w-full ", "");

type ListState =
  | { kind: "loading"; key: string }
  | { kind: "error"; key: string; message: string }
  | { kind: "ready"; key: string; data: TicketListResponse };

type AgentsState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; agents: TeamAgent[] };

function customerInitials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

function listErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return "We couldn't load tickets. Check your connection and try again.";
}

export default function TicketInboxScreen() {
  const navigate = useNavigate();
  const searchParams = useSearchParams();

  // URL is the source of truth for committed filter/sort/page state (D-A).
  const committed = useMemo(() => parseInboxSearchParams(searchParams), [searchParams]);
  const [reloadKey, setReloadKey] = useState(0);
  const requestKey = `${JSON.stringify(committed)}:${reloadKey}`;

  // Raw search input stays local until the debounce commits to the URL.
  const [queryInput, setQueryInput] = useState(committed.q);
  const [prevCommittedQ, setPrevCommittedQ] = useState(committed.q);
  // Sync the input when the committed query changes externally
  // (Back/Forward, Clear all, deep links) — render-phase adjustment.
  if (committed.q !== prevCommittedQ) {
    setPrevCommittedQ(committed.q);
    setQueryInput(committed.q);
  }

  const [listState, setListState] = useState<ListState>({ kind: "loading", key: "" });
  const [agentsState, setAgentsState] = useState<AgentsState>({ kind: "loading" });

  const commitFilters = useCallback(
    (patch: Partial<InboxFilterState>) => {
      const next = { ...committed, ...patch };
      const qs = inboxFiltersToSearchString(next);
      navigate(qs ? `/tickets?${qs}` : "/tickets");
    },
    [committed, navigate]
  );

  // Debounced search commit — one history entry per settled query.
  useEffect(() => {
    const trimmed = queryInput.trim();
    if (trimmed === committed.q) return;
    const t = setTimeout(() => {
      commitFilters({ q: trimmed, page: 1 });
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [queryInput, committed.q, commitFilters]);

  // Server-driven list fetch; requestKey guards against stale responses.
  useEffect(() => {
    let cancelled = false;
    ticketsService
      .listTickets(inboxFiltersToQuery(committed))
      .then((data) => {
        if (!cancelled) setListState({ kind: "ready", key: requestKey, data });
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setListState({ kind: "error", key: requestKey, message: listErrorMessage(error) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [committed, requestKey]);

  // Agents for the assignee filter — non-blocking on failure.
  useEffect(() => {
    let cancelled = false;
    teamService
      .listAgents()
      .then(({ agents }) => {
        if (!cancelled) setAgentsState({ kind: "ready", agents });
      })
      .catch(() => {
        if (!cancelled) setAgentsState({ kind: "error" });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const visibleState = useMemo<ListState>(
    () => (listState.key === requestKey ? listState : { kind: "loading", key: requestKey }),
    [listState, requestKey]
  );

  const filtersActive = hasActiveInboxFilters(committed);

  // Clamp the page when the result set shrinks (e.g. filters or deletions).
  useEffect(() => {
    if (visibleState.kind !== "ready") return;
    const { total, pageSize } = visibleState.data;
    const maxPage = Math.max(1, Math.ceil(total / pageSize));
    if (committed.page > maxPage) commitFilters({ page: maxPage });
  }, [visibleState, committed.page, commitFilters]);

  const clearAll = () => {
    setQueryInput("");
    commitFilters({ ...DEFAULT_INBOX_FILTERS });
  };

  const data = visibleState.kind === "ready" ? visibleState.data : null;
  const rows = data?.tickets ?? [];
  const total = data?.total ?? 0;
  const pageSize = data?.pageSize ?? INBOX_PAGE_SIZE;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(committed.page, pageCount);
  const rangeStart = total === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const rangeEnd = Math.min(safePage * pageSize, total);

  return (
    <DashboardLayout title="Ticket Inbox" subtitle="All support requests">
      <div className="max-w-[1440px] w-full mx-auto flex flex-col gap-space-6">
        <section className="flex flex-col sm:flex-row sm:items-center justify-between gap-space-4">
          <div className="flex items-baseline gap-space-2">
            <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-surface">Ticket Inbox</h1>
            {data && (
              <span className="rounded-full bg-subtle px-space-2 py-space-1 font-support text-support-sm text-on-subtle tabular-nums">
                {total} tickets
              </span>
            )}
          </div>
          <Link to="/tickets/new" className="inline-flex items-center justify-center gap-space-2 rounded bg-primary text-on-primary px-space-4 py-space-2 font-label text-label-lg hover:bg-primary-hover">
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>Create ticket</span>
          </Link>
        </section>

        <section className="rounded-md bg-card border border-border p-space-4 flex flex-col gap-space-4">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-space-2">
            <div className="md:col-span-4 relative flex items-center">
              <Search className="w-4 h-4 text-secondary-text absolute left-space-4 pointer-events-none" aria-hidden="true" />
              <input
                type="search"
                value={queryInput}
                onChange={(e) => setQueryInput(e.target.value)}
                placeholder="Search ticket ID, subject, or customer..."
                aria-label="Search tickets"
                className="w-full rounded border border-border bg-surface pl-10 pr-space-4 py-space-2 font-body text-body-md text-on-surface placeholder:text-secondary-text focus:border-primary focus:outline-none focus:ring-2 focus:ring-pale-blue"
              />
            </div>
            <div className="md:col-span-2">
              <select
                aria-label="Filter by status"
                value={committed.status}
                onChange={(e) => commitFilters({ status: e.target.value as InboxFilterState["status"], page: 1 })}
                className={selectClass}
              >
                {statusFilterOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
            <div className="md:col-span-2">
              <select
                aria-label="Filter by priority"
                value={committed.priority}
                onChange={(e) => commitFilters({ priority: e.target.value as InboxFilterState["priority"], page: 1 })}
                className={selectClass}
              >
                {priorityFilterOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
            <div className="md:col-span-2">
              <select
                aria-label="Filter by assignee"
                value={committed.assigneeId}
                onChange={(e) => commitFilters({ assigneeId: e.target.value, page: 1 })}
                className={selectClass}
              >
                <option value="">All assignees</option>
                <option value="unassigned">Unassigned</option>
                {agentsState.kind === "ready" &&
                  agentsState.agents.map((agent) => (
                    <option key={agent.membershipId} value={agent.membershipId}>
                      {agent.name}
                    </option>
                  ))}
              </select>
            </div>
            <div className="md:col-span-2">
              <select
                aria-label="Filter by category"
                value={committed.category}
                onChange={(e) => commitFilters({ category: e.target.value as InboxFilterState["category"], page: 1 })}
                className={selectClass}
              >
                {categoryFilterOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
          </div>
          {agentsState.kind === "error" && (
            <p className="font-support text-support-sm text-secondary-text" role="status">
              Couldn't load agents — the assignee filter is limited to All and Unassigned.
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-space-2 pt-space-2 border-t border-border">
            <div className="flex flex-wrap items-center gap-space-2">
              <span className="font-support text-support-sm text-secondary-text">Date:</span>
              <select
                aria-label="Filter by date range"
                value={committed.dateRange}
                onChange={(e) => commitFilters({ dateRange: e.target.value as InboxDateRange, page: 1 })}
                className={inlineSelectClass}
              >
                {dateRangeOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
              <span className="font-support text-support-sm text-secondary-text ml-space-2">Sort:</span>
              <select
                aria-label="Sort tickets"
                value={committed.sort}
                onChange={(e) => commitFilters({ sort: e.target.value as InboxSort })}
                className={inlineSelectClass}
              >
                {INBOX_SORT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
            {filtersActive && (
              <button
                type="button"
                onClick={clearAll}
                className="font-support text-support-sm text-primary hover:underline"
              >
                Clear all filters
              </button>
            )}
          </div>
        </section>

        {visibleState.kind === "loading" && <LoadingState label="Loading tickets…" />}

        {visibleState.kind === "error" && (
          <ErrorState message={visibleState.message} onRetry={() => setReloadKey((k) => k + 1)} />
        )}

        {visibleState.kind === "ready" && total === 0 && !filtersActive && (
          <EmptyState
            title="No tickets yet"
            message="When tickets are created for your customers, they'll appear here."
            action={
              <Link to="/tickets/new" className="inline-flex items-center gap-space-2 rounded bg-primary text-on-primary px-space-4 py-space-2 font-label text-label-lg hover:bg-primary-hover">
                <Plus className="w-4 h-4" aria-hidden="true" />
                <span>Create ticket</span>
              </Link>
            }
          />
        )}

        {visibleState.kind === "ready" && !(total === 0 && !filtersActive) && (
          <>
            <section className="hidden lg:block rounded-md bg-card border border-border overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead className="bg-subtle border-b border-border">
                    <tr>
                      {["Ticket ID", "Subject", "Customer", "Category", "Priority", "Status", "Assigned agent", "Created", "Last updated"].map((h) => (
                        <th key={h} scope="col" className="px-space-4 py-space-2 font-support text-support-sm text-on-subtle">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {rows.map((t) => (
                      <tr key={t.ticketId} className="hover:bg-surface transition-colors duration-150">
                        <td className="px-space-4 py-space-4 font-body text-body-medium text-primary tabular-nums">
                          <Link to={`/tickets/${t.ticketId}`} className="hover:underline">{t.reference}</Link>
                        </td>
                        <td className="px-space-4 py-space-4 font-body text-body-medium text-on-card">{t.subject}</td>
                        <td className="px-space-4 py-space-4">
                          <div className="flex items-center gap-space-2">
                            <span className="w-6 h-6 rounded-full bg-subtle text-on-subtle flex items-center justify-center font-support text-support-sm">
                              {customerInitials(t.customer.name)}
                            </span>
                            <span className="font-body text-body-md text-on-card">{t.customer.name}</span>
                          </div>
                        </td>
                        <td className="px-space-4 py-space-4 font-body text-body-md text-on-card">
                          {t.category ? TICKET_CATEGORY_LABELS[t.category] : "—"}
                        </td>
                        <td className="px-space-4 py-space-4"><PriorityBadge priority={toUiPriority(t.priority)} /></td>
                        <td className="px-space-4 py-space-4"><StatusPill status={toUiTicketStatus(t.status)} /></td>
                        <td className="px-space-4 py-space-4 font-body text-body-md text-on-card">
                          {t.assignee ? t.assignee.name : <span className="text-secondary-text">Unassigned</span>}
                        </td>
                        <td className="px-space-4 py-space-4 font-support text-support-md text-secondary-text tabular-nums">{formatDate(t.createdAt)}</td>
                        <td className="px-space-4 py-space-4 font-support text-support-md text-secondary-text tabular-nums">{formatDateTime(t.updatedAt)}</td>
                      </tr>
                    ))}
                    {rows.length === 0 && (
                      <tr>
                        <td colSpan={9} className="px-space-6 py-space-8 text-center">
                          <p className="font-body text-body-md text-secondary-text">No tickets match the current filters.</p>
                          <button type="button" onClick={clearAll} className="mt-space-2 font-label text-label-lg text-primary hover:underline">
                            Clear all filters
                          </button>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              {total > 0 && (
                <div className="px-space-6 py-space-4 border-t border-border flex items-center justify-between">
                  <span className="font-support text-support-md text-secondary-text tabular-nums">Showing {rangeStart}–{rangeEnd} of {total} tickets</span>
                  <div className="flex items-center gap-space-2">
                    <button type="button" disabled={safePage === 1} onClick={() => commitFilters({ page: safePage - 1 })} className="rounded border border-border bg-card px-space-2 py-1 font-support text-support-sm text-secondary-text disabled:opacity-50">Previous</button>
                    {Array.from({ length: pageCount }, (_, i) => i + 1).map((p) => (
                      <button key={p} type="button" aria-current={p === safePage ? "page" : undefined} onClick={() => commitFilters({ page: p })} className={`rounded px-space-2 py-1 font-support text-support-sm tabular-nums ${p === safePage ? "bg-primary text-on-primary" : "border border-border bg-card text-on-card hover:bg-subtle"}`}>{p}</button>
                    ))}
                    <button type="button" disabled={safePage === pageCount} onClick={() => commitFilters({ page: safePage + 1 })} className="rounded border border-border bg-card px-space-2 py-1 font-support text-support-sm text-on-card disabled:opacity-50">Next</button>
                  </div>
                </div>
              )}
            </section>

            <section className="lg:hidden flex flex-col gap-space-4">
              {rows.map((t) => (
                <Link key={t.ticketId} to={`/tickets/${t.ticketId}`} className="rounded-md bg-card border border-border p-space-4 flex flex-col gap-space-2">
                  <div className="flex items-center justify-between">
                    <span className="font-body text-body-medium text-primary tabular-nums">{t.reference}</span>
                    <StatusPill status={toUiTicketStatus(t.status)} />
                  </div>
                  <p className="font-card text-card-heading text-on-card">{t.subject}</p>
                  <div className="flex items-center justify-between font-support text-support-md text-secondary-text">
                    <span>{t.customer.name}{t.assignee ? ` · ${t.assignee.name}` : ""}</span>
                    <span className="tabular-nums">{formatDateTime(t.updatedAt)}</span>
                  </div>
                </Link>
              ))}
              {rows.length === 0 && (
                <div className="rounded-md bg-card border border-border p-space-6 text-center">
                  <p className="font-body text-body-md text-secondary-text">No tickets match the current filters.</p>
                  <button type="button" onClick={clearAll} className="mt-space-2 font-label text-label-lg text-primary hover:underline">
                    Clear all filters
                  </button>
                </div>
              )}
              {total > 0 && (
                <div className="flex items-center justify-between">
                  <span className="font-support text-support-md text-secondary-text tabular-nums">Showing {rangeStart}–{rangeEnd} of {total} tickets</span>
                  <div className="flex items-center gap-space-2">
                    <button type="button" disabled={safePage === 1} onClick={() => commitFilters({ page: safePage - 1 })} className="rounded border border-border bg-card px-space-2 py-1 font-support text-support-sm text-secondary-text disabled:opacity-50">Previous</button>
                    <button type="button" disabled={safePage === pageCount} onClick={() => commitFilters({ page: safePage + 1 })} className="rounded border border-border bg-card px-space-2 py-1 font-support text-support-sm text-on-card disabled:opacity-50">Next</button>
                  </div>
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </DashboardLayout>
  );
}
