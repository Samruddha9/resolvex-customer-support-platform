import { useEffect, useRef, useState } from "react";
import { CustomerPortalLayout } from "../../layouts/CustomerPortalLayout";
import { Link, useNavigate, useSearchParams } from "../../app/navigation";
import { ErrorState, LoadingState } from "../../components/ui/Feedback";
import { ApiError } from "../../services/api";
import { portalService } from "../../services/portal";
import type { PortalSessionExchangeResponse } from "../../types/message";

/**
 * Secure access-link landing (Phase 6A/6C). The backend-issued access URL is
 * `{clientUrl}/support/access?token=<raw>`. This screen exchanges the token
 * for a ticket-scoped customer session cookie, then navigates to the ticket
 * conversation. The raw token is never stored or re-sent after exchange.
 */
export default function CustomerAccessScreen() {
  const searchParams = useSearchParams();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  // Holds the in-flight exchange so StrictMode effect replays attach to the
  // same promise instead of being cancelled into a dead end.
  const exchangeRef = useRef<Promise<PortalSessionExchangeResponse> | null>(null);

  const token = searchParams.get("token") ?? "";
  const missingToken = token.length === 0;

  useEffect(() => {
    if (missingToken) return;

    if (!exchangeRef.current) {
      exchangeRef.current = portalService.exchangeSession(token);
    }
    const exchange = exchangeRef.current;

    let cancelled = false;
    exchange
      .then((result) => {
        if (!cancelled) navigate(`/support/ticket/${encodeURIComponent(result.ticketId)}`);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(
          err instanceof ApiError && err.status === 401
            ? "This access link is invalid or has expired. Please use the most recent link sent to you."
            : err instanceof Error && err.message
              ? err.message
              : "We couldn't open your ticket. Please try the link again."
        );
      });
    return () => {
      cancelled = true;
    };
  }, [token, missingToken, navigate]);

  const failure = missingToken
    ? "This access link is missing its secure token."
    : error;

  return (
    <CustomerPortalLayout headerMode="back" backLabel="Support home" subtitle="Secure access">
      <main className="flex-1 max-w-2xl w-full mx-auto px-space-4 lg:px-space-8 py-space-12 flex flex-col gap-space-6">
        {!failure && <LoadingState label="Securing your ticket session…" />}
        {failure && (
          <div className="flex flex-col gap-space-4">
            <ErrorState message={failure} />
            <div className="flex justify-center">
              <Link
                to="/support/northstar-electronics"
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
