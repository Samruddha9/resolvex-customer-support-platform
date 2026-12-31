import { useState, type FormEvent, type ReactNode } from "react";
import { LifeBuoy, Send, User } from "lucide-react";
import { Button } from "../ui/Button";
import { Textarea } from "../ui/controls";
import { formatDateTime } from "../../utils/dates";
import type { ConversationMessage } from "../../types/message";

export const MESSAGE_BODY_MAX_LENGTH = 10000;

export interface ConversationSenderLabels {
  /** Label shown on CUSTOMER-authored messages (e.g. "You" or "Customer"). */
  customer: string;
  /** Label shown on STAFF-authored messages (e.g. "Support team"). */
  staff: string;
}

interface ConversationMessageListProps {
  messages: ConversationMessage[];
  labels: ConversationSenderLabels;
  emptyMessage?: string;
  /** Optional per-message attachment slot (6D.7); absent ⇒ Phase 6C layout. */
  renderAttachments?: (message: ConversationMessage) => ReactNode;
}

/**
 * Chronological public-message list. Messages arrive oldest-first from the
 * API; rendering preserves that order. Only the four public DTO fields are
 * used — no sender IDs or PII are displayed.
 */
export function ConversationMessageList({
  messages,
  labels,
  emptyMessage = "No messages yet.",
  renderAttachments,
}: ConversationMessageListProps) {
  if (messages.length === 0) {
    return (
      <p className="font-body text-body-md text-secondary-text text-center py-space-6">
        {emptyMessage}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-space-4" aria-label="Conversation">
      {messages.map((message) => {
        const isStaff = message.senderType === "STAFF";
        const label = isStaff ? labels.staff : labels.customer;
        const Icon = isStaff ? LifeBuoy : User;
        return (
          <article
            key={message.id}
            className={`rounded-md p-space-6 flex flex-col gap-space-4 ${
              isStaff
                ? "bg-pale-blue/35 border border-pale-blue"
                : "bg-card border border-border"
            }`}
            data-sender-type={message.senderType}
          >
            <header className="flex items-center justify-between gap-space-2">
              <div className="flex items-center gap-space-2">
                <span
                  className={`w-8 h-8 rounded-full flex items-center justify-center ${
                    isStaff
                      ? "bg-primary-navy text-on-primary-navy"
                      : "bg-pale-blue text-on-pale-blue"
                  }`}
                  aria-hidden="true"
                >
                  <Icon className="w-4 h-4" />
                </span>
                <span className="font-body text-body-medium text-on-card">{label}</span>
              </div>
              <span
                className={`font-support text-support-sm tabular-nums ${
                  isStaff ? "text-on-pale-blue" : "text-secondary-text"
                }`}
              >
                {formatDateTime(message.createdAt)}
              </span>
            </header>
            <p className="font-body text-body-md text-on-card max-w-prose text-pretty whitespace-pre-wrap">
              {message.body}
            </p>
            {renderAttachments?.(message)}
          </article>
        );
      })}
    </div>
  );
}

interface MessageComposerProps {
  /**
   * Called with the trimmed body after client-side validation passes.
   * The composer awaits it: while pending the submit control is disabled
   * (duplicate-submit guard), the draft is preserved on rejection, and the
   * draft is cleared only after the promise resolves.
   */
  onSend: (body: string) => Promise<void>;
  placeholder?: string;
  submitLabel?: string;
  pendingLabel?: string;
  /** aria-label for the textarea. */
  ariaLabel?: string;
  /** Optional attachment staging slot rendered in the action row (6D.7). */
  attachmentSlot?: ReactNode;
}

/**
 * Reply composer enforcing the shared 1–10,000 trimmed-character contract
 * client-side; the server remains authoritative.
 */
export function MessageComposer({
  onSend,
  placeholder = "Write a message...",
  submitLabel = "Send reply",
  pendingLabel = "Sending…",
  ariaLabel = "Reply message",
  attachmentSlot,
}: MessageComposerProps) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const trimmedLength = draft.trim().length;
  // Disabled only while sending or when the draft is completely empty;
  // whitespace-only drafts stay submittable so validation can explain why.
  const canSend = !sending && !(trimmedLength === 0 && draft.length === 0);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (sending) return;
    const body = draft.trim();
    if (body.length === 0) {
      setError("Write a message before sending.");
      return;
    }
    if (body.length > MESSAGE_BODY_MAX_LENGTH) {
      setError(`Messages are limited to ${MESSAGE_BODY_MAX_LENGTH.toLocaleString()} characters.`);
      return;
    }
    setSending(true);
    setError(null);
    try {
      await onSend(body);
      setDraft("");
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : "Couldn't send your reply. Please try again."
      );
    } finally {
      setSending(false);
    }
  };

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-space-4">
      <Textarea
        rows={4}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          if (error) setError(null);
        }}
        maxLength={MESSAGE_BODY_MAX_LENGTH}
        placeholder={placeholder}
        aria-label={ariaLabel}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? "composer-error" : undefined}
        disabled={sending}
        className="bg-surface"
      />
      {error && (
        <p id="composer-error" className="font-support text-support-sm text-status-urgent-text" role="alert">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-space-4">
        <span className="flex items-center gap-space-3">
          {attachmentSlot}
          <span className="font-support text-support-sm text-secondary-text tabular-nums">
            {trimmedLength.toLocaleString()}/{MESSAGE_BODY_MAX_LENGTH.toLocaleString()}
          </span>
        </span>
        <Button type="submit" disabled={!canSend}>
          <Send className="w-4 h-4" aria-hidden="true" />
          <span>{sending ? pendingLabel : submitLabel}</span>
        </Button>
      </div>
    </form>
  );
}
