import { useState } from "react";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import type { StaffAttachment } from "../../types/attachment";

interface DeleteAttachmentDialogProps {
  /** Staff-only logical delete — the customer portal has no delete endpoint. */
  attachment: StaffAttachment | null;
  onClose: () => void;
  /** Performs the DELETE; errors propagate to the dialog for display. */
  onConfirm: (attachment: StaffAttachment) => Promise<void>;
}

/**
 * Staff logical-delete confirmation (§12). Copy must not imply instant
 * physical deletion — the backend marks DELETE_PENDING and the accepted
 * cleanup chain performs physical removal asynchronously.
 */
export function DeleteAttachmentDialog({
  attachment,
  onClose,
  onConfirm,
}: DeleteAttachmentDialogProps) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleConfirm = async () => {
    if (!attachment || pending) return;
    setPending(true);
    setError(null);
    try {
      await onConfirm(attachment);
      onClose();
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : "Couldn't delete the attachment. Please try again."
      );
    } finally {
      setPending(false);
    }
  };

  return (
    <Modal
      open={attachment !== null}
      onClose={() => {
        if (!pending) onClose();
      }}
      title="Delete attachment"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => void handleConfirm()} disabled={pending}>
            {pending ? "Deleting…" : "Delete attachment"}
          </Button>
        </>
      }
    >
      <p className="font-body text-body-md text-on-card">
        Delete <strong>{attachment?.filename}</strong>? The file will be removed
        after security processing. This can't be undone.
      </p>
      {error && (
        <p className="mt-space-3 font-support text-support-sm text-status-urgent-text" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}
