import { useCallback, useEffect, useState } from "react";
import { ApiError } from "../services/api";
import {
  attachmentsService,
  downloadAttachment,
} from "../services/attachments";
import type { StaffAttachment } from "../types/attachment";

/**
 * Staff ticket-attachment state (6D.7 §6/§12): metadata list, secure
 * download, logical delete. Backend remains authoritative for eligibility;
 * `downloadAvailable` only gates the affordance.
 */

type ListState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready" };

export function useTicketAttachments(ticketId: string) {
  const [listState, setListState] = useState<ListState>({ kind: "loading" });
  const [attachments, setAttachments] = useState<StaffAttachment[]>([]);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<StaffAttachment | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!ticketId) return;
    let cancelled = false;
    attachmentsService
      .listStaff(ticketId)
      .then((res) => {
        if (cancelled) return;
        setAttachments(res.attachments);
        setListState({ kind: "ready" });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setListState({
          kind: "error",
          message:
            err instanceof ApiError
              ? err.message
              : "We couldn't load attachments. Check your connection and try again.",
        });
      });
    return () => {
      cancelled = true;
    };
  }, [ticketId, reloadKey]);

  const refresh = useCallback(() => setReloadKey((k) => k + 1), []);

  const download = useCallback(
    async (att: StaffAttachment) => {
      if (downloadingId) return;
      setDownloadingId(att.id);
      setActionError(null);
      try {
        await downloadAttachment(
          `/tickets/${encodeURIComponent(ticketId)}/attachments`,
          att.id,
          att.filename
        );
      } catch (err) {
        setActionError(
          err instanceof ApiError
            ? err.message
            : "Download failed. Check your connection and try again."
        );
      } finally {
        setDownloadingId(null);
      }
    },
    [ticketId, downloadingId]
  );

  const requestDelete = useCallback((att: StaffAttachment) => {
    setPendingDelete(att);
  }, []);

  const closeDelete = useCallback(() => setPendingDelete(null), []);

  /** Called by DeleteAttachmentDialog; errors propagate to the dialog. */
  const confirmDelete = useCallback(
    async (att: StaffAttachment) => {
      if (deletingId) return;
      setDeletingId(att.id);
      try {
        await attachmentsService.deleteStaff(ticketId, att.id);
        setPendingDelete(null);
        refresh();
      } finally {
        setDeletingId(null);
      }
    },
    [ticketId, deletingId, refresh]
  );

  /** Message-parented attachments for conversation rendering. */
  const messageAttachments = useCallback(
    (messageId: string) =>
      attachments.filter((a) => a.parentType === "MESSAGE" && a.parentId === messageId),
    [attachments]
  );

  /** Internal-note-parented attachments. */
  const noteAttachments = useCallback(
    (noteId: string) =>
      attachments.filter((a) => a.parentType === "INTERNAL_NOTE" && a.parentId === noteId),
    [attachments]
  );

  return {
    listState,
    attachments,
    downloadingId,
    deletingId,
    pendingDelete,
    actionError,
    refresh,
    download,
    requestDelete,
    closeDelete,
    confirmDelete,
    messageAttachments,
    noteAttachments,
  };
}
