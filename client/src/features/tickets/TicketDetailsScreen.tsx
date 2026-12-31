import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Lock, Pencil, Send } from "lucide-react";
import { DashboardLayout, agentUser } from "../../layouts/DashboardLayout";
import { Link } from "../../app/navigation";
import { Badge, PriorityBadge, StatusPill } from "../../components/ui/Badge";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/Feedback";
import { Input, Select, Textarea } from "../../components/ui/controls";
import { ApiError } from "../../services/api";
import { teamService } from "../../services/team";
import { ticketsService } from "../../services/tickets";
import { TicketConversation } from "./TicketConversation";
import { AttachmentList } from "../../components/attachments/AttachmentList";
import { AttachmentPicker } from "../../components/attachments/AttachmentPicker";
import { AttachmentUploadStatus } from "../../components/attachments/AttachmentUploadStatus";
import { DeleteAttachmentDialog } from "../../components/attachments/DeleteAttachmentDialog";
import { useTicketAttachments } from "../../hooks/useTicketAttachments";
import { useStagedUploads, type UploadFn } from "../../hooks/useStagedUploads";
import { uploadAttachment } from "../../services/attachments";
import type {
  TicketCategory,
  TicketDetail,
  TicketInternalNote,
  TicketPriority,
  TicketStatus,
} from "../../types/ticket";
import type { TeamAgent } from "../../types/team";
import type { ScreenProps } from "../../app/router";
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
  ticketEditFormDirty,
  ticketEditFormToInput,
  ticketToEditForm,
  validateTicketEditForm,
  type TicketEditFormValues,
} from "./ticketEditForm";

const NOTE_MAX_LENGTH = 5000;

type PendingField = "status" | "priority" | "assignee" | "edit" | "note";

type DetailState =
  | { kind: "loading"; key: string }
  | { kind: "error"; key: string; message: string; notFound: boolean }
  | { kind: "ready"; key: string; ticketId: string; ticket: TicketDetail };

type AgentsState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; agents: TeamAgent[] };

function detailError(err: unknown): { message: string; notFound: boolean } {
  if (err instanceof ApiError) {
    if (err.status === 404 || err.code === "TICKET_NOT_FOUND") {
      return { message: "This ticket doesn't exist or you don't have access to it.", notFound: true };
    }
    return { message: err.message, notFound: false };
  }
  if (err instanceof Error && err.message) {
    return { message: err.message, notFound: false };
  }
  return { message: "We couldn't load this ticket. Check your connection and try again.", notFound: false };
}

function isConflict(err: unknown): boolean {
  return err instanceof ApiError && err.code === "TICKET_STATE_CONFLICT";
}

/**
 * Union of local and server note lists keyed by noteId, sorted
 * chronologically. Local notes appended while a mutation was in flight
 * survive whole-ticket reconciliation (Stage 5C-6).
 */
function mergeTicketNotes(
  local: TicketInternalNote[],
  remote: TicketInternalNote[]
): TicketInternalNote[] {
  const byId = new Map<string, TicketInternalNote>();
  for (const note of remote) byId.set(note.noteId, note);
  for (const note of local) {
    if (!byId.has(note.noteId)) byId.set(note.noteId, note);
  }
  return [...byId.values()].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.noteId.localeCompare(b.noteId)
  );
}

/** Copies only the keys present in `patch` from `source` (field-scoped rollback). */
function snapshotFields(
  source: TicketDetail,
  patch: Partial<TicketDetail>
): Partial<TicketDetail> {
  const snapshot: Partial<TicketDetail> = {};
  for (const key of Object.keys(patch) as Array<keyof TicketDetail>) {
    (snapshot as Record<string, unknown>)[key] = source[key];
  }
  return snapshot;
}

function mutationErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.message;
  return fallback;
}

export default function TicketDetailsScreen({ params }: ScreenProps) {
  const ticketId = params.ticketId ?? "";
  const [reloadKey, setReloadKey] = useState(0);
  const requestKey = `${ticketId}:${reloadKey}`;

  const [detailState, setDetailState] = useState<DetailState>({ kind: "loading", key: "" });
  const [agentsState, setAgentsState] = useState<AgentsState>({ kind: "loading" });
  const [agentsReloadKey, setAgentsReloadKey] = useState(0);

  const [pendingFields, setPendingFields] = useState<ReadonlySet<PendingField>>(new Set());
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [editing, setEditing] = useState(false);
  const [editForm, setEditForm] = useState<TicketEditFormValues | null>(null);
  const [editAttempted, setEditAttempted] = useState(false);

  const [noteDraft, setNoteDraft] = useState("");

  // 6D.7 — staff attachment list/download/delete + note-attachment staging.
  const att = useTicketAttachments(ticketId);
  const noteUploads = useStagedUploads();
  const noteUploadFnsRef = useRef(new Map<string, UploadFn>());

  // Refs read by queued mutation jobs: latest screen identity, latest
  // confirmed ticket, mounted flag, synchronous pending guard, and the
  // serialized mutation queue itself.
  const screenRef = useRef({ ticketId, requestKey });
  const ticketRef = useRef<TicketDetail | null>(null);
  const mountedRef = useRef(true);
  const pendingRef = useRef<Set<PendingField>>(new Set());
  const pendingJobs = useRef<Array<() => Promise<void>>>([]);
  const drainingRef = useRef(false);

  useEffect(() => {
    screenRef.current = { ticketId, requestKey };
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pendingJobs.current = [];
    };
  }, []);

  const setPending = (field: PendingField, on: boolean) => {
    if (on) pendingRef.current.add(field);
    else pendingRef.current.delete(field);
    setPendingFields(new Set(pendingRef.current));
  };

  // Ticket fetch — keyed settled-state guards against stale responses.
  useEffect(() => {
    if (!ticketId) return;
    let cancelled = false;
    ticketsService
      .getTicket(ticketId)
      .then(({ ticket }) => {
        if (!cancelled) {
          ticketRef.current = ticket;
          setDetailState({ kind: "ready", key: requestKey, ticketId, ticket });
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          const { message, notFound } = detailError(error);
          setDetailState({ kind: "error", key: requestKey, message, notFound });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [ticketId, requestKey]);

  // Active agents for the assignee control — non-blocking on failure.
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
  }, [agentsReloadKey]);

  const visibleState = useMemo<DetailState>(
    () => {
      if (!ticketId) {
        return { kind: "error", key: requestKey, message: "", notFound: true };
      }
      return detailState.key === requestKey
        ? detailState
        : { kind: "loading", key: requestKey };
    },
    [detailState, requestKey, ticketId]
  );

  const ticket = visibleState.kind === "ready" ? visibleState.ticket : null;

  const patchTicket = (patch: Partial<TicketDetail>) => {
    setDetailState((prev) => {
      if (prev.kind !== "ready" || prev.ticketId !== screenRef.current.ticketId) return prev;
      const ticket = { ...prev.ticket, ...patch };
      ticketRef.current = ticket;
      return { ...prev, ticket };
    });
  };

  const replaceTicket = (updated: TicketDetail) => {
    setDetailState((prev) => {
      if (prev.kind !== "ready" || prev.ticketId !== screenRef.current.ticketId) return prev;
      // Merge notes by ID so notes appended while the mutation was in
      // flight are not lost; server data wins for shared fields.
      const ticket = { ...updated, notes: mergeTicketNotes(prev.ticket.notes, updated.notes) };
      ticketRef.current = ticket;
      return { ...prev, ticket };
    });
  };

  /**
   * Serialized mutation queue (Stage 5C-6): ticket mutations run one at a
   * time so whole-ticket optimistic snapshots and rollbacks can never
   * overwrite a concurrent mutation's confirmed state. Each job captures
   * the ticketId it was enqueued for and bails out if the screen moved to
   * a different ticket or unmounted; the ticketId guard on state writes
   * provides a second layer of stale-write protection.
   */
  const drainMutationQueue = async () => {
    drainingRef.current = true;
    try {
      while (pendingJobs.current.length > 0) {
        const job = pendingJobs.current.shift();
        if (job) await job();
      }
    } finally {
      drainingRef.current = false;
    }
  };

  const enqueueTicketMutation = (field: PendingField, job: () => Promise<void>) => {
    setPending(field, true);
    setActionError(null);
    pendingJobs.current.push(async () => {
      try {
        await job();
      } catch {
        // Jobs handle their own errors; the queue must never reject.
      } finally {
        setPending(field, false);
      }
    });
    // drainMutationQueue invokes the first job synchronously (its
    // pre-await prefix runs inside the caller's act/event), while later
    // jobs wait for the in-flight mutation to settle.
    if (!drainingRef.current) void drainMutationQueue();
  };

  /**
   * Shared immediate-mutation flow (D2): optimistic field patch → API call
   * → reconcile with the confirmed TicketDetail → field-scoped rollback +
   * error on failure. TICKET_STATE_CONFLICT refetches instead of
   * overwriting server state.
   */
  const runTicketMutation = (
    field: "status" | "priority",
    optimistic: (prev: TicketDetail) => Partial<TicketDetail>,
    call: () => Promise<{ ticket: TicketDetail }>,
    fallbackError: string
  ) => {
    if (!ticketRef.current || pendingRef.current.has(field)) return;
    const jobTicketId = ticketId;
    enqueueTicketMutation(field, async () => {
      if (!mountedRef.current || screenRef.current.ticketId !== jobTicketId) return;
      const previous = ticketRef.current;
      if (!previous) return;
      const patch = optimistic(previous);
      const rollback = snapshotFields(previous, patch);
      patchTicket(patch);
      try {
        const { ticket: updated } = await call();
        if (!mountedRef.current || screenRef.current.ticketId !== jobTicketId) return;
        replaceTicket(updated);
      } catch (err) {
        if (!mountedRef.current || screenRef.current.ticketId !== jobTicketId) return;
        patchTicket(rollback);
        if (isConflict(err)) {
          setNotice("This ticket was updated elsewhere. The latest version has been loaded.");
          setReloadKey((k) => k + 1);
        } else {
          setActionError(mutationErrorMessage(err, fallbackError));
        }
      }
    });
  };

  const handleStatusChange = (next: TicketStatus) => {
    if (!ticket || next === ticket.status) return;
    void runTicketMutation(
      "status",
      () => ({ status: next }),
      () => ticketsService.updateTicketStatus(ticketId, { status: next }),
      "Couldn't update the ticket status. Please try again."
    );
  };

  const handlePriorityChange = (next: TicketPriority) => {
    if (!ticket || next === ticket.priority) return;
    void runTicketMutation(
      "priority",
      () => ({ priority: next }),
      () => ticketsService.updateTicketPriority(ticketId, { priority: next }),
      "Couldn't update the ticket priority. Please try again."
    );
  };

  // Dedicated assignee handler so ASSIGNEE_NOT_FOUND can refresh the agent list.
  const submitAssignee = (nextId: string | null) => {
    if (!ticketRef.current || pendingRef.current.has("assignee")) return;
    const jobTicketId = ticketId;
    enqueueTicketMutation("assignee", async () => {
      if (!mountedRef.current || screenRef.current.ticketId !== jobTicketId) return;
      const previous = ticketRef.current;
      if (!previous) return;
      const agent =
        agentsState.kind === "ready"
          ? agentsState.agents.find((a) => a.membershipId === nextId)
          : undefined;
      const patch: Partial<TicketDetail> = {
        assignee: nextId
          ? {
              membershipId: nextId,
              userId:
                agent?.userId ??
                (previous.assignee?.membershipId === nextId
                  ? previous.assignee.userId
                  : ""),
              name: agent?.name ?? previous.assignee?.name ?? "",
            }
          : null,
      };
      const rollback = snapshotFields(previous, patch);
      patchTicket(patch);
      try {
        const { ticket: updated } = await ticketsService.assignTicket(jobTicketId, {
          assigneeId: nextId,
        });
        if (!mountedRef.current || screenRef.current.ticketId !== jobTicketId) return;
        replaceTicket(updated);
      } catch (err) {
        if (!mountedRef.current || screenRef.current.ticketId !== jobTicketId) return;
        patchTicket(rollback);
        if (isConflict(err)) {
          setNotice("This ticket was updated elsewhere. The latest version has been loaded.");
          setReloadKey((k) => k + 1);
        } else if (err instanceof ApiError && err.code === "ASSIGNEE_NOT_FOUND") {
          setActionError("That agent is no longer available. The agent list has been refreshed.");
          setAgentsReloadKey((k) => k + 1);
        } else {
          setActionError(mutationErrorMessage(err, "Couldn't update the assignee. Please try again."));
        }
      }
    });
  };

  const handleAssigneeSelect = (value: string) => {
    if (!ticket) return;
    const nextId = value === "" ? null : value;
    if (nextId === (ticket.assignee?.membershipId ?? null)) return;
    submitAssignee(nextId);
  };

  // ---- Edit form ----

  const startEditing = () => {
    if (!ticket) return;
    setEditForm(ticketToEditForm(ticket));
    setEditAttempted(false);
    setEditing(true);
    setActionError(null);
  };

  const cancelEditing = () => {
    setEditing(false);
    setEditForm(null);
    setEditAttempted(false);
  };

  const editErrors = editForm ? validateTicketEditForm(editForm) : {};
  const editDirty = ticket && editForm ? ticketEditFormDirty(editForm, ticket) : false;

  const saveEdit = () => {
    if (!ticket || !editForm || pendingRef.current.has("edit")) return;
    setEditAttempted(true);
    const errors = validateTicketEditForm(editForm);
    if (Object.keys(errors).length > 0) return;
    const payload = ticketEditFormToInput(editForm, ticket);
    if (Object.keys(payload).length === 0) {
      cancelEditing();
      return;
    }
    const jobTicketId = ticketId;
    enqueueTicketMutation("edit", async () => {
      try {
        const { ticket: updated } = await ticketsService.updateTicket(jobTicketId, payload);
        if (!mountedRef.current || screenRef.current.ticketId !== jobTicketId) return;
        replaceTicket(updated);
        cancelEditing();
      } catch (err) {
        if (!mountedRef.current || screenRef.current.ticketId !== jobTicketId) return;
        if (isConflict(err)) {
          setNotice("This ticket was updated elsewhere. The latest version has been loaded.");
          setReloadKey((k) => k + 1);
          cancelEditing();
        } else {
          // Draft is preserved — the form stays open with the user's input.
          setActionError(mutationErrorMessage(err, "Couldn't save changes. Please try again."));
        }
      }
    });
  };

  // ---- Internal notes ----

  const trimmedNote = noteDraft.trim();
  const canSubmitNote = trimmedNote.length > 0 && trimmedNote.length <= NOTE_MAX_LENGTH;

  const submitNote = async () => {
    if (!ticket || !canSubmitNote || pendingFields.has("note")) return;
    setPending("note", true);
    setActionError(null);
    try {
      const { note } = await ticketsService.addTicketNote(ticketId, { body: trimmedNote });
      // Confirmed server note — merge keeps chronological order and any
      // notes appended by an in-flight mutation response.
      setDetailState((prev) => {
        if (prev.kind !== "ready" || prev.ticketId !== screenRef.current.ticketId) return prev;
        const ticket = {
          ...prev.ticket,
          notes: mergeTicketNotes([...prev.ticket.notes, note], prev.ticket.notes),
        };
        ticketRef.current = ticket;
        return { ...prev, ticket };
      });
      setNoteDraft("");

      // 6D.7 D-B pattern for notes: upload staged files against the created
      // note id — one request per file, per-file idempotency keys.
      const queuedIds = new Set(
        noteUploads.items.filter((it) => it.status === "queued").map((it) => it.id)
      );
      if (queuedIds.size > 0) {
        const upload: UploadFn = (file, key) =>
          uploadAttachment(
            `/tickets/${encodeURIComponent(ticketId)}/notes/${encodeURIComponent(note.noteId)}/attachments`,
            file,
            key
          );
        for (const id of queuedIds) noteUploadFnsRef.current.set(id, upload);
        await noteUploads.uploadAll(upload, queuedIds);
        noteUploads.clearFinished();
        att.refresh();
      }
    } catch (err) {
      setActionError(mutationErrorMessage(err, "Couldn't add the note. Please try again."));
    } finally {
      setPending("note", false);
    }
  };

  // ---- Render ----

  const header = (
    <header className="h-16 bg-card border-b border-border px-space-4 lg:px-space-8 flex items-center justify-between gap-space-4 sticky top-0 z-20">
      <div className="flex items-center gap-space-4 min-w-0">
        <Link to="/tickets" className="inline-flex items-center gap-space-1 rounded border border-border px-space-2 py-1 font-body text-body-medium text-on-card hover:bg-subtle shrink-0">
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          <span>Inbox</span>
        </Link>
        <div className="flex items-center gap-space-2 min-w-0">
          {ticket && (
            <>
              <span className="font-body text-body-medium text-primary tabular-nums shrink-0">{ticket.reference}</span>
              <span className="font-card text-card-heading text-on-card truncate">{ticket.subject}</span>
            </>
          )}
        </div>
      </div>
      <div className="flex items-center gap-space-2 shrink-0">
        {ticket && <StatusPill status={toUiTicketStatus(ticket.status)} />}
        {ticket && ticket.status !== "RESOLVED" && (
          <button
            type="button"
            onClick={() => handleStatusChange("RESOLVED")}
            disabled={pendingFields.has("status")}
            className="rounded bg-status-resolved-bg border border-status-resolved text-status-resolved-text px-space-4 py-space-2 font-label text-label-lg hover:opacity-90 disabled:opacity-60"
          >
            {pendingFields.has("status") ? "Updating…" : "Mark resolved"}
          </button>
        )}
      </div>
    </header>
  );

  const notFound =
    visibleState.kind === "error" && visibleState.notFound ? visibleState : null;

  return (
    <DashboardLayout user={{ ...agentUser, badgeLabel: "Owner" }} headerContent={header}>
      <div className="max-w-[1440px] w-full mx-auto flex flex-col gap-space-4">
        {actionError && (
          <p className="rounded border border-status-urgent text-status-urgent-text bg-status-urgent-bg px-space-4 py-space-2 font-body text-body-md" role="alert">
            {actionError}
          </p>
        )}
        {att.actionError && (
          <p className="rounded border border-status-urgent text-status-urgent-text bg-status-urgent-bg px-space-4 py-space-2 font-body text-body-md" role="alert">
            {att.actionError}
          </p>
        )}
        {att.listState.kind === "error" && (
          <p className="rounded border border-border bg-subtle px-space-4 py-space-2 font-body text-body-md text-on-card" role="alert">
            {att.listState.message}
          </p>
        )}
        {notice && (
          <p className="rounded border border-border bg-subtle px-space-4 py-space-2 font-body text-body-md text-on-card" role="status">
            {notice}
          </p>
        )}
        {agentsState.kind === "error" && ticket && (
          <p className="font-support text-support-sm text-secondary-text" role="status">
            Couldn't load the agent list — assignment options may be incomplete.
          </p>
        )}

        {visibleState.kind === "loading" && <LoadingState label="Loading ticket…" />}

        {visibleState.kind === "error" && !visibleState.notFound && (
          <ErrorState message={visibleState.message} onRetry={() => setReloadKey((k) => k + 1)} />
        )}

        {notFound && (
          <EmptyState
            title="Ticket not found"
            message={notFound.message || "This ticket doesn't exist."}
            action={
              <Link to="/tickets" className="inline-flex items-center gap-space-2 rounded bg-primary text-on-primary px-space-4 py-space-2 font-label text-label-lg hover:bg-primary-hover">
                Back to inbox
              </Link>
            }
          />
        )}

        {ticket && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-space-6 items-start">
            <section className="lg:col-span-8 flex flex-col gap-space-6">
              {editing && editForm ? (
                <div className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4">
                  <h2 className="font-card text-card-heading text-on-card">Edit ticket</h2>
                  <label className="flex flex-col gap-space-1">
                    <span className="font-support text-support-sm text-secondary-text">Subject</span>
                    <Input
                      value={editForm.subject}
                      onChange={(e) => setEditForm({ ...editForm, subject: e.target.value })}
                      maxLength={200}
                      aria-label="Subject"
                      aria-describedby={editAttempted && editErrors.subject ? "edit-subject-error" : undefined}
                    />
                    {editAttempted && editErrors.subject && (
                      <span id="edit-subject-error" className="font-support text-support-sm text-status-urgent-text" role="alert">{editErrors.subject}</span>
                    )}
                  </label>
                  <label className="flex flex-col gap-space-1">
                    <span className="font-support text-support-sm text-secondary-text">Description</span>
                    <Textarea
                      rows={6}
                      value={editForm.description}
                      onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
                      maxLength={10000}
                      aria-label="Description"
                      aria-describedby={editAttempted && editErrors.description ? "edit-description-error" : undefined}
                    />
                    {editAttempted && editErrors.description && (
                      <span id="edit-description-error" className="font-support text-support-sm text-status-urgent-text" role="alert">{editErrors.description}</span>
                    )}
                  </label>
                  <label className="flex flex-col gap-space-1">
                    <span className="font-support text-support-sm text-secondary-text">Category</span>
                    <Select
                      value={editForm.category}
                      onChange={(e) => setEditForm({ ...editForm, category: e.target.value as TicketCategory | "" })}
                      aria-label="Category"
                    >
                      <option value="">None</option>
                      {TICKET_CATEGORY_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>{o.label}</option>
                      ))}
                    </Select>
                  </label>
                  <div className="flex items-center justify-end gap-space-2 pt-space-2 border-t border-border">
                    <button
                      type="button"
                      onClick={cancelEditing}
                      className="rounded border border-border bg-card px-space-4 py-space-2 font-label text-label-lg text-on-card hover:bg-subtle"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => void saveEdit()}
                      disabled={!editDirty || pendingFields.has("edit")}
                      className="rounded bg-primary text-on-primary px-space-4 py-space-2 font-label text-label-lg hover:bg-primary-hover disabled:opacity-60"
                    >
                      {pendingFields.has("edit") ? "Saving…" : "Save changes"}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-2">
                  <div className="flex flex-wrap items-center justify-between gap-space-2">
                    <div className="flex items-center gap-space-2">
                      <span className="font-support text-support-sm text-secondary-text tabular-nums">{ticket.reference}</span>
                      <PriorityBadge priority={toUiPriority(ticket.priority)} />
                      <Badge tone="neutral">
                        {ticket.category ? TICKET_CATEGORY_LABELS[ticket.category] : "—"}
                      </Badge>
                    </div>
                    <div className="flex items-center gap-space-3">
                      <span className="font-support text-support-sm text-secondary-text tabular-nums">
                        Created {formatDateTime(ticket.createdAt)}
                      </span>
                      <button
                        type="button"
                        onClick={startEditing}
                        className="inline-flex items-center gap-space-1 rounded border border-border px-space-2 py-1 font-body text-body-medium text-on-card hover:bg-subtle"
                      >
                        <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Edit</span>
                      </button>
                    </div>
                  </div>
                  <h1 className="font-section text-section-heading text-on-card">{ticket.subject}</h1>
                  <p className="font-body text-body-md text-secondary-text">
                    Reported by <span className="text-on-card font-medium">{ticket.customer.name}</span>
                    {ticket.customer.email ? ` (${ticket.customer.email})` : ""}
                  </p>
                </div>
              )}

              <div className="flex flex-col gap-space-4">
                <article className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-2">
                  <header className="flex items-center justify-between gap-space-2">
                    <span className="font-body text-body-medium text-on-card">Ticket description</span>
                    <span className="font-support text-support-sm text-secondary-text tabular-nums">
                      {formatDateTime(ticket.createdAt)}
                    </span>
                  </header>
                  <p className="font-body text-body-md text-on-card max-w-prose whitespace-pre-wrap">{ticket.description}</p>
                </article>

                <TicketConversation
                  key={ticket.ticketId}
                  ticketId={ticket.ticketId}
                  attachments={att.attachments}
                  onRefreshAttachments={att.refresh}
                  onDownloadAttachment={att.download}
                  onDeleteRequest={att.requestDelete}
                  downloadingId={att.downloadingId}
                  deletingId={att.deletingId}
                />

                {ticket.notes.map((note) => (
                  <article key={note.noteId} className="rounded-md bg-note-bg border border-note-border p-space-6 flex flex-col gap-space-2">
                    <header className="flex items-center justify-between gap-space-2">
                      <div className="flex items-center gap-space-2">
                        <span className="inline-flex items-center gap-space-1 rounded-full bg-card border border-note-border px-space-2 py-0.5 font-support text-support-sm text-note-text">
                          <Lock className="w-3 h-3" aria-hidden="true" />
                          <span>Internal note · Private to team</span>
                        </span>
                        <span className="font-body text-body-medium text-note-text">
                          {note.author?.name ?? "Unknown author"}
                        </span>
                      </div>
                      <span className="font-support text-support-sm text-note-text tabular-nums">
                        {formatDateTime(note.createdAt)}
                      </span>
                    </header>
                    <p className="font-body text-body-md text-note-text max-w-prose whitespace-pre-wrap">{note.body}</p>
                    {(() => {
                      const noteAtts = att.noteAttachments(note.noteId);
                      return noteAtts.length > 0 ? (
                        <AttachmentList
                          attachments={noteAtts}
                          audience="staff"
                          onDownload={(a) => {
                            if ("parentType" in a) void att.download(a);
                          }}
                          onDeleteRequest={(a) => {
                            if ("parentType" in a) att.requestDelete(a);
                          }}
                          deletingId={att.deletingId}
                          downloadingId={att.downloadingId}
                          label="Note attachments"
                        />
                      ) : null;
                    })()}
                  </article>
                ))}
              </div>

              <div className="rounded-md bg-card border border-border overflow-hidden">
                <div className="px-space-4 py-space-2 bg-subtle border-b border-border flex items-center gap-space-2">
                  <Lock className="w-3.5 h-3.5 text-secondary-text" aria-hidden="true" />
                  <span className="font-body text-body-medium text-on-card">Internal note · Private to team</span>
                </div>
                <div className="p-space-4 flex flex-col gap-space-4">
                  <Textarea
                    rows={4}
                    value={noteDraft}
                    onChange={(e) => setNoteDraft(e.target.value)}
                    maxLength={NOTE_MAX_LENGTH}
                    placeholder="Write an internal note for your team..."
                    aria-label="Internal note"
                  />
                  {noteUploads.items.length > 0 && (
                    <AttachmentUploadStatus
                      items={noteUploads.items}
                      onRetry={(id) => {
                        const fn = noteUploadFnsRef.current.get(id);
                        if (fn) void noteUploads.retryItem(id, fn);
                      }}
                    />
                  )}
                  <div className="flex items-center justify-between gap-space-4">
                    <span className="flex items-center gap-space-3">
                      <AttachmentPicker
                        staged={noteUploads.items
                          .filter((it) => it.status === "queued")
                          .map(({ id, file, idempotencyKey }) => ({ id, file, idempotencyKey }))}
                        onStage={noteUploads.stageFiles}
                        onRemove={noteUploads.removeStaged}
                        disabled={noteUploads.isUploading}
                        ariaLabel="Attach files to internal note"
                      />
                      <span className="font-support text-support-sm text-secondary-text tabular-nums">
                        {noteDraft.length}/{NOTE_MAX_LENGTH}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => void submitNote()}
                      disabled={!canSubmitNote || pendingFields.has("note")}
                      className="inline-flex items-center gap-space-2 rounded bg-primary text-on-primary px-space-4 py-space-2 font-label text-label-lg hover:bg-primary-hover disabled:opacity-60"
                    >
                      <Send className="w-4 h-4" aria-hidden="true" />
                      <span>{pendingFields.has("note") ? "Adding…" : "Add note"}</span>
                    </button>
                  </div>
                </div>
              </div>
            </section>

            <aside className="lg:col-span-4 flex flex-col gap-space-6">
              <div className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4">
                <h2 className="font-card text-card-heading text-on-card">Ticket details</h2>
                <div className="flex flex-col gap-space-4">
                  <label className="flex flex-col gap-space-1">
                    <span className="font-support text-support-sm text-secondary-text">Status</span>
                    <Select
                      value={ticket.status}
                      onChange={(e) => handleStatusChange(e.target.value as TicketStatus)}
                      disabled={pendingFields.has("status")}
                      aria-label="Status"
                    >
                      {TICKET_STATUS_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>{o.label}</option>
                      ))}
                    </Select>
                  </label>
                  <label className="flex flex-col gap-space-1">
                    <span className="font-support text-support-sm text-secondary-text">Priority</span>
                    <Select
                      value={ticket.priority}
                      onChange={(e) => handlePriorityChange(e.target.value as TicketPriority)}
                      disabled={pendingFields.has("priority")}
                      aria-label="Priority"
                    >
                      {TICKET_PRIORITY_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>{o.label}</option>
                      ))}
                    </Select>
                  </label>
                  <label className="flex flex-col gap-space-1">
                    <span className="font-support text-support-sm text-secondary-text">Assignee</span>
                    <Select
                      value={ticket.assignee?.membershipId ?? ""}
                      onChange={(e) => handleAssigneeSelect(e.target.value)}
                      disabled={pendingFields.has("assignee") || agentsState.kind === "loading"}
                      aria-label="Assignee"
                    >
                      <option value="">Unassigned</option>
                      {agentsState.kind === "ready" &&
                        agentsState.agents.map((agent) => (
                          <option key={agent.membershipId} value={agent.membershipId}>
                            {agent.name}
                          </option>
                        ))}
                      {ticket.assignee &&
                        !(agentsState.kind === "ready" &&
                          agentsState.agents.some((a) => a.membershipId === ticket.assignee?.membershipId)) && (
                          <option value={ticket.assignee.membershipId}>
                            {ticket.assignee.name}
                          </option>
                        )}
                    </Select>
                  </label>
                  <div className="flex items-center justify-between pt-space-2 border-t border-border">
                    <span className="font-support text-support-sm text-secondary-text">Category</span>
                    <span className="font-body text-body-medium text-on-card">
                      {ticket.category ? TICKET_CATEGORY_LABELS[ticket.category] : "—"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="font-support text-support-sm text-secondary-text">Created date</span>
                    <span className="font-body text-body-md text-on-card tabular-nums">{formatDate(ticket.createdAt)}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="font-support text-support-sm text-secondary-text">Last updated</span>
                    <span className="font-body text-body-md text-on-card tabular-nums">{formatDateTime(ticket.updatedAt)}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="font-support text-support-sm text-secondary-text">Created by</span>
                    <span className="font-body text-body-md text-on-card">{ticket.creator?.name ?? "—"}</span>
                  </div>
                </div>
              </div>

              <div className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4">
                <h2 className="font-card text-card-heading text-on-card">Customer</h2>
                <div className="flex items-center gap-space-4">
                  <div className="w-10 h-10 rounded-full bg-pale-blue text-on-pale-blue flex items-center justify-center font-body text-body-medium">
                    {ticket.customer.name
                      .split(/\s+/)
                      .filter(Boolean)
                      .map((w) => w[0])
                      .join("")
                      .slice(0, 2)
                      .toUpperCase()}
                  </div>
                  <div>
                    <p className="font-body text-body-medium text-on-card">{ticket.customer.name}</p>
                    {ticket.customer.email && (
                      <p className="font-support text-support-md text-secondary-text">{ticket.customer.email}</p>
                    )}
                  </div>
                </div>
                <div>
                  <Link to="/customers" className="font-support text-support-sm text-primary hover:underline">
                    View profile
                  </Link>
                </div>
              </div>
            </aside>
          </div>
        )}
      </div>

      <DeleteAttachmentDialog
        attachment={att.pendingDelete}
        onClose={att.closeDelete}
        onConfirm={att.confirmDelete}
      />
    </DashboardLayout>
  );
}
