import { useRef, useState, type FormEvent } from "react";
import { CheckCircle2, Copy, ExternalLink, Send, ShieldCheck } from "lucide-react";
import { CustomerPortalLayout } from "../../layouts/CustomerPortalLayout";
import { useNavigate } from "../../app/navigation";
import { Button } from "../../components/ui/Button";
import { Input, Select, Textarea } from "../../components/ui/controls";
import { ApiError } from "../../services/api";
import { publicService } from "../../services/public";
import { newIdempotencyKey } from "../../services/attachments";
import type {
  PublicSubmissionCreated,
  PublicSubmissionInput,
} from "../../types/public";
import type { ScreenProps } from "../../app/router";
import { businessDisplayName } from "../../utils/businessName";
import { TICKET_CATEGORY_OPTIONS } from "../../utils/ticketDisplay";
import {
  EMPTY_SUBMISSION_FORM,
  submissionFormToInput,
  validateSubmissionForm,
  type SubmissionFormErrors,
  type SubmissionFormValues,
} from "./submissionForm";

type SubmitState =
  | { kind: "idle" }
  | {
      kind: "created";
      ticket: PublicSubmissionCreated["ticket"];
      accessUrl: string;
      accessExpiresAt: string;
    }
  | { kind: "duplicate" };

function FieldError({ message }: { message?: string }) {
  if (!message) return null;
  return (
    <span className="font-support text-support-sm text-status-urgent" role="alert">
      {message}
    </span>
  );
}

function accessLinkPath(accessUrl: string): string {
  try {
    const url = new URL(accessUrl);
    return `${url.pathname}${url.search}`;
  } catch {
    return accessUrl;
  }
}

/**
 * Public customer ticket submission (Phase 6E). Posts to
 * POST /api/v1/public/businesses/:businessSlug/tickets with a per-payload
 * Idempotency-Key so uncertain retries are safe. The one-time access URL is
 * held in component state only — never persisted, logged, or re-fetchable.
 */
export default function TicketSubmitScreen({ params }: ScreenProps) {
  const businessSlug = params.businessSlug ?? "";
  const businessName = businessDisplayName(businessSlug);
  const homePath = `/support/${encodeURIComponent(businessSlug)}`;
  const navigate = useNavigate();

  const [values, setValues] = useState<SubmissionFormValues>(EMPTY_SUBMISSION_FORM);
  const [errors, setErrors] = useState<SubmissionFormErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [state, setState] = useState<SubmitState>({ kind: "idle" });
  const [copied, setCopied] = useState(false);

  // One idempotency key per distinct payload signature: identical retries
  // (network failure, double submit, reverting to an earlier payload) replay
  // safely under the original key; each different payload gets its own key
  // so a changed payload can never hit the 409 conflict path.
  const idemKeysRef = useRef<Map<string, string>>(new Map());

  const set = <K extends keyof SubmissionFormValues>(
    key: K,
    value: SubmissionFormValues[K]
  ) => {
    setValues((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => ({ ...prev, [key]: undefined }));
    setFormError(null);
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const nextErrors = validateSubmissionForm(values);
    setErrors(nextErrors);
    setFormError(null);
    if (Object.keys(nextErrors).length > 0 || pending) return;

    const input: PublicSubmissionInput = submissionFormToInput(values);
    const signature = JSON.stringify(input);
    let key = idemKeysRef.current.get(signature);
    if (!key) {
      key = newIdempotencyKey();
      idemKeysRef.current.set(signature, key);
    }

    setPending(true);
    try {
      const result = await publicService.submitTicket(businessSlug, input, key);
      if ("duplicate" in result) {
        setState({ kind: "duplicate" });
      } else {
        setState({
          kind: "created",
          ticket: result.ticket,
          accessUrl: result.access.url,
          accessExpiresAt: result.access.expiresAt,
        });
      }
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 429) {
          setFormError(
            "Too many submissions from this network. Please wait a few minutes and try again."
          );
        } else if (err.status === 404) {
          setFormError(
            "This support portal is unavailable. Please check the link and try again."
          );
        } else {
          setFormError(err.message || "Submission failed. Please try again.");
        }
      } else {
        setFormError(
          "We couldn't reach the support portal. Check your connection and try again."
        );
      }
    } finally {
      setPending(false);
    }
  };

  const copyAccessUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const created = state.kind === "created" ? state : null;

  return (
    <CustomerPortalLayout
      headerMode="back"
      backTo={homePath}
      backLabel="Back to portal"
      subtitle="Support Center"
      businessName={businessName}
      homePath={homePath}
    >
      <main className="flex-1 max-w-2xl w-full mx-auto px-space-4 lg:px-space-8 py-space-8 flex flex-col gap-space-6">
        <header className="flex flex-col gap-space-1">
          <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-surface">
            Submit a support request
          </h1>
          <p className="font-body text-body-md text-secondary-text">
            No account required. Fill out the form below and we will issue your
            secure tracking link right away.
          </p>
        </header>

        {state.kind === "duplicate" && (
          <div
            className="rounded-md border border-status-resolved bg-status-resolved-bg p-space-6 flex flex-col gap-space-2"
            role="status"
          >
            <div className="flex items-center gap-space-2">
              <CheckCircle2
                className="w-5 h-5 text-status-resolved-text"
                aria-hidden="true"
              />
              <h2 className="font-card text-card-heading text-status-resolved-text">
                Request already received
              </h2>
            </div>
            <p className="font-body text-body-md text-status-resolved-text">
              This request was already submitted. Use the secure tracking link
              from your confirmation to follow replies — it is shown only once.
            </p>
          </div>
        )}

        {created && (
          <div
            className="rounded-md border border-status-resolved bg-status-resolved-bg p-space-6 flex flex-col gap-space-4"
            role="status"
          >
            <div className="flex items-center gap-space-2">
              <CheckCircle2
                className="w-5 h-5 text-status-resolved-text"
                aria-hidden="true"
              />
              <h2 className="font-card text-card-heading text-status-resolved-text">
                Request received — Reference {created.ticket.reference}
              </h2>
            </div>
            <p className="font-body text-body-md text-status-resolved-text">
              Save your secure tracking link below — it is shown only once and
              opens your ticket conversation directly.
            </p>
            <div className="flex flex-col sm:flex-row gap-space-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void copyAccessUrl(created.accessUrl)}
              >
                <Copy className="w-4 h-4" aria-hidden="true" />
                <span>{copied ? "Copied" : "Copy tracking link"}</span>
              </Button>
              <Button
                size="sm"
                onClick={() => navigate(accessLinkPath(created.accessUrl))}
              >
                <ExternalLink className="w-4 h-4" aria-hidden="true" />
                <span>Open secure link</span>
              </Button>
            </div>
            <p className="font-support text-support-sm text-status-resolved-text">
              Reference{" "}
              <span className="font-medium tabular-nums">{created.ticket.reference}</span>{" "}
              · tracking link expires{" "}
              {new Date(created.accessExpiresAt).toLocaleDateString()}
            </p>
          </div>
        )}

        {!created && state.kind !== "duplicate" && (
          <form
            className="rounded-md bg-card border border-border p-space-6 lg:p-space-8 flex flex-col gap-space-4"
            onSubmit={(e) => void onSubmit(e)}
            noValidate
          >
            <div className="grid grid-cols-1 md:grid-cols-2 gap-space-4">
              <label className="flex flex-col gap-space-1">
                <span className="font-body text-body-medium text-on-card">Full name</span>
                <Input
                  type="text"
                  placeholder="Your full name"
                  value={values.name}
                  onChange={(e) => set("name", e.target.value)}
                  aria-invalid={!!errors.name}
                />
                <FieldError message={errors.name} />
              </label>
              <label className="flex flex-col gap-space-1">
                <span className="font-body text-body-medium text-on-card">Email address</span>
                <Input
                  type="email"
                  placeholder="you@example.com"
                  value={values.email}
                  onChange={(e) => set("email", e.target.value)}
                  aria-invalid={!!errors.email}
                />
                <FieldError message={errors.email} />
              </label>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-space-4">
              <label className="flex flex-col gap-space-1">
                <span className="font-body text-body-medium text-on-card">
                  Category <span className="text-secondary-text font-normal">(optional)</span>
                </span>
                <Select
                  value={values.category}
                  onChange={(e) =>
                    set("category", e.target.value as SubmissionFormValues["category"])
                  }
                >
                  <option value="">No category</option>
                  {TICKET_CATEGORY_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </Select>
              </label>
            </div>

            <label className="flex flex-col gap-space-1">
              <span className="font-body text-body-medium text-on-card">Subject</span>
              <Input
                type="text"
                placeholder="Short summary of what you need help with"
                value={values.subject}
                onChange={(e) => set("subject", e.target.value)}
                aria-invalid={!!errors.subject}
              />
              <FieldError message={errors.subject} />
            </label>

            <label className="flex flex-col gap-space-1">
              <span className="font-body text-body-medium text-on-card">Issue description</span>
              <Textarea
                rows={5}
                placeholder="Describe what happened and how we can help..."
                value={values.description}
                onChange={(e) => set("description", e.target.value)}
                aria-invalid={!!errors.description}
              />
              <FieldError message={errors.description} />
            </label>

            <div className="flex items-start gap-space-2 rounded bg-subtle p-space-4">
              <ShieldCheck className="w-4 h-4 text-primary shrink-0 mt-0.5" aria-hidden="true" />
              <p className="font-support text-support-md text-on-subtle">
                Your details are used solely to resolve this request with{" "}
                {businessName} and are protected under our privacy policy.
              </p>
            </div>

            {formError && (
              <p
                className="rounded border border-status-urgent text-status-urgent-text bg-status-urgent-bg px-space-4 py-space-2 font-body text-body-md"
                role="alert"
              >
                {formError}
              </p>
            )}

            <Button type="submit" size="lg" className="w-full" disabled={pending}>
              <span>{pending ? "Submitting…" : "Submit request"}</span>
              <Send className="w-4 h-4" aria-hidden="true" />
            </Button>
          </form>
        )}
      </main>

      <footer className="bg-card border-t border-border py-space-6 px-space-4 lg:px-space-8">
        <div className="max-w-2xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-space-2">
          <span className="font-support text-support-sm text-secondary-text">
            {businessName} Support
          </span>
          <span className="font-support text-support-sm text-secondary-text">
            Powered by <span className="font-label text-primary-navy">ResolveX</span>
          </span>
        </div>
      </footer>
    </CustomerPortalLayout>
  );
}
