import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, Check, Loader2, Upload } from "lucide-react";
import { DashboardLayout } from "../../layouts/DashboardLayout";
import { Link, useNavigate, useSearchParams } from "../../app/navigation";
import { useAuth } from "../../app/providers/AuthProvider";
import { Input, Select, Textarea } from "../../components/ui/controls";
import { ApiError } from "../../services/api";
import { customersService } from "../../services/customers";
import { teamService } from "../../services/team";
import { ticketsService } from "../../services/tickets";
import type { CustomerListItem } from "../../types/customer";
import type { TeamAgent } from "../../types/team";
import { TICKET_CATEGORY_OPTIONS } from "../../utils/ticketDisplay";
import { TicketCustomerPicker } from "./TicketCustomerPicker";
import {
  EMPTY_TICKET_FORM,
  TICKET_FIELD_LIMITS,
  ticketFormToInput,
  validateTicketForm,
  type TicketFormErrors,
  type TicketFormValues,
} from "./ticketForm";

const labelClass = "flex flex-col gap-space-1 font-body text-body-medium text-on-card";
const SEARCH_DEBOUNCE_MS = 300;
const CUSTOMER_PAGE_SIZE = 20;

type CustomerSearchState =
  | { kind: "loading"; key: string }
  | { kind: "error"; key: string; message: string }
  | { kind: "ready"; key: string; customers: CustomerListItem[] };

type AgentsState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; agents: TeamAgent[] };

function initialsOf(name: string | null | undefined): string {
  if (!name) return "?";
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

function customerErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 404) return "That customer no longer exists. Please select another customer.";
    if (err.status >= 500) return "Something went wrong on our side. Please try again.";
  }
  return "We couldn't search customers. Check your connection and try again.";
}

export default function CreateTicketScreen() {
  const navigate = useNavigate();
  const searchParams = useSearchParams();
  const prefillCustomerId = searchParams.get("customerId");
  const { user } = useAuth();

  const [customerQuery, setCustomerQuery] = useState("");
  const [debouncedCustomerQuery, setDebouncedCustomerQuery] = useState("");
  const [customerReloadKey, setCustomerReloadKey] = useState(0);
  const [customerState, setCustomerState] = useState<CustomerSearchState>({
    kind: "loading",
    key: "",
  });

  const [selectedCustomer, setSelectedCustomer] = useState<CustomerListItem | null>(null);
  const [prefillNotice, setPrefillNotice] = useState<string | null>(null);
  const prefillHandled = useRef(false);

  const [agentsState, setAgentsState] = useState<AgentsState>({ kind: "loading" });

  const [form, setForm] = useState<TicketFormValues>(EMPTY_TICKET_FORM);
  const [fieldErrors, setFieldErrors] = useState<TicketFormErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [customerError, setCustomerError] = useState<string | null>(null);
  const [assigneeError, setAssigneeError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const redirectTimer = useRef<number | undefined>(undefined);

  // Clear the pending success redirect if the screen unmounts first.
  useEffect(() => {
    return () => window.clearTimeout(redirectTimer.current);
  }, []);

  const searchKey = `${debouncedCustomerQuery}:${customerReloadKey}`;
  const visibleCustomerState: CustomerSearchState =
    customerState.key === searchKey
      ? customerState
      : { kind: "loading", key: searchKey };

  useEffect(() => {
    const t = setTimeout(() => setDebouncedCustomerQuery(customerQuery.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [customerQuery]);

  useEffect(() => {
    let cancelled = false;
    customersService
      .listCustomers({
        q: debouncedCustomerQuery || undefined,
        page: 1,
        pageSize: CUSTOMER_PAGE_SIZE,
      })
      .then((data) => {
        if (cancelled) return;
        setCustomerState({ kind: "ready", key: searchKey, customers: data.customers });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setCustomerState({
          kind: "error",
          key: searchKey,
          message: customerErrorMessage(error),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [debouncedCustomerQuery, customerReloadKey, searchKey]);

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

  // ?customerId= prefill — only ACTIVE customers may be preselected.
  useEffect(() => {
    if (prefillHandled.current || !prefillCustomerId) return;
    prefillHandled.current = true;
    let cancelled = false;
    customersService
      .getCustomerById(prefillCustomerId)
      .then(({ customer }) => {
        if (cancelled) return;
        if (customer.status === "ACTIVE") {
          setSelectedCustomer(customer);
          setForm((prev) => ({
            ...prev,
            customerId: customer.customerId,
            customerName: customer.name,
            customerEmail: customer.email ?? "",
          }));
        } else {
          setPrefillNotice("The linked customer is archived and can't receive new tickets.");
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        // Only a genuine 404 means the customer doesn't exist; network and
        // server failures get a distinct retrieval message.
        if (error instanceof ApiError && error.status === 404) {
          setPrefillNotice("The linked customer could not be found.");
        } else {
          setPrefillNotice("The linked customer could not be loaded. Check your connection and try again.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [prefillCustomerId]);

  const selectCustomer = (customer: CustomerListItem) => {
    setSelectedCustomer(customer);
    setCustomerQuery("");
    setCustomerError(null);
    setFieldErrors((prev) => ({ ...prev, customerId: undefined }));
    setForm((prev) => ({
      ...prev,
      customerId: customer.customerId,
      customerName: customer.name,
      customerEmail: customer.email ?? "",
    }));
  };

  const clearCustomer = () => {
    setSelectedCustomer(null);
    setForm((prev) => ({ ...prev, customerId: "", customerName: "", customerEmail: "" }));
  };

  const setField = <K extends keyof TicketFormValues>(key: K, value: TicketFormValues[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    if (key === "subject" || key === "description") {
      setFieldErrors((prev) => ({ ...prev, [key]: undefined }));
    }
  };

  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSubmitting) return;

    const errors = validateTicketForm(form);
    setFieldErrors(errors);
    setFormError(null);
    setCustomerError(null);
    setAssigneeError(null);
    if (Object.keys(errors).length > 0) return;

    setIsSubmitting(true);
    try {
      await ticketsService.createTicket(ticketFormToInput(form));
      setSubmitted(true);
      redirectTimer.current = window.setTimeout(() => navigate("/tickets"), 1500);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === "CUSTOMER_ARCHIVED") {
          setCustomerError("This customer is archived and can't receive new tickets.");
          clearCustomer();
        } else if (err.code === "CUSTOMER_NOT_FOUND") {
          setCustomerError("That customer no longer exists. Please select another customer.");
          clearCustomer();
        } else if (err.code === "ASSIGNEE_NOT_FOUND") {
          setAssigneeError(
            "That agent is no longer available. Choose another assignee or leave the ticket unassigned."
          );
          setField("assigneeId", "");
        } else {
          setFormError(err.message || "We couldn't create the ticket. Please try again.");
        }
      } else {
        setFormError("We couldn't create the ticket. Check your connection and try again.");
      }
      setIsSubmitting(false);
    }
  };

  const header = (
    <header className="h-16 bg-card border-b border-border px-space-4 lg:px-space-8 flex items-center justify-between gap-space-4 sticky top-0 z-20">
      <div className="flex items-center gap-space-4">
        <Link to="/tickets" className="inline-flex items-center gap-space-1 rounded border border-border px-space-2 py-1 font-body text-body-medium text-on-card hover:bg-subtle">
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          <span>Back</span>
        </Link>
        <span className="font-card text-card-heading text-on-card">Create Ticket</span>
      </div>
      <div className="flex items-center gap-space-2">
        <div className="w-8 h-8 rounded-full bg-primary-navy text-on-primary-navy flex items-center justify-center font-support text-support-sm">
          {initialsOf(user?.name)}
        </div>
        <span className="hidden sm:inline font-body text-body-medium text-on-card">
          {user?.name ?? ""}
        </span>
      </div>
    </header>
  );

  return (
    <DashboardLayout headerContent={header} navSections={["workspace", "people"]}>
      <div className="max-w-3xl w-full mx-auto flex flex-col gap-space-6">
        <header>
          <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-surface">Create support ticket</h1>
          <p className="font-body text-body-md text-secondary-text">Log a new customer issue manually on behalf of a caller or email inquiry.</p>
        </header>

        {submitted ? (
          <div className="rounded-md bg-card border border-border p-space-8 flex flex-col items-center gap-space-3 text-center" role="status">
            <span className="w-12 h-12 rounded-full bg-status-resolved-bg text-status-resolved-text flex items-center justify-center"><Check className="w-6 h-6" aria-hidden="true" /></span>
            <h2 className="font-card text-card-heading text-on-card">Ticket created</h2>
            <p className="font-body text-body-md text-secondary-text">Redirecting you to the ticket inbox…</p>
          </div>
        ) : (
        <form className="rounded-md bg-card border border-border p-space-6 lg:p-space-8 flex flex-col gap-space-6" onSubmit={onSubmit} noValidate>
          {prefillNotice && (
            <p className="rounded border border-border bg-surface px-space-3 py-space-2 font-body text-body-medium text-secondary-text" role="status">
              {prefillNotice}
            </p>
          )}
          {formError && (
            <p className="rounded border border-status-urgent/40 bg-status-urgent/10 px-space-3 py-space-2 font-body text-body-medium text-status-urgent" role="alert">
              {formError}
            </p>
          )}

          <div className="flex flex-col gap-space-4 pb-space-6 border-b border-border">
            <h2 className="font-card text-card-heading text-on-card">Customer details</h2>
            <div className="flex flex-col gap-space-1">
              <span id="ticket-customer-label" className="font-body text-body-medium text-on-card">
                Customer <span className="text-status-urgent" aria-hidden="true">*</span>
              </span>
              <TicketCustomerPicker
                id="ticket-customer"
                labelledBy="ticket-customer-label"
                describedBy={
                  [
                    fieldErrors.customerId ? "ticket-customer-error" : null,
                    customerError ? "ticket-customer-api-error" : null,
                  ]
                    .filter(Boolean)
                    .join(" ") || undefined
                }
                required
                query={customerQuery}
                onQueryChange={setCustomerQuery}
                customers={visibleCustomerState.kind === "ready" ? visibleCustomerState.customers : []}
                loading={visibleCustomerState.kind === "loading"}
                error={visibleCustomerState.kind === "error" ? visibleCustomerState.message : null}
                onRetry={() => setCustomerReloadKey((k) => k + 1)}
                selected={selectedCustomer}
                onSelect={selectCustomer}
                onClear={clearCustomer}
              />
              {fieldErrors.customerId && (
                <p id="ticket-customer-error" className="font-support text-support-sm text-status-urgent" role="alert">
                  {fieldErrors.customerId}
                </p>
              )}
              {customerError && (
                <p id="ticket-customer-api-error" className="font-support text-support-sm text-status-urgent" role="alert">
                  {customerError}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-col gap-space-4">
            <h2 className="font-card text-card-heading text-on-card">Issue details</h2>
            <div className="flex flex-col gap-space-1">
              <label htmlFor="ticket-subject" className={labelClass}>
                <span>Ticket subject <span className="text-status-urgent" aria-hidden="true">*</span></span>
                <Input
                  id="ticket-subject"
                  type="text"
                  maxLength={TICKET_FIELD_LIMITS.subject}
                  placeholder="Brief summary of the customer's issue"
                  value={form.subject}
                  onChange={(e) => setField("subject", e.target.value)}
                  aria-required
                  aria-invalid={Boolean(fieldErrors.subject)}
                  aria-describedby={fieldErrors.subject ? "ticket-subject-error" : undefined}
                />
              </label>
              {fieldErrors.subject && (
                <p id="ticket-subject-error" className="font-support text-support-sm text-status-urgent" role="alert">
                  {fieldErrors.subject}
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-space-4">
              <label className={labelClass}>
                <span>Category</span>
                <Select
                  value={form.category}
                  onChange={(e) => setField("category", e.target.value as TicketFormValues["category"])}
                >
                  <option value="">None</option>
                  {TICKET_CATEGORY_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </Select>
              </label>
              <div className="flex flex-col gap-space-1">
                <label htmlFor="ticket-assignee" className={labelClass}>
                  <span>Assign agent <span className="text-secondary-text font-normal">(optional)</span></span>
                  <Select
                    id="ticket-assignee"
                    value={form.assigneeId}
                    onChange={(e) => setField("assigneeId", e.target.value)}
                    disabled={agentsState.kind === "loading"}
                    aria-invalid={Boolean(assigneeError)}
                    aria-describedby={assigneeError ? "ticket-assignee-error" : undefined}
                  >
                    <option value="">
                      {agentsState.kind === "loading" ? "Loading agents…" : "Unassigned"}
                    </option>
                    {agentsState.kind === "ready" &&
                      agentsState.agents.map((agent) => (
                        <option key={agent.membershipId} value={agent.membershipId}>
                          {agent.name}
                        </option>
                      ))}
                  </Select>
                </label>
                {agentsState.kind === "error" && (
                  <p className="font-support text-support-sm text-secondary-text" role="status">
                    Couldn't load agents — you can still create an unassigned ticket.
                  </p>
                )}
                {assigneeError && (
                  <p id="ticket-assignee-error" className="font-support text-support-sm text-status-urgent" role="alert">
                    {assigneeError}
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-col gap-space-1">
              <label htmlFor="ticket-description" className={labelClass}>
                <span>Description <span className="text-status-urgent" aria-hidden="true">*</span></span>
                <Textarea
                  id="ticket-description"
                  rows={5}
                  maxLength={TICKET_FIELD_LIMITS.description}
                  placeholder="Include order numbers, error messages, or steps already discussed with the customer..."
                  value={form.description}
                  onChange={(e) => setField("description", e.target.value)}
                  aria-required
                  aria-invalid={Boolean(fieldErrors.description)}
                  aria-describedby={fieldErrors.description ? "ticket-description-error" : undefined}
                />
              </label>
              {fieldErrors.description && (
                <p id="ticket-description-error" className="font-support text-support-sm text-status-urgent" role="alert">
                  {fieldErrors.description}
                </p>
              )}
            </div>

            <div className="rounded border border-dashed border-border-strong bg-surface p-space-4 flex items-center justify-between gap-space-4">
              <div className="flex items-center gap-space-2">
                <Upload className="w-5 h-5 text-secondary-text" aria-hidden="true" />
                <div>
                  <p className="font-body text-body-medium text-on-surface">Attach supporting files <span className="text-secondary-text font-normal">(optional)</span></p>
                  <p className="font-support text-support-sm text-secondary-text">PDF, PNG, or JPG up to 10 MB</p>
                </div>
              </div>
              <button type="button" disabled title="File attachments are coming soon" className="rounded border border-border bg-card px-space-4 py-space-2 font-label text-label-lg text-secondary-text cursor-not-allowed opacity-60">
                Browse files <span className="font-support text-support-sm">(soon)</span>
              </button>
            </div>
          </div>

          <div className="pt-space-4 border-t border-border flex items-center justify-end gap-space-2">
            <Link to="/tickets" className="rounded border border-border bg-card px-space-4 py-space-2 font-label text-label-lg text-on-card hover:bg-subtle">Cancel</Link>
            <button
              type="submit"
              disabled={isSubmitting}
              className="inline-flex items-center gap-space-2 rounded bg-primary text-on-primary px-space-6 py-space-2 font-label text-label-lg hover:bg-primary-hover disabled:opacity-60 disabled:pointer-events-none"
            >
              {isSubmitting ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Check className="w-4 h-4" aria-hidden="true" />
              )}
              <span>{isSubmitting ? "Creating…" : "Create ticket"}</span>
            </button>
          </div>
        </form>
        )}
      </div>
    </DashboardLayout>
  );
}
