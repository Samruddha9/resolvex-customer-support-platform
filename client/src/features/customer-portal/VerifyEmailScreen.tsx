import { useEffect, useRef, useState } from "react";
import { CheckCircle2, MailWarning } from "lucide-react";
import { CustomerPortalLayout } from "../../layouts/CustomerPortalLayout";
import { Link, useSearchParams } from "../../app/navigation";
import { LoadingState } from "../../components/ui/Feedback";
import { ApiError } from "../../services/api";
import { publicService } from "../../services/public";
import { businessDisplayName } from "../../utils/businessName";
import type { ScreenProps } from "../../app/router";

type VerifyState =
  | { kind: "pending" }
  | { kind: "verified"; alreadyVerified: boolean }
  | { kind: "failed"; message: string };

/**
 * Customer email-verification landing (Phase 7A S3c). The emailed link is
 * `/support/:businessSlug/verify-email?token=<raw>`; this screen consumes
 * the token once via the public verify endpoint. The raw token is never
 * stored — it lives only in the URL and the single POST body.
 */
export default function VerifyEmailScreen({ params }: ScreenProps) {
  const businessSlug = params.businessSlug ?? "";
  const businessName = businessDisplayName(businessSlug);
  const homePath = `/support/${encodeURIComponent(businessSlug)}`;
  const searchParams = useSearchParams();
  const [state, setState] = useState<VerifyState>({ kind: "pending" });
  // One exchange per mount — StrictMode effect replays attach to the same
  // in-flight request instead of double-consuming the token.
  const requestRef = useRef<Promise<void> | null>(null);

  const token = searchParams.get("token") ?? "";

  useEffect(() => {
    if (token.length === 0) {
      setState({
        kind: "failed",
        message: "This verification link is missing its secure token.",
      });
      return;
    }
    if (!requestRef.current) {
      requestRef.current = publicService
        .verifyEmail(businessSlug, token)
        .then((result) => {
          setState({
            kind: "verified",
            alreadyVerified: result.outcome === "ALREADY_VERIFIED",
          });
        })
        .catch((err: unknown) => {
          setState({
            kind: "failed",
            message:
              err instanceof ApiError && err.status === 400
                ? "This verification link is invalid or has expired. Please submit a new request to receive a fresh link."
                : err instanceof Error && err.message
                  ? err.message
                  : "We couldn't verify your email. Please try the link again.",
          });
        });
    }
    // The ref guards re-entry; state updates are idempotent.
  }, [businessSlug, token]);

  return (
    <CustomerPortalLayout
      headerMode="back"
      backTo={homePath}
      backLabel="Back to portal"
      subtitle="Support Center"
      businessName={businessName}
      homePath={homePath}
    >
      <main className="flex-1 max-w-2xl w-full mx-auto px-space-4 lg:px-space-8 py-space-12 flex flex-col gap-space-6">
        {state.kind === "pending" && (
          <LoadingState label="Verifying your email…" />
        )}

        {state.kind === "verified" && (
          <div
            className="rounded-md border border-status-resolved bg-status-resolved-bg p-space-6 flex flex-col gap-space-3"
            role="status"
          >
            <div className="flex items-center gap-space-2">
              <CheckCircle2
                className="w-5 h-5 text-status-resolved-text"
                aria-hidden="true"
              />
              <h1 className="font-card text-card-heading text-status-resolved-text">
                {state.alreadyVerified
                  ? "Email already verified"
                  : "Email verified"}
              </h1>
            </div>
            <p className="font-body text-body-md text-status-resolved-text">
              {state.alreadyVerified
                ? "This email address is already verified. You can use the secure tracking link from your latest email to open your ticket."
                : "Your email address is verified. We've sent a secure tracking link to your inbox — open it to view your ticket and replies."}
            </p>
            <div>
              <Link
                to={homePath}
                className="rounded bg-primary text-on-primary px-space-4 py-space-2 font-label text-label-lg hover:bg-primary-hover"
              >
                Back to support
              </Link>
            </div>
          </div>
        )}

        {state.kind === "failed" && (
          <div className="flex flex-col gap-space-4">
            <div className="rounded-md border border-status-urgent bg-status-urgent-bg p-space-6 flex items-start gap-space-3">
              <MailWarning
                className="w-5 h-5 text-status-urgent shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <div className="flex flex-col gap-space-1">
                <h1 className="font-card text-card-heading text-status-urgent-text">
                  Verification failed
                </h1>
                <p className="font-body text-body-md text-status-urgent-text">
                  {state.message}
                </p>
              </div>
            </div>
            <div className="flex justify-center">
              <Link
                to={homePath}
                className="rounded bg-primary text-on-primary px-space-4 py-space-2 font-label text-label-lg hover:bg-primary-hover"
              >
                Back to support
              </Link>
            </div>
          </div>
        )}
      </main>
    </CustomerPortalLayout>
  );
}
