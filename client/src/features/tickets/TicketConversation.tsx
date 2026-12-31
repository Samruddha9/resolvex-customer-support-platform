import { useEffect, useRef, useState } from "react";
import { MessageSquare, RefreshCw } from "lucide-react";
import { ApiError } from "../../services/api";
import { ticketsService } from "../../services/tickets";
import { uploadAttachment } from "../../services/attachments";
import type { ConversationMessage, MessagePagination } from "../../types/message";
import type { StaffAttachment } from "../../types/attachment";
import {
  ConversationMessageList,
  MessageComposer,
} from "../../components/conversation/ConversationThread";
import {
  AttachmentList,
} from "../../components/attachments/AttachmentList";
import { AttachmentPicker } from "../../components/attachments/AttachmentPicker";
import { AttachmentUploadStatus } from "../../components/attachments/AttachmentUploadStatus";
import { ErrorState, LoadingState } from "../../components/ui/Feedback";
import { useStagedUploads, type UploadFn } from "../../hooks/useStagedUploads";

const PAGE_SIZE = 20;

const SENDER_LABELS = { customer: "Customer", staff: "Support team" } as const;

type ConversationState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready" };

function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return "We couldn't load the conversation. Check your connection and try again.";
}

interface TicketConversationProps {
  ticketId: string;
  /** Staff attachment list owned by the parent screen (6D.7). */
  attachments?: StaffAttachment[];
  onRefreshAttachments?: () => void;
  onDownloadAttachment?: (attachment: StaffAttachment) => void;
  onDeleteRequest?: (attachment: StaffAttachment) => void;
  downloadingId?: string | null;
  deletingId?: string | null;
}

/**
 * Staff-side public conversation for a ticket (Phase 6C + 6D.7). Fetches
 * oldest-first keyset pages from GET /tickets/:ticketId/messages and posts
 * replies via POST /tickets/:ticketId/messages. Attachments are staged in
 * the composer and uploaded per-file against the created message id
 * (D-B pattern). InternalNotes are a separate section of the ticket
 * detail screen and are never fetched or rendered here.
 */
export function TicketConversation({
  ticketId,
  attachments = [],
  onRefreshAttachments,
  onDownloadAttachment,
  onDeleteRequest,
  downloadingId = null,
  deletingId = null,
}: TicketConversationProps) {
  const [state, setState] = useState<ConversationState>({ kind: "loading" });
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [pagination, setPagination] = useState<MessagePagination>({
    nextCursor: null,
    hasMore: false,
  });
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const uploads = useStagedUploads();
  // Per-item upload closures so failed files retry against THEIR parent
  // message — never a newer one (v0.2 §8.3/OI-2).
  const uploadFnsRef = useRef(new Map<string, UploadFn>());

  useEffect(() => {
    let cancelled = false;
    ticketsService
      .listTicketMessages(ticketId, { limit: PAGE_SIZE })
      .then((result) => {
        if (cancelled) return;
        setMessages(result.messages);
        setPagination(result.pagination);
        setState({ kind: "ready" });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setState({ kind: "error", message: errorMessage(err) });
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
      const result = await ticketsService.listTicketMessages(ticketId, {
        limit: PAGE_SIZE,
        cursor: pagination.nextCursor,
      });
      setMessages((prev) => {
        const seen = new Set(prev.map((m) => m.id));
        return [...prev, ...result.messages.filter((m) => !seen.has(m.id))];
      });
      setPagination(result.pagination);
    } catch (err) {
      // Keep the loaded conversation; surface the failure inline.
      setMoreError(errorMessage(err));
    } finally {
      setLoadingMore(false);
    }
  };

  const sendReply = async (body: string) => {
    const { message } = await ticketsService.createTicketMessage(ticketId, { body });
    setMessages((prev) => (prev.some((m) => m.id === message.id) ? prev : [...prev, message]));

    // D-B sequence: upload each staged file against the created message.
    // Only items still "queued" belong to THIS reply — failed/done items
    // are bound to earlier parents and are never swept into a new batch.
    const queuedIds = new Set(
      uploads.items.filter((it) => it.status === "queued").map((it) => it.id)
    );
    if (queuedIds.size === 0) return;

    const upload: UploadFn = (file, key) =>
      uploadAttachment(
        `/tickets/${encodeURIComponent(ticketId)}/messages/${encodeURIComponent(message.id)}/attachments`,
        file,
        key
      );
    for (const id of queuedIds) uploadFnsRef.current.set(id, upload);
    await uploads.uploadAll(upload, queuedIds);
    uploads.clearFinished();
    onRefreshAttachments?.();
  };

  const retryUpload = (id: string) => {
    const fn = uploadFnsRef.current.get(id);
    if (fn) void uploads.retryItem(id, fn);
  };

  const renderMessageAttachments = (message: ConversationMessage) => {
    const atts = attachments.filter(
      (a) => a.parentType === "MESSAGE" && a.parentId === message.id
    );
    if (atts.length === 0) return null;
    return (
      <AttachmentList
        attachments={atts}
        audience="staff"
        onDownload={(a) => {
          if ("parentType" in a) void onDownloadAttachment?.(a);
        }}
        onDeleteRequest={(a) => {
          if ("parentType" in a) onDeleteRequest?.(a);
        }}
        deletingId={deletingId}
        downloadingId={downloadingId}
        label="Message attachments"
      />
    );
  };

  const stagedForPicker = uploads.items
    .filter((it) => it.status === "queued")
    .map(({ id, file, idempotencyKey }) => ({ id, file, idempotencyKey }));

  return (
    <section
      className="rounded-md bg-card border border-border p-space-6 flex flex-col gap-space-4"
      aria-label="Customer conversation"
    >
      <header className="flex items-center justify-between gap-space-2">
        <div className="flex items-center gap-space-2">
          <MessageSquare className="w-4 h-4 text-secondary-text" aria-hidden="true" />
          <h2 className="font-card text-card-heading text-on-card">Conversation</h2>
          <span className="font-support text-support-sm text-secondary-text">
            Public messages visible to the customer
          </span>
        </div>
        {onRefreshAttachments && (
          <button
            type="button"
            onClick={onRefreshAttachments}
            className="inline-flex items-center gap-1 rounded border border-border px-space-2 py-1 font-support text-support-sm text-on-card hover:bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Refresh attachments</span>
          </button>
        )}
      </header>

      {state.kind === "loading" && <LoadingState label="Loading conversation…" />}

      {state.kind === "error" && (
        <ErrorState
          message={state.message}
          onRetry={() => {
            setState({ kind: "loading" });
            setReloadKey((k) => k + 1);
          }}
        />
      )}

      {state.kind === "ready" && (
        <>
          <ConversationMessageList
            messages={messages}
            labels={SENDER_LABELS}
            emptyMessage="No public messages yet. Replies you send appear here and in the customer's portal."
            renderAttachments={onDownloadAttachment || onDeleteRequest ? renderMessageAttachments : undefined}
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

          {uploads.items.length > 0 && (
            <AttachmentUploadStatus items={uploads.items} onRetry={retryUpload} />
          )}

          <div className="rounded border border-border bg-surface p-space-4 flex flex-col gap-space-4">
            <span className="font-body text-body-medium text-on-card">Reply to customer</span>
            <MessageComposer
              onSend={sendReply}
              placeholder="Write a public reply visible to the customer..."
              submitLabel="Send reply"
              ariaLabel="Staff reply message"
              attachmentSlot={
                <AttachmentPicker
                  staged={stagedForPicker}
                  onStage={uploads.stageFiles}
                  onRemove={uploads.removeStaged}
                  disabled={uploads.isUploading}
                  ariaLabel="Attach files to reply"
                />
              }
            />
          </div>
        </>
      )}
    </section>
  );
}
