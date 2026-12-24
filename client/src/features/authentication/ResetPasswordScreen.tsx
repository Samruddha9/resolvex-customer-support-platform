import { useState, type FormEvent } from "react";
import { ArrowLeft, CheckCircle2, Link2Off } from "lucide-react";
import { AuthLayout, PasswordInput } from "../../layouts/AuthLayout";
import { Link, useNavigate, useSearchParams } from "../../app/navigation";
import { authService } from "../../services/auth";
import { ApiError } from "../../services/api";
import { Button } from "../../components/ui/Button";

function validatePassword(pw: string): string | null {
  if (!pw.trim()) return "Password is required.";
  if (pw.length < 8) return "Password must be at least 8 characters.";
  if (pw.length > 128) return "Password must be at most 128 characters.";
  return null;
}

export default function ResetPasswordScreen() {
  const navigate = useNavigate();
  const searchParams = useSearchParams();
  const token = searchParams.get("token") ?? "";

  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const tokenMissing = token.length === 0;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || tokenMissing) return;

    const pwError = validatePassword(password);
    if (pwError) {
      setError(pwError);
      return;
    }
    if (confirm !== password) {
      setError("Passwords do not match.");
      return;
    }

    setError(null);
    setPending(true);
    try {
      await authService.resetPassword({ token, password });
      setDone(true);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 400 || err.code === "RESET_TOKEN_INVALID") {
          setError("This reset link is invalid or has expired. Request a new one.");
        } else if (err.status === 429) {
          setError("Too many attempts. Please wait a few minutes and try again.");
        } else {
          setError(err.message || "Something went wrong. Please try again.");
        }
      } else {
        setError("Couldn't reach ResolveX. Check your connection and try again.");
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <AuthLayout variant="centered">
      <div className="bg-card border border-border rounded-lg p-space-8 flex flex-col gap-space-6">
        {done ? (
          <div className="flex flex-col items-center gap-space-4 text-center py-space-4" role="status">
            <div className="w-12 h-12 rounded-full bg-status-resolved-bg flex items-center justify-center">
              <CheckCircle2 className="w-6 h-6 text-status-resolved" aria-hidden="true" />
            </div>
            <div className="flex flex-col gap-space-1">
              <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-card">Password updated</h1>
              <p className="font-body text-body-md text-secondary-text max-w-sm">
                Your password has been reset. You can now sign in to your workspace.
              </p>
            </div>
            <Button type="button" className="w-full" onClick={() => navigate("/login")}>
              Continue to sign in
            </Button>
          </div>
        ) : tokenMissing ? (
          <div className="flex flex-col items-center gap-space-4 text-center py-space-4" role="alert">
            <div className="w-12 h-12 rounded-full bg-status-urgent-bg flex items-center justify-center">
              <Link2Off className="w-6 h-6 text-status-urgent-text" aria-hidden="true" />
            </div>
            <div className="flex flex-col gap-space-1">
              <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-card">Invalid reset link</h1>
              <p className="font-body text-body-md text-secondary-text max-w-sm">
                This password reset link is missing its token. Request a new reset link to continue.
              </p>
            </div>
            <Link to="/forgot-password" className="font-label text-label-lg text-primary hover:underline">
              Request a new reset link
            </Link>
          </div>
        ) : (
          <>
            <header className="flex flex-col gap-space-1">
              <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-card">Choose a new password</h1>
              <p className="font-body text-body-md text-secondary-text">
                Enter a new password for your ResolveX account.
              </p>
            </header>

            {error && (
              <p className="font-support text-support-sm text-status-urgent" role="alert">
                {error}
              </p>
            )}

            <form className="flex flex-col gap-space-4" onSubmit={onSubmit} noValidate>
              <label className="flex flex-col gap-space-1">
                <span className="font-body text-body-medium text-on-card">New password</span>
                <PasswordInput
                  name="password"
                  placeholder="Minimum 8 characters"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setError(null);
                  }}
                  required
                />
              </label>

              <label className="flex flex-col gap-space-1">
                <span className="font-body text-body-medium text-on-card">Confirm new password</span>
                <PasswordInput
                  name="confirmPassword"
                  placeholder="Re-enter new password"
                  autoComplete="new-password"
                  value={confirm}
                  onChange={(e) => {
                    setConfirm(e.target.value);
                    setError(null);
                  }}
                  required
                />
              </label>

              <Button type="submit" className="w-full" disabled={pending}>
                {pending ? "Updating password…" : "Update password"}
              </Button>
            </form>
          </>
        )}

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
