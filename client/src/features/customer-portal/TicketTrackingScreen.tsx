import { useEffect, useRef, useState } from "react";
import { LogOut, RefreshCw } from "lucide-react";
import { CustomerPortalLayout } from "../../layouts/CustomerPortalLayout";
import { Link } from "../../app/navigation";
import { StatusBadge } from "../../components/ui/Badge";
import { ErrorState, LoadingState } from "../../components/ui/Feedback";
import { ApiError } from "../../services/api";
import { portalService } from "../../services/portal";
import type {
  ConversationMessage,
  MessagePagination,
  PortalTicket,
} from "../../types/message";
import type { TicketCategory } from "../../types/ticket";
import type { ScreenProps } from "../../app/router";
import { formatDateTime } from "../../utils/dates";
import { TICKET_CATEGORY_LABELS, toUiTicketStatus } from "../../utils/ticketDisplay";
import {
  ConversationMessageList,
  MessageComposer,
} from "../../components/conversation/ConversationThread";
import { AttachmentList } from "../../components/attachments/AttachmentList";
import { AttachmentPicker } from "../../components/attachments/AttachmentPicker";
import { AttachmentUploadStatus } from "../../components/attachments/AttachmentUploadStatus";
import { attachmentsService, downloadAttachment, uploadAttachment } from "../../services/attachments";
import { useStagedUploads, type UploadFn } from "../../hooks/useStagedUploads";
import type { PortalAttachment } from "../../types/attachment";

const PAGE_SIZE = 20;
const SENDER_LABELS = { customer: "You", staff: "Support team" } as const;

type ScreenState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "expired" }
  | { kind: "ready" };

function loadError(err: unknown): { state: "error" | "expired"; message: string } {
  if (err instanceof ApiError) {
    if (err.status === 401) {
      return {
        state: "expired",
        message: "Your secure session has expired or is no longer valid.",
      };
    }
    if (err.status === 404) {
      return {
        state: "error",
        message: "This ticket doesn't exist or the link is no longer valid.",
      };
    }
    return { state: "error", message: err.message };
  }
  return {
    state: "error",
    message: "We couldn't load your ticket. Check your connection and try again.",
  };
}

/**
 * Customer ticket conversation (Phase 6C). Reached via the secure access
 * link (/support/access?token=…) which exchanges the token for a
 * ticket-scoped session cookie, then lands here at /support/ticket/:ticketId.
 * Shows the public Message conversation oldest-first with cursor pagination
 * and a reply composer. InternalNotes and staff-only data are never fetched.
 */
export default function TicketTrackingScreen({ params }: ScreenProps) {
  const ticketId = params.ticketId ?? "";
  const [state, setState] = useState<ScreenState>({ kind: "loading" });
  const [errorMessage, setErrorMessage] = useState("");
  const [ticket, setTicket] = useState<PortalTicket | null>(null);
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [pagination, setPagination] = useState<MessagePagination>({
    nextCursor: null,
    hasMore: false,
  });
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  // 6D.7 — portal attachment metadata (fail-soft: never blocks the ticket).
  const [attachments, setAttachments] = useState<PortalAttachment[]>([]);
  const [attState, setAttState] = useState<"loading" | "ready" | "error">("loading");
  const [attError, setAttError] = useState<string | null>(null);
  const [attReloadKey, setAttReloadKey] = useState(0);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const uploads = useStagedUploads();
  const uploadFnsRef = useRef(new Map<string, UploadFn>());

  useEffect(() => {
    if (!ticketId) return;
    let cancelled = false;
    attachmentsService
      .listPortal(ticketId)
      .then((res) => {
        if (cancelled) return;
        setAttachments(res.attachments);
        setAttState("ready");
        setAttError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setAttState("error");
        setAttError(
          err instanceof ApiError
            ? err.message
            : "Couldn't load attachments. You can still send replies."
        );
      });
    return () => {
      cancelled = true;
    };
  }, [ticketId, attReloadKey]);

  const refreshAttachments = () => setAttReloadKey((k) => k + 1);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      portalService.getTicket(ticketId),
      portalService.listMessages(ticketId, { limit: PAGE_SIZE }),
    ])
      .then(([ticketResult, messagesResult]) => {
        if (cancelled) return;
        setTicket(ticketResult.ticket);
        setMessages(messagesResult.messages);
        setPagination(messagesResult.pagination);
        setState({ kind: "ready" });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const failure = loadError(err);
        setErrorMessage(failure.message);
        setState(
          failure.state === "expired"
            ? { kind: "expired" }
            : { kind: "error", message: failure.message }
        );
      });
    return () => {
      cancelled = true;
    };
  }, [ticketId, reloadKey]);

  const loadMore = async () => {
    if (!pagination.hasMore || !pagination.nextCursor || loadingMore) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const result = await portalService.listMessages(ticketId, {
        limit: PAGE_SIZE,
        cursor: pagination.nextCursor,
      });
      setMessages((prev) => {
        const seen = new Set(prev.map((m) => m.id));
        return [...prev, ...result.messages.filter((m) => !seen.has(m.id))];
      });
      setPagination(result.pagination);
    } catch (err) {
      setMoreError(
        err instanceof Error && err.message
          ? err.message
          : "Couldn't load more messages. Please try again."
      );
    } finally {
      setLoadingMore(false);
    }
  };

  const sendReply = async (body: string) => {
    const { message } = await portalService.createMessage(ticketId, { body });
    setMessages((prev) =>
      prev.some((m) => m.id === message.id) ? prev : [...prev, message]
    );

    // D-B sequence (portal): the customer-authored message exists first,
    // then each staged file uploads against it — one request per file,
    // per-file idempotency keys bound to THIS parent (OI-2).
    const queuedIds = new Set(
      uploads.items.filter((it) => it.status === "queued").map((it) => it.id)
    );
    if (queuedIds.size === 0) return;

    const upload: UploadFn = (file, key) =>
      uploadAttachment(
        `/portal/tickets/${encodeURIComponent(ticketId)}/messages/${encodeURIComponent(message.id)}/attachments`,
        file,
        key
      );
    for (const id of queuedIds) uploadFnsRef.current.set(id, upload);
    await uploads.uploadAll(upload, queuedIds);
    uploads.clearFinished();
    refreshAttachments();
  };

  const retryUpload = (id: string) => {
    const fn = uploadFnsRef.current.get(id);
    if (fn) void uploads.retryItem(id, fn);
  };

  const handleDownload = async (att: PortalAttachment) => {
    if (downloadingId) return;
    setDownloadingId(att.id);
    setAttError(null);
    try {
      await downloadAttachment(
        `/portal/tickets/${encodeURIComponent(ticketId)}/attachments`,
        att.id,
        att.filename
      );
    } catch (err) {
      setAttError(
        err instanceof ApiError
          ? err.message
          : "Download failed. Check your connection and try again."
      );
    } finally {
      setDownloadingId(null);
    }
  };

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await portalService.logout(ticketId);
    } catch {
      // Tolerant logout — the cookie is cleared client-side regardless.
    }
    setSignedOut(true);
  };

  // Group attachments under their customer-visible parent message (D-A
  // parentId). Messages paginate at PAGE_SIZE, so attachments whose parent
  // message is outside the loaded window render in a ticket-level fallback
  // section rather than being dropped (smallest contract-consistent fix).
  const loadedMessageIds = new Set(messages.map((m) => m.id));
  const attsByParent = new Map<string, PortalAttachment[]>();
  const orphanAttachments: PortalAttachment[] = [];
  for (const att of attachments) {
    if (loadedMessageIds.has(att.parentId)) {
      const group = attsByParent.get(att.parentId) ?? [];
      group.push(att);
      attsByParent.set(att.parentId, group);
    } else {
      orphanAttachments.push(att);
    }
  }

  const renderMessageAttachments = (message: ConversationMessage) => {
    const atts = attsByParent.get(message.id) ?? [];
    if (atts.length === 0) return null;
    return (
      <AttachmentList
        attachments={atts}
        audience="customer"
        onDownload={(a) => {
          if (!("parentType" in a)) void handleDownload(a);
        }}
        downloadingId={downloadingId}
        label="Message attachments"
      />
    );
  };

  return (
    <CustomerPortalLayout headerMode="back" backLabel="Support home" subtitle="Ticket Tracker" containerClass="max-w-4xl">
      <main className="flex-1 max-w-4xl w-full mx-auto px-space-4 lg:px-space-8 py-space-8 flex flex-col gap-space-6">
        {state.kind === "loading" && <LoadingState label="Loading your ticket…" />}

        {state.kind === "expired" && (
          <section className="rounded-md bg-card border border-border p-space-8 flex flex-col items-center gap-space-4 text-center">
            <h1 className="font-page text-page-heading-mobile text-on-card">Session expired</h1>
            <p className="font-body text-body-md text-secondary-text max-w-md">{errorMessage}</p>
            <p className="font-body text-body-md text-secondary-text max-w-md">
              Open your secure ticket link again to continue the conversation.
            </p>
            <Link
              to="/support/northstar-electronics"
              className="rounded bg-primary text-on-primary px-space-4 py-space-2 font-label text-label-lg hover:bg-primary-hover"
            >
              Back to support
            </Link>
          </section>
        )}

        {state.kind === "error" && (
          <ErrorState
            message={errorMessage}
            onRetry={() => {
              setState({ kind: "loading" });
              setReloadKey((k) => k + 1);
            }}
          />
        )}

        {signedOut && state.kind === "ready" && (
          <section className="rounded-md border border-status-resolved bg-status-resolved-bg p-space-8 flex flex-col items-center gap-space-4 text-center" role="status">
            <h1 className="font-page text-page-heading-mobile text-status-resolved-text">You've been signed out</h1>
            <p className="font-body text-body-md text-status-resolved-text max-w-md">
              This ticket session has ended on this device. Use your secure ticket link to sign back in.
            </p>
            <Link
              to="/support/northstar-electronics"
              className="rounded bg-primary text-on-primary px-space-4 py-space-2 font-label text-label-lg hover:bg-primary-hover"
            >
              Back to support
            </Link>
          </section>
        )}

        {state.kind === "ready" && ticket && !signedOut && (
          <>
            {/* Ticket summary — customer-visible fields only */}
            <section className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4">
              <div className="flex flex-wrap items-center justify-between gap-space-2">
                <div className="flex items-center gap-space-2">
                  <span className="rounded bg-subtle px-space-2 py-1 font-body text-body-medium text-primary-navy tabular-nums">
                    {ticket.reference}
                  </span>
                  <StatusBadge status={toUiTicketStatus(ticket.status)} />
                </div>
                <span className="font-support text-support-md text-secondary-text tabular-nums">
                  Submitted {formatDateTime(ticket.createdAt)}
                </span>
              </div>
              <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-card">
                {ticket.subject}
              </h1>
              <div className="flex flex-wrap items-center gap-space-6 pt-space-2 border-t border-border font-support text-support-md text-secondary-text">
                {ticket.category && (
                  <span>
                    Category:{" "}
                    <strong className="text-on-card font-medium">
                      {TICKET_CATEGORY_LABELS[ticket.category as TicketCategory] ?? ticket.category}
                    </strong>
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  disabled={loggingOut}
                  className="inline-flex items-center gap-space-1 font-support text-support-sm text-secondary-text hover:text-on-card disabled:opacity-60"
                >
                  <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{loggingOut ? "Signing out…" : "Sign out"}</span>
                </button>
              </div>
            </section>

            {/* Public conversation — oldest first, cursor pagination */}
            <section className="flex flex-col gap-space-4">
              <div className="flex items-center justify-between gap-space-2">
                <h2 className="font-card text-card-heading text-on-card">Conversation</h2>
                <button
                  type="button"
                  onClick={refreshAttachments}
                  className="inline-flex items-center gap-1 rounded border border-border bg-card px-space-2 py-1 font-support text-support-sm text-on-card hover:bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Refresh attachments</span>
                </button>
              </div>
              <ConversationMessageList
                messages={messages}
                labels={SENDER_LABELS}
                emptyMessage="No messages yet. Send the first reply below."
                renderAttachments={renderMessageAttachments}
              />

              {moreError && (
                <p className="font-support text-support-sm text-status-urgent-text text-center" role="alert">
                  {moreError}
                </p>
              )}

              {pagination.hasMore && (
                <div className="flex justify-center">
                  <button
                    type="button"
                    onClick={() => void loadMore()}
                    disabled={loadingMore}
                    className="rounded border border-border bg-card px-space-4 py-space-2 font-label text-label-lg text-on-card hover:bg-subtle disabled:opacity-60"
                  >
                    {loadingMore ? "Loading…" : "Load more messages"}
                  </button>
                </div>
              )}

              {attState === "error" && (
                <p className="rounded border border-status-urgent text-status-urgent-text bg-status-urgent-bg px-space-4 py-space-2 font-body text-body-md" role="alert">
                  {attError}{" "}
                  <button
                    type="button"
                    onClick={refreshAttachments}
                    className="underline font-medium"
                  >
                    Try again
                  </button>
                </p>
              )}

              {orphanAttachments.length > 0 && (
                <section
                  className="rounded-md bg-card border border-border p-space-4 flex flex-col gap-space-2"
                  aria-label="Attachments"
                >
                  <h3 className="font-body text-body-medium text-on-card">Attachments</h3>
                  <AttachmentList
                    attachments={orphanAttachments}
                    audience="customer"
                    onDownload={(a) => {
                      if (!("parentType" in a)) void handleDownload(a);
                    }}
                    downloadingId={downloadingId}
                    label="Ticket attachments"
                  />
                </section>
              )}
            </section>

            {/* Reply composer */}
            <section className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4">
              <h2 className="font-card text-card-heading text-on-card">Send a reply</h2>
              {uploads.items.length > 0 && (
                <AttachmentUploadStatus items={uploads.items} onRetry={retryUpload} />
              )}
              <MessageComposer
                onSend={sendReply}
                placeholder="Write a message to support..."
                submitLabel="Send reply"
                ariaLabel="Reply message"
                attachmentSlot={
                  <AttachmentPicker
                    staged={uploads.items
                      .filter((it) => it.status === "queued")
                      .map(({ id, file, idempotencyKey }) => ({ id, file, idempotencyKey }))}
                    onStage={uploads.stageFiles}
                    onRemove={uploads.removeStaged}
                    disabled={uploads.isUploading}
                    ariaLabel="Attach files to reply"
                  />
                }
              />
            </section>
          </>
        )}
      </main>

      <footer className="bg-card border-t border-border py-space-6 px-space-4 lg:px-space-8">
        <div className="max-w-4xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-space-2">
          <span className="font-support text-support-sm text-secondary-text">
            Secure ticket session · replies are visible to the support team
          </span>
          <span className="font-support text-support-sm text-secondary-text">
            Powered by <span className="font-label text-primary-navy">ResolveX</span>
          </span>
        </div>
      </footer>
    </CustomerPortalLayout>
  );
}
