import { useState, type FormEvent } from "react";
import { ArrowLeft, Copy, MailCheck } from "lucide-react";
import { AuthLayout } from "../../layouts/AuthLayout";
import { Link } from "../../app/navigation";
import { authService } from "../../services/auth";
import { ApiError } from "../../services/api";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/controls";

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function ForgotPasswordScreen() {
  const [email, setEmail] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  // Present only in development/test (approved Decision 10) — never set in production.
  const [resetUrl, setResetUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const value = email.trim();
    if (!value || !emailPattern.test(value) || pending) {
      if (!value || !emailPattern.test(value)) {
        setError("Enter a valid email address.");
      }
      return;
    }
    setError(null);
    setPending(true);
    try {
      const res = await authService.forgotPassword(value);
      setResetUrl(res.resetUrl ?? null);
      setSent(true);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(
          err.status === 429
            ? "Too many attempts. Please wait a few minutes and try again."
            : err.message || "Something went wrong. Please try again."
        );
      } else {
        setError("Couldn't reach ResolveX. Check your connection and try again.");
      }
    } finally {
      setPending(false);
    }
  };

  const copyResetLink = async () => {
    if (!resetUrl) return;
    try {
      await navigator.clipboard.writeText(resetUrl);
      setCopied(true);
      setCopyFailed(false);
    } catch {
      setCopied(false);
      setCopyFailed(true);
    }
  };

  return (
    <AuthLayout variant="centered">
      <div className="bg-card border border-border rounded-lg p-space-8 flex flex-col gap-space-6">
        <header className="flex flex-col gap-space-1">
          <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-card">Reset your password</h1>
          <p className="font-body text-body-md text-secondary-text">
            Enter your work email address and we'll send instructions to reset your password.
          </p>
        </header>

        {sent && (
          <div className="rounded-md border border-status-resolved bg-status-resolved-bg p-space-4 flex items-start gap-space-4" role="status">
            <MailCheck className="w-5 h-5 text-status-resolved-text shrink-0 mt-0.5" aria-hidden="true" />
            <div className="flex flex-col gap-space-1">
              <p className="font-body text-body-medium text-status-resolved-text">Check your inbox</p>
              <p className="font-support text-support-md text-status-resolved-text">
                If an account is associated with that email address, you will receive a password reset link shortly.
              </p>
            </div>
          </div>
        )}

        {resetUrl && (
          <div className="rounded-md border border-soft-blue bg-pale-blue/40 p-space-4 flex flex-col gap-space-2" role="status">
            <p className="font-support text-support-sm text-on-pale-blue">
              Development mode — reset link generated (no email sent):
            </p>
            <div className="flex items-center gap-space-2">
              <Input readOnly value={resetUrl} aria-label="Password reset link" className="font-mono text-xs" />
              <Button type="button" variant="secondary" size="sm" onClick={copyResetLink}>
                <Copy className="w-4 h-4" aria-hidden="true" />
                {copied ? "Copied" : "Copy link"}
              </Button>
            </div>
            {copyFailed && (
              <p className="font-support text-support-sm text-status-urgent-text" role="alert">
                Copy failed — select and copy the link manually.
              </p>
            )}
          </div>
        )}

        {error && (
          <p className="font-support text-support-sm text-status-urgent" role="alert">
            {error}
          </p>
        )}

        <form className="flex flex-col gap-space-4" onSubmit={onSubmit} noValidate>
          <label className="flex flex-col gap-space-1">
            <span className="font-body text-body-medium text-on-card">Email address</span>
            <Input
              type="email"
              name="email"
              placeholder="you@company.com"
              autoComplete="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                setError(null);
              }}
              required
            />
          </label>

          <Button type="submit" className="w-full" disabled={pending}>
            {pending ? "Sending…" : "Send reset link"}
          </Button>
        </form>

        <footer className="pt-space-4 border-t border-border text-center">
          <Link to="/login" className="inline-flex items-center gap-space-2 font-label text-label-lg text-primary hover:underline">
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            <span>Return to login</span>
          </Link>
        </footer>
      </div>
    </AuthLayout>
  );
}
