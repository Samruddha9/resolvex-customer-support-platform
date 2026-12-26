import { useEffect, useState, type FormEvent } from "react";
import { Search } from "lucide-react";
import { DashboardLayout } from "../../layouts/DashboardLayout";
import { Link } from "../../app/navigation";
import { Badge, PriorityBadge, StatusPill } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { Input, Textarea } from "../../components/ui/controls";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/Feedback";
import { useAuth } from "../../app/providers/AuthProvider";
import { customersService } from "../../services/customers";
import { ticketsService } from "../../services/tickets";
import { ApiError } from "../../services/api";
import type {
  CustomerDetail,
  CustomerListResponse,
  CustomerTicketHistoryResponse,
  CustomerUpdateInput,
} from "../../types/customer";
import { formatDateTime } from "../../utils/dates";
import {
  TICKET_CATEGORY_LABELS,
  toUiPriority,
  toUiTicketStatus,
} from "../../utils/ticketDisplay";
import {
  EMPTY_CUSTOMER_FORM,
  FIELD_LIMITS,
  customerFormToInput,
  validateCustomerForm,
  type CustomerFormErrors,
  type CustomerFormField,
  type CustomerFormValues,
} from "./customerForm";

const avatarTones = ["bg-primary text-on-primary", "bg-subtle text-on-subtle", "bg-status-progress-bg text-status-progress-text"];
const SEARCH_DEBOUNCE_MS = 300;

type ListState =
  | { kind: "loading" }
  | { kind: "error"; error: unknown; key: string }
  | { kind: "ready"; data: CustomerListResponse; key: string };

type DetailState =
  | { kind: "idle" }
  | { kind: "error"; error: unknown; key: string }
  | { kind: "ready"; customer: CustomerDetail; key: string };

type HistoryState =
  | { kind: "loading"; key: string }
  | { kind: "error"; key: string; message: string }
  | { kind: "ready"; key: string; data: CustomerTicketHistoryResponse };

const HISTORY_PAGE_SIZE = 5;

const initialsOf = (name: string) =>
  name
    .split(" ")
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

interface CustomerFormFieldsProps {
  prefix: string;
  form: CustomerFormValues;
  errors: CustomerFormErrors;
  onChange: (field: CustomerFormField, value: string) => void;
}

function CustomerFormFields({ prefix, form, errors, onChange }: CustomerFormFieldsProps) {
  const field = (name: CustomerFormField) => (e: { target: { value: string } }) =>
    onChange(name, e.target.value);
  return (
    <>
      <div className="flex flex-col gap-space-1">
        <label htmlFor={`${prefix}-name`} className="font-support text-support-sm text-secondary-text">Name *</label>
        <Input
          id={`${prefix}-name`}
          value={form.name}
          onChange={field("name")}
          maxLength={FIELD_LIMITS.name}
          required
          aria-invalid={errors.name ? true : undefined}
          aria-describedby={errors.name ? `${prefix}-name-error` : undefined}
        />
        {errors.name && (
          <p id={`${prefix}-name-error`} className="font-support text-support-sm text-status-urgent-text">{errors.name}</p>
        )}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-space-4">
        <div className="flex flex-col gap-space-1">
          <label htmlFor={`${prefix}-email`} className="font-support text-support-sm text-secondary-text">Email</label>
          <Input
            id={`${prefix}-email`}
            type="email"
            value={form.email}
            onChange={field("email")}
            maxLength={FIELD_LIMITS.email}
            aria-invalid={errors.email ? true : undefined}
            aria-describedby={errors.email ? `${prefix}-email-error` : undefined}
          />
          {errors.email && (
            <p id={`${prefix}-email-error`} className="font-support text-support-sm text-status-urgent-text">{errors.email}</p>
          )}
        </div>
        <div className="flex flex-col gap-space-1">
          <label htmlFor={`${prefix}-phone`} className="font-support text-support-sm text-secondary-text">Phone</label>
          <Input
            id={`${prefix}-phone`}
            type="tel"
            value={form.phone}
            onChange={field("phone")}
            maxLength={FIELD_LIMITS.phone}
            aria-invalid={errors.phone ? true : undefined}
            aria-describedby={errors.phone ? `${prefix}-phone-error` : undefined}
          />
          {errors.phone && (
            <p id={`${prefix}-phone-error`} className="font-support text-support-sm text-status-urgent-text">{errors.phone}</p>
          )}
        </div>
      </div>
      <div className="flex flex-col gap-space-1">
        <label htmlFor={`${prefix}-company`} className="font-support text-support-sm text-secondary-text">Company</label>
        <Input
          id={`${prefix}-company`}
          value={form.company}
          onChange={field("company")}
          maxLength={FIELD_LIMITS.company}
          aria-invalid={errors.company ? true : undefined}
          aria-describedby={errors.company ? `${prefix}-company-error` : undefined}
        />
        {errors.company && (
          <p id={`${prefix}-company-error`} className="font-support text-support-sm text-status-urgent-text">{errors.company}</p>
        )}
      </div>
      <div className="flex flex-col gap-space-1">
        <label htmlFor={`${prefix}-notes`} className="font-support text-support-sm text-secondary-text">Internal notes</label>
        <Textarea
          id={`${prefix}-notes`}
          value={form.notes}
          onChange={field("notes")}
          maxLength={FIELD_LIMITS.notes}
          aria-invalid={errors.notes ? true : undefined}
          aria-describedby={errors.notes ? `${prefix}-notes-error` : undefined}
        />
        {errors.notes && (
          <p id={`${prefix}-notes-error`} className="font-support text-support-sm text-status-urgent-text">{errors.notes}</p>
        )}
      </div>
    </>
  );
}

function describeDetailError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === "CUSTOMER_NOT_FOUND") return "This customer could not be found. It may have been removed.";
    if (err.code === "FORBIDDEN" || err.code === "NO_MEMBERSHIP") return "You don't have permission to view this customer.";
    if (err.status >= 500) return "Something went wrong on our side. Please try again.";
  }
  return "We couldn't load this customer. Check your connection and try again.";
}

export default function CustomerManagementScreen() {
  const { status, user, business, membership } = useAuth();
  const isOwner = membership?.role === "OWNER";
  const isAgent = membership?.role === "AGENT";

  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [page, setPage] = useState(1);
  const [reloadKey, setReloadKey] = useState(0);

  const [listState, setListState] = useState<ListState>({ kind: "loading" });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailState, setDetailState] = useState<DetailState>({ kind: "idle" });
  const [detailReloadKey, setDetailReloadKey] = useState(0);

  const [historyPage, setHistoryPage] = useState(1);
  const [historyReloadKey, setHistoryReloadKey] = useState(0);
  const [historyState, setHistoryState] = useState<HistoryState>({ kind: "loading", key: "" });
  const [prevSelectedId, setPrevSelectedId] = useState(selectedId);
  // Reset history pagination when the selected customer changes —
  // render-phase adjustment (same pattern as the inbox URL sync).
  if (selectedId !== prevSelectedId) {
    setPrevSelectedId(selectedId);
    setHistoryPage(1);
  }

  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createForm, setCreateForm] = useState(EMPTY_CUSTOMER_FORM);
  const [createFieldErrors, setCustomerFormErrors] = useState<CustomerFormErrors>({});
  const [createFormError, setCreateFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [editOpen, setEditOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editTarget, setEditTarget] = useState<CustomerDetail | null>(null);
  const [editForm, setEditForm] = useState<CustomerFormValues>(EMPTY_CUSTOMER_FORM);
  const [editFieldErrors, setEditFieldErrors] = useState<CustomerFormErrors>({});
  const [editFormError, setEditFormError] = useState<string | null>(null);

  const [confirmAction, setConfirmAction] = useState<{
    kind: "archive" | "restore";
    customer: CustomerDetail;
  } | null>(null);
  const [lifecyclePending, setLifecyclePending] = useState(false);
  const [lifecycleError, setLifecycleError] = useState<string | null>(null);

  // Request keys identify which parameters produced each settled state, so
  // loading/error/ready can be derived instead of written synchronously in
  // effects. Stale responses carry old keys and never render.
  const listKey = JSON.stringify({
    q: debouncedQuery || undefined,
    page,
    // archived=true is OWNER-only; never sent for AGENT requests.
    archived: isOwner && showArchived ? true : undefined,
    reload: reloadKey,
  });
  const detailKey = selectedId === null ? null : `${selectedId}:${detailReloadKey}`;

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(query.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => {
    if (status !== "authed") return;
    let cancelled = false;
    customersService
      .listCustomers({
        q: debouncedQuery || undefined,
        page,
        pageSize: 20,
        // archived=true is OWNER-only; never sent for AGENT requests.
        archived: isOwner && showArchived ? true : undefined,
      })
      .then((data) => {
        if (cancelled) return;
        setListState({ kind: "ready", data, key: listKey });
        // If a mutation emptied the current page (e.g. archived the last
        // customer on it), step back to the previous valid page.
        if (data.customers.length === 0 && data.page > 1) {
          setPage(data.page - 1);
        }
        setSelectedId((prev) =>
          prev !== null && data.customers.some((c) => c.customerId === prev)
            ? prev
            : (data.customers[0]?.customerId ?? null)
        );
      })
      .catch((error: unknown) => {
        if (!cancelled) setListState({ kind: "error", error, key: listKey });
      });
    return () => {
      cancelled = true;
    };
  }, [status, isOwner, debouncedQuery, showArchived, page, reloadKey, listKey]);

  useEffect(() => {
    if (status !== "authed" || selectedId === null || detailKey === null) return;
    let cancelled = false;
    customersService
      .getCustomerById(selectedId)
      .then(({ customer }) => {
        if (!cancelled) setDetailState({ kind: "ready", customer, key: detailKey });
      })
      .catch((error: unknown) => {
        if (!cancelled) setDetailState({ kind: "error", error, key: detailKey });
      });
    return () => {
      cancelled = true;
    };
  }, [status, selectedId, detailKey]);

  // Ticket history — fetched only once the selected customer's detail has
  // loaded, keyed by customer/page/reload so stale responses never render.
  const detailReady =
    detailState.kind === "ready" && detailState.key === detailKey;
  const historyKey =
    selectedId === null
      ? null
      : `${selectedId}:${historyPage}:${historyReloadKey}:${detailReloadKey}`;

  useEffect(() => {
    if (status !== "authed" || !detailReady || selectedId === null || historyKey === null) {
      return;
    }
    let cancelled = false;
    ticketsService
      .listCustomerTickets(selectedId, { page: historyPage, pageSize: HISTORY_PAGE_SIZE })
      .then((data) => {
        if (cancelled) return;
        setHistoryState({ kind: "ready", key: historyKey, data });
        const maxPage = Math.max(1, Math.ceil(data.total / data.pageSize));
        if (historyPage > maxPage) setHistoryPage(maxPage);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const message =
          error instanceof Error && error.message
            ? error.message
            : "We couldn't load ticket history. Please try again.";
        setHistoryState({ kind: "error", key: historyKey, message });
      });
    return () => {
      cancelled = true;
    };
  }, [status, detailReady, selectedId, historyPage, historyKey]);

  const openCreate = () => {
    setCreateForm(EMPTY_CUSTOMER_FORM);
    setCustomerFormErrors({});
    setCreateFormError(null);
    setNotice(null);
    setCreateOpen(true);
  };

  const validateCreateForm = (): boolean => {
    const errors = validateCustomerForm(createForm);
    setCustomerFormErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (creating || !validateCreateForm()) return;
    setCreating(true);
    setCreateFormError(null);

    const input = customerFormToInput(createForm);

    try {
      const { customer } = await customersService.createCustomer(input);
      setCreateOpen(false);
      setNotice("Customer created.");
      // Ensure the new ACTIVE customer is discoverable: clear any search or
      // archived filter that would exclude it, reset to page 1, select it,
      // and refresh the list. It sorts first (createdAt DESC).
      setQuery("");
      setDebouncedQuery("");
      setShowArchived(false);
      setPage(1);
      setSelectedId(customer.customerId);
      setReloadKey((k) => k + 1);
    } catch (err) {
      if (err instanceof ApiError) {
        switch (err.code) {
          case "CUSTOMER_EMAIL_EXISTS":
            setCustomerFormErrors({ email: "A customer with this email already exists." });
            break;
          case "VALIDATION_ERROR":
            setCreateFormError("Please check the details and try again.");
            break;
          case "RATE_LIMITED":
            setCreateFormError("Too many requests. Please wait a moment and try again.");
            break;
          case "FORBIDDEN":
          case "NO_MEMBERSHIP":
            setCreateFormError("You don't have permission to create customers.");
            break;
          default:
            setCreateFormError(
              err.status >= 500
                ? "Something went wrong on our side. Please try again."
                : "We couldn't create the customer. Please try again."
            );
        }
      } else {
        setCreateFormError("We couldn't create the customer. Check your connection and try again.");
      }
    } finally {
      setCreating(false);
    }
  };

  const openEdit = () => {
    if (!detail || detail.status !== "ACTIVE" || !isOwner) return;
    setEditTarget(detail);
    setEditForm({
      name: detail.name,
      email: detail.email ?? "",
      phone: detail.phone ?? "",
      company: detail.company ?? "",
      notes: detail.notes ?? "",
    });
    setEditFieldErrors({});
    setEditFormError(null);
    setNotice(null);
    setEditOpen(true);
  };

  /** True when the submitted form differs from the target's stored values. */
  const editHasChanges = (target: CustomerDetail, form: CustomerFormValues): boolean => {
    const input = customerFormToInput(form);
    const norm = (v: string | null | undefined) => (v == null ? "" : v);
    // Backend lowercases email on write; compare case-insensitively so a
    // case-only edit is correctly detected as a no-op.
    return (
      input.name !== target.name ||
      norm(input.email).toLowerCase() !== norm(target.email).toLowerCase() ||
      norm(input.phone) !== norm(target.phone) ||
      norm(input.company) !== norm(target.company) ||
      norm(input.notes) !== norm(target.notes)
    );
  };

  const handleUpdate = async (e: FormEvent) => {
    e.preventDefault();
    if (editing || !editTarget) return;
    const errors = validateCustomerForm(editForm);
    setEditFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;

    if (!editHasChanges(editTarget, editForm)) {
      setEditOpen(false);
      setNotice("No changes to save.");
      return;
    }

    setEditing(true);
    setEditFormError(null);
    const input: CustomerUpdateInput = customerFormToInput(editForm);

    try {
      await customersService.updateCustomer(editTarget.customerId, input);
      setEditOpen(false);
      setNotice("Customer updated.");
      setDetailReloadKey((k) => k + 1);
      setReloadKey((k) => k + 1);
    } catch (err) {
      if (err instanceof ApiError) {
        switch (err.code) {
          case "CUSTOMER_EMAIL_EXISTS":
            setEditFieldErrors({ email: "A customer with this email already exists." });
            break;
          case "CUSTOMER_ARCHIVED":
            setEditOpen(false);
            setNotice("Archived customers cannot be edited. Restore the customer first.");
            setReloadKey((k) => k + 1);
            break;
          case "CUSTOMER_NOT_FOUND":
            setEditOpen(false);
            setNotice("This customer could not be found. The list has been refreshed.");
            setSelectedId(null);
            setReloadKey((k) => k + 1);
            break;
          case "VALIDATION_ERROR":
            setEditFormError("Please check the details and try again.");
            break;
          case "RATE_LIMITED":
            setEditFormError("Too many requests. Please wait a moment and try again.");
            break;
          case "FORBIDDEN":
          case "NO_MEMBERSHIP":
            setEditFormError("You don't have permission to edit customers.");
            break;
          default:
            setEditFormError(
              err.status >= 500
                ? "Something went wrong on our side. Please try again."
                : "We couldn't update the customer. Please try again."
            );
        }
      } else {
        setEditFormError("We couldn't update the customer. Check your connection and try again.");
      }
    } finally {
      setEditing(false);
    }
  };

  const openLifecycle = (kind: "archive" | "restore") => {
    if (!detail || !isOwner || lifecyclePending) return;
    if (kind === "archive" && detail.status !== "ACTIVE") return;
    if (kind === "restore" && detail.status !== "ARCHIVED") return;
    setNotice(null);
    setLifecycleError(null);
    setConfirmAction({ kind, customer: detail });
  };

  const handleLifecycleConfirm = async () => {
    if (!confirmAction || lifecyclePending) return;
    const { kind, customer } = confirmAction;
    setLifecyclePending(true);
    setLifecycleError(null);
    try {
      if (kind === "archive") {
        await customersService.archiveCustomer(customer.customerId);
      } else {
        await customersService.restoreCustomer(customer.customerId);
      }
      setConfirmAction(null);
      setNotice(kind === "archive" ? "Customer archived." : "Customer restored.");
      // Refresh detail and list; the keyed states show loading until the
      // fresh responses arrive, and selection re-syncs from the new list.
      setDetailReloadKey((k) => k + 1);
      setReloadKey((k) => k + 1);
    } catch (err) {
      if (err instanceof ApiError) {
        switch (err.code) {
          case "CUSTOMER_NOT_FOUND":
            setConfirmAction(null);
            setNotice("This customer could not be found. The list has been refreshed.");
            setSelectedId(null);
            setReloadKey((k) => k + 1);
            break;
          case "CUSTOMER_ALREADY_ARCHIVED":
          case "CUSTOMER_NOT_ARCHIVED":
          case "CUSTOMER_STATE_CONFLICT":
            setConfirmAction(null);
            setNotice("This customer changed while updating. The list has been refreshed.");
            setReloadKey((k) => k + 1);
            break;
          case "RATE_LIMITED":
            setLifecycleError("Too many requests. Please wait a moment and try again.");
            break;
          case "FORBIDDEN":
          case "NO_MEMBERSHIP":
            setConfirmAction(null);
            setNotice("You don't have permission to manage this customer.");
            break;
          default:
            setLifecycleError(
              err.status >= 500
                ? "Something went wrong on our side. Please try again."
                : "We couldn't update the customer. Please try again."
            );
        }
      } else {
        setLifecycleError("We couldn't update the customer. Check your connection and try again.");
      }
    } finally {
      setLifecyclePending(false);
    }
  };

  // Settled list/detail states only render when their request key matches the
  // current parameters — stale responses and errors can never appear under
  // new search, filter, page, selection, or reload values.
  const listSettled =
    (listState.kind === "ready" || listState.kind === "error") && listState.key === listKey
      ? listState
      : null;
  const listBusy = listSettled === null;
  const customers = listSettled?.kind === "ready" ? listSettled.data.customers : [];
  const totalPages =
    listSettled?.kind === "ready"
      ? Math.max(1, Math.ceil(listSettled.data.total / listSettled.data.pageSize))
      : 1;
  const showPagination = listSettled?.kind === "ready" && listSettled.data.total > listSettled.data.pageSize;

  const detailSettled =
    detailState.kind !== "idle" && detailState.key === detailKey;
  const detailBusy = selectedId !== null && !detailSettled;
  const detail =
    detailState.kind === "ready" && detailState.key === detailKey
      ? detailState.customer
      : null;
  const detailError =
    detailState.kind === "error" && detailState.key === detailKey
      ? detailState.error
      : null;

  const historySettled =
    historyKey !== null && historyState.key === historyKey ? historyState : null;
  const historyBusy = detail !== null && historySettled === null;
  const historyData = historySettled?.kind === "ready" ? historySettled.data : null;
  const historyRows = historyData?.tickets ?? [];
  const historyTotal = historyData?.total ?? 0;
  const historyPageCount = Math.max(1, Math.ceil(historyTotal / HISTORY_PAGE_SIZE));
  const historySafePage = Math.min(historyPage, historyPageCount);
  const historyRangeStart = historyTotal === 0 ? 0 : (historySafePage - 1) * HISTORY_PAGE_SIZE + 1;
  const historyRangeEnd = Math.min(historySafePage * HISTORY_PAGE_SIZE, historyTotal);

  const initials = user ? initialsOf(user.name) : "";

  return (
    <DashboardLayout
      title="Customers"
      showNotifications={false}
      agentView={isAgent}
      user={{
        name: user?.name ?? "",
        initials,
        roleLabel: isOwner ? "Owner" : "Support Agent",
        workspace: business?.name ?? "",
      }}
    >
      <div className="max-w-[1440px] w-full mx-auto flex flex-col gap-space-6">
        <section className="flex flex-col sm:flex-row sm:items-center justify-between gap-space-4">
          <div>
            <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-surface">Customer Directory</h1>
            <p className="font-body text-body-md text-secondary-text">View customer profiles, contact details, and complete support history.</p>
          </div>
          <div className="flex flex-col sm:flex-row sm:items-center gap-space-3 w-full sm:w-auto">
            {isOwner && (
              <Button size="sm" onClick={openCreate}>
                New customer
              </Button>
            )}
            {isOwner && (
              <label className="flex items-center gap-space-2 font-body text-body-md text-on-card cursor-pointer">
                <input
                  type="checkbox"
                  checked={showArchived}
                  onChange={(e) => {
                    setShowArchived(e.target.checked);
                    setPage(1);
                  }}
                  className="w-4 h-4 accent-primary"
                />
                Show archived
              </label>
            )}
            <div className="relative flex items-center w-full sm:w-72">
              <Search className="w-4 h-4 text-secondary-text absolute left-space-4 pointer-events-none" aria-hidden="true" />
              <input
                type="search"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(1);
                }}
                placeholder="Search customers by name or email..."
                aria-label="Search customers"
                className="w-full rounded border border-border bg-card pl-10 pr-space-4 py-space-2 font-body text-body-md text-on-card focus:border-primary focus:outline-none focus:ring-2 focus:ring-pale-blue"
              />
            </div>
          </div>
        </section>

        {notice && (
          <p role="status" className="rounded-md bg-status-resolved-bg px-space-4 py-space-2 font-body text-body-md text-status-resolved-text">
            {notice}
          </p>
        )}

        <section className="grid grid-cols-1 lg:grid-cols-12 gap-space-6 items-start">
          <div className="lg:col-span-7 rounded-md bg-card border border-border overflow-hidden overflow-x-auto">
            {listBusy && <LoadingState label="Loading customers…" />}
            {listSettled?.kind === "error" && (
              <ErrorState
                message="We couldn't load customers. Please try again."
                onRetry={() => setReloadKey((k) => k + 1)}
              />
            )}
            {listSettled?.kind === "ready" && customers.length === 0 && (
              <EmptyState
                title={debouncedQuery || showArchived ? "No customers found" : "No customers yet"}
                message={
                  debouncedQuery || showArchived
                    ? "Try a different search or check the archived filter."
                    : "Customers you add will appear here."
                }
              />
            )}
            {listSettled?.kind === "ready" && customers.length > 0 && (
              <table className="w-full text-left border-collapse">
                <thead className="bg-subtle border-b border-border">
                  <tr>
                    <th scope="col" className="px-space-4 py-space-2 font-support text-support-sm text-on-subtle">Customer</th>
                    <th scope="col" className="px-space-4 py-space-2 font-support text-support-sm text-on-subtle">Email</th>
                    <th scope="col" className="px-space-2 py-space-2 font-support text-support-sm text-on-subtle text-right">Tickets</th>
                    <th scope="col" className="px-space-4 py-space-2 font-support text-support-sm text-on-subtle">Last interaction</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {customers.map((c, i) => {
                    const isSel = c.customerId === selectedId;
                    const ci = initialsOf(c.name);
                    return (
                      <tr key={c.customerId} aria-selected={isSel} onClick={() => setSelectedId(c.customerId)} className={`${isSel ? "bg-pale-blue/30" : "hover:bg-surface"} cursor-pointer`}>
                        <td className="px-space-4 py-space-4">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedId(c.customerId);
                            }}
                            aria-label={`Select customer ${c.name}`}
                            className="flex items-center gap-space-2 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                          >
                            <span className={`w-8 h-8 rounded-full flex items-center justify-center font-support text-support-sm shrink-0 ${avatarTones[i % avatarTones.length]}`}>{ci}</span>
                            <span className="font-body text-body-medium text-on-card">{c.name}</span>
                            {c.status === "ARCHIVED" && <Badge tone="warning">Archived</Badge>}
                          </button>
                        </td>
                        <td className="px-space-4 py-space-4 font-body text-body-md text-on-card">{c.email ?? "—"}</td>
                        <td className="px-space-2 py-space-4 font-body text-body-medium text-on-card text-right tabular-nums">—</td>
                        <td className="px-space-4 py-space-4 font-support text-support-md text-on-card tabular-nums">—</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            {showPagination && (
              <div className="flex items-center justify-between px-space-4 py-space-3 border-t border-border">
                <span className="font-support text-support-sm text-secondary-text">
                  Page {listSettled?.kind === "ready" ? listSettled.data.page : page} of {totalPages} · {listSettled?.kind === "ready" ? listSettled.data.total : 0} customers
                </span>
                <div className="flex items-center gap-space-2">
                  <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                    Previous
                  </Button>
                  <Button variant="secondary" size="sm" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
                    Next
                  </Button>
                </div>
              </div>
            )}
          </div>

          <aside className="lg:col-span-5 rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-6">
            {selectedId === null && (
              <EmptyState title="No customer selected" message="Select a customer from the directory to view their profile." />
            )}
            {detailBusy && <LoadingState label="Loading customer…" />}
            {detailError !== null && (
              <ErrorState
                message={describeDetailError(detailError)}
                onRetry={() => setDetailReloadKey((k) => k + 1)}
              />
            )}
            {detail !== null && (
              <>
                <div className="flex items-start justify-between gap-space-4 pb-space-4 border-b border-border">
                  <div className="flex items-center gap-space-4">
                    <div className="w-12 h-12 rounded-full bg-primary text-on-primary flex items-center justify-center font-card text-card-heading">
                      {initialsOf(detail.name)}
                    </div>
                    <div>
                      <div className="flex items-center gap-space-2">
                        <h2 className="font-section text-section-heading text-on-card">{detail.name}</h2>
                        {detail.status === "ARCHIVED" && <Badge tone="warning">Archived</Badge>}
                      </div>
                      <p className="font-body text-body-md text-secondary-text">{detail.email ?? "—"}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-space-2 shrink-0">
                    {isOwner && detail.status === "ACTIVE" && (
                      <>
                        <Button variant="secondary" size="sm" onClick={openEdit}>
                          Edit
                        </Button>
                        <Button variant="secondary" size="sm" onClick={() => openLifecycle("archive")}>
                          Archive
                        </Button>
                      </>
                    )}
                    {isOwner && detail.status === "ARCHIVED" && (
                      <Button variant="secondary" size="sm" onClick={() => openLifecycle("restore")}>
                        Restore
                      </Button>
                    )}
                    <Link to={`/tickets/new?customerId=${detail.customerId}`} className="rounded border border-border bg-card px-space-2 py-1 font-support text-support-sm text-on-card hover:bg-subtle">New ticket</Link>
                  </div>
                </div>

                {(detail.phone || detail.company) && (
                  <div className="flex flex-col gap-space-1 -mt-space-2">
                    {detail.phone && <p className="font-body text-body-md text-on-card">{detail.phone}</p>}
                    {detail.company && <p className="font-body text-body-md text-secondary-text">{detail.company}</p>}
                  </div>
                )}

                {/* Internal notes: OWNER-only. AGENT never renders this section,
                    even if an unexpected response contained notes. */}
                {isOwner && detail.notes != null && detail.notes !== "" && (
                  <div className="flex flex-col gap-space-2 rounded border border-border p-space-4">
                    <h3 className="font-card text-card-heading text-on-card">Internal notes</h3>
                    <p className="font-body text-body-md text-on-card whitespace-pre-wrap">{detail.notes}</p>
                  </div>
                )}

                <div className="grid grid-cols-3 gap-space-4">
                  <div className="rounded bg-subtle p-space-2 text-center">
                    <span className="font-support text-support-sm text-on-subtle">Total tickets</span>
                    <p className="font-card text-card-heading text-on-subtle tabular-nums">{detail.ticketStats.total}</p>
                  </div>
                  <div className="rounded bg-subtle p-space-2 text-center">
                    <span className="font-support text-support-sm text-on-subtle">Open</span>
                    <p className="font-card text-card-heading text-primary tabular-nums">{detail.ticketStats.open}</p>
                  </div>
                  <div className="rounded bg-subtle p-space-2 text-center">
                    <span className="font-support text-support-sm text-on-subtle">Resolved</span>
                    <p className="font-card text-card-heading text-status-resolved-text tabular-nums">{detail.ticketStats.resolved}</p>
                  </div>
                </div>

                <div className="flex flex-col gap-space-2">
                  <h3 className="font-card text-card-heading text-on-card">Ticket history</h3>
                  <div className="rounded border border-border">
                    {historyBusy && <LoadingState label="Loading ticket history…" />}
                    {historySettled?.kind === "error" && (
                      <ErrorState
                        message={historySettled.message}
                        onRetry={() => setHistoryReloadKey((k) => k + 1)}
                      />
                    )}
                    {historySettled?.kind === "ready" && historyRows.length === 0 && (
                      <p className="p-space-4 font-body text-body-md text-secondary-text">
                        No tickets yet for this customer.
                      </p>
                    )}
                    {historySettled?.kind === "ready" && historyRows.length > 0 && (
                      <ul className="flex flex-col divide-y divide-border">
                        {historyRows.map((t) => (
                          <li key={t.ticketId} className="flex flex-col gap-space-1 p-space-3">
                            <div className="flex items-center justify-between gap-space-2">
                              <Link
                                to={`/tickets/${t.ticketId}`}
                                className="font-body text-body-medium text-primary tabular-nums hover:underline"
                              >
                                {t.reference}
                              </Link>
                              <span className="font-support text-support-sm text-secondary-text tabular-nums">
                                {formatDateTime(t.updatedAt)}
                              </span>
                            </div>
                            <p className="font-body text-body-md text-on-card">{t.subject}</p>
                            <div className="flex items-center gap-space-2">
                              <StatusPill status={toUiTicketStatus(t.status)} />
                              <PriorityBadge priority={toUiPriority(t.priority)} />
                              {t.category && (
                                <span className="font-support text-support-sm text-secondary-text">
                                  {TICKET_CATEGORY_LABELS[t.category]}
                                </span>
                              )}
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                    {historySettled?.kind === "ready" && historyTotal > HISTORY_PAGE_SIZE && (
                      <div className="flex items-center justify-between px-space-3 py-space-2 border-t border-border">
                        <span className="font-support text-support-sm text-secondary-text tabular-nums">
                          Showing {historyRangeStart}–{historyRangeEnd} of {historyTotal}
                        </span>
                        <div className="flex items-center gap-space-2">
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={historySafePage <= 1}
                            onClick={() => setHistoryPage((p) => Math.max(1, p - 1))}
                          >
                            Previous
                          </Button>
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={historySafePage >= historyPageCount}
                            onClick={() => setHistoryPage((p) => p + 1)}
                          >
                            Next
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}
          </aside>
        </section>
      </div>

      <Modal
        open={createOpen}
        onClose={() => !creating && setCreateOpen(false)}
        title="New customer"
        width="lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCreateOpen(false)} disabled={creating}>
              Cancel
            </Button>
            <Button type="submit" form="create-customer-form" disabled={creating}>
              {creating ? "Creating…" : "Create customer"}
            </Button>
          </>
        }
      >
        <form id="create-customer-form" onSubmit={handleCreate} className="flex flex-col gap-space-4" noValidate>
          {createFormError && (
            <p role="alert" className="rounded-md bg-status-urgent-bg px-space-4 py-space-2 font-body text-body-md text-status-urgent-text">
              {createFormError}
            </p>
          )}
          <CustomerFormFields
            prefix="create"
            form={createForm}
            errors={createFieldErrors}
            onChange={(field, value) => setCreateForm((f) => ({ ...f, [field]: value }))}
          />
        </form>
      </Modal>

      <Modal
        open={editOpen}
        onClose={() => !editing && setEditOpen(false)}
        title="Edit customer"
        width="lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditOpen(false)} disabled={editing}>
              Cancel
            </Button>
            <Button type="submit" form="edit-customer-form" disabled={editing}>
              {editing ? "Saving…" : "Save changes"}
            </Button>
          </>
        }
      >
        <form id="edit-customer-form" onSubmit={handleUpdate} className="flex flex-col gap-space-4" noValidate>
          {editFormError && (
            <p role="alert" className="rounded-md bg-status-urgent-bg px-space-4 py-space-2 font-body text-body-md text-status-urgent-text">
              {editFormError}
            </p>
          )}
          <CustomerFormFields
            prefix="edit"
            form={editForm}
            errors={editFieldErrors}
            onChange={(field, value) => setEditForm((f) => ({ ...f, [field]: value }))}
          />
        </form>
      </Modal>

      <Modal
        open={confirmAction !== null}
        onClose={() => !lifecyclePending && setConfirmAction(null)}
        title={confirmAction?.kind === "archive" ? "Archive customer" : "Restore customer"}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmAction(null)} disabled={lifecyclePending}>
              Cancel
            </Button>
            <Button
              variant={confirmAction?.kind === "archive" ? "danger" : "primary"}
              onClick={handleLifecycleConfirm}
              disabled={lifecyclePending}
            >
              {lifecyclePending
                ? confirmAction?.kind === "archive"
                  ? "Archiving…"
                  : "Restoring…"
                : confirmAction?.kind === "archive"
                  ? "Archive customer"
                  : "Restore customer"}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-space-3">
          {lifecycleError && (
            <p role="alert" className="rounded-md bg-status-urgent-bg px-space-4 py-space-2 font-body text-body-md text-status-urgent-text">
              {lifecycleError}
            </p>
          )}
          {confirmAction?.kind === "archive" ? (
            <p className="font-body text-body-md text-on-card">
              Archive <span className="font-medium">{confirmAction.customer.name}</span>? Archived customers
              are hidden from the active directory and become read-only until restored.
            </p>
          ) : (
            <p className="font-body text-body-md text-on-card">
              Restore <span className="font-medium">{confirmAction?.customer.name}</span>? The customer will
              return to the active directory.
            </p>
          )}
        </div>
      </Modal>
    </DashboardLayout>
  );
}
