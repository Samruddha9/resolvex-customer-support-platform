import { useState, type FormEvent } from "react";
import { ArrowLeft, MailCheck, UserPlus } from "lucide-react";
import { AuthLayout, PasswordInput } from "../../layouts/AuthLayout";
import { Link, useNavigate, useSearchParams } from "../../app/navigation";
import { useAuth } from "../../app/providers/AuthProvider";
import { ApiError } from "../../services/api";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/controls";

type AcceptMode = "existing" | "signup";

function validatePassword(pw: string): string | null {
  if (!pw.trim()) return "Password is required.";
  if (pw.length < 8) return "Password must be at least 8 characters.";
  if (pw.length > 128) return "Password must be at most 128 characters.";
  return null;
}

function acceptErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case "INVITATION_INVALID":
        return "This invitation link is invalid, expired, revoked, or has already been used.";
      case "INVITATION_ACCOUNT_NOT_FOUND":
        return "No ResolveX account exists for this invitation's email address. Switch to “New account” to create one.";
      case "ACCOUNT_EXISTS":
        return "An account already exists for this invitation's email address. Switch to “Existing account” and sign in.";
      case "INVALID_CREDENTIALS":
        return "Incorrect password. Please try again.";
      case "ACCOUNT_DEACTIVATED":
        return "This account has been deactivated. Contact the workspace owner for help.";
      case "MEMBER_ALREADY_EXISTS":
        return "This account already belongs to the workspace.";
      case "VALIDATION_ERROR":
        return err.message || "Please check the form and try again.";
      case "RATE_LIMITED":
        return "Too many attempts. Please wait a few minutes and try again.";
      default:
        return err.status >= 500
          ? "Something went wrong on our side. Please try again."
          : err.message || "Couldn't accept the invitation. Please try again.";
    }
  }
  return "Couldn't reach ResolveX. Check your connection and try again.";
}

export default function AcceptInvitationScreen() {
  const navigate = useNavigate();
  const searchParams = useSearchParams();
  const { acceptInvitation } = useAuth();
  const token = searchParams.get("token") ?? "";

  const [mode, setMode] = useState<AcceptMode>("existing");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const tokenMissing = token.length === 0;

  const switchMode = (next: AcceptMode) => {
    setMode(next);
    setFormError(null);
    setNameError(null);
    setPasswordError(null);
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || tokenMissing) return;

    let valid = true;
    if (mode === "signup" && !name.trim()) {
      setNameError("Full name is required.");
      valid = false;
    } else {
      setNameError(null);
    }
    const pwError = validatePassword(password);
    if (pwError) {
      setPasswordError(pwError);
      valid = false;
    } else {
      setPasswordError(null);
    }
    if (!valid) return;

    setFormError(null);
    setPending(true);
    try {
      await acceptInvitation(
        mode === "existing"
          ? { mode: "existing", token, password }
          : { mode: "signup", token, name: name.trim(), password }
      );
      navigate("/dashboard");
    } catch (err) {
      setFormError(acceptErrorMessage(err));
    } finally {
      setPending(false);
    }
  };

  return (
    <AuthLayout variant="centered">
      <div className="bg-card border border-border rounded-lg p-space-8 flex flex-col gap-space-6">
        {tokenMissing ? (
          <div className="flex flex-col items-center gap-space-4 text-center py-space-4" role="alert">
            <div className="w-12 h-12 rounded-full bg-status-urgent-bg flex items-center justify-center">
              <MailCheck className="w-6 h-6 text-status-urgent-text" aria-hidden="true" />
            </div>
            <div className="flex flex-col gap-space-1">
              <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-card">Invalid invitation</h1>
              <p className="font-body text-body-md text-secondary-text max-w-sm">
                This invitation link is missing its token. Ask the workspace owner to send a new invitation.
              </p>
            </div>
            <Link to="/login" className="font-label text-label-lg text-primary hover:underline">
              Go to sign in
            </Link>
          </div>
        ) : (
          <>
            <header className="flex flex-col gap-space-1">
              <h1 className="font-page text-page-heading-mobile lg:text-page-heading text-on-card">Accept your invitation</h1>
              <p className="font-body text-body-md text-secondary-text">
                You've been invited to join a ResolveX workspace. This invitation is tied to the email
                address it was sent to — sign in with that account, or create a new account using it.
              </p>
            </header>

            <div className="grid grid-cols-2 gap-space-2" role="group" aria-label="Account type">
              <button
                type="button"
                aria-pressed={mode === "existing"}
                onClick={() => switchMode("existing")}
                className={`inline-flex items-center justify-center gap-space-2 rounded border px-space-3 py-space-2 font-label text-label-lg transition-colors ${
                  mode === "existing"
                    ? "border-primary bg-pale-blue/30 text-primary"
                    : "border-border bg-card text-secondary-text hover:bg-subtle"
                }`}
              >
                <MailCheck className="w-4 h-4" aria-hidden="true" />
                <span>I have an account</span>
              </button>
              <button
                type="button"
                aria-pressed={mode === "signup"}
                onClick={() => switchMode("signup")}
                className={`inline-flex items-center justify-center gap-space-2 rounded border px-space-3 py-space-2 font-label text-label-lg transition-colors ${
                  mode === "signup"
                    ? "border-primary bg-pale-blue/30 text-primary"
                    : "border-border bg-card text-secondary-text hover:bg-subtle"
                }`}
              >
                <UserPlus className="w-4 h-4" aria-hidden="true" />
                <span>New account</span>
              </button>
            </div>

            {formError && (
              <p className="font-support text-support-sm text-status-urgent" role="alert">
                {formError}
              </p>
            )}

            <form className="flex flex-col gap-space-4" onSubmit={onSubmit} noValidate>
              {mode === "signup" && (
                <label className="flex flex-col gap-space-1">
                  <span className="font-body text-body-medium text-on-card">Full name</span>
                  <Input
                    type="text"
                    placeholder="Alex Morgan"
                    autoComplete="name"
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value);
                      setNameError(null);
                    }}
                    aria-invalid={!!nameError}
                    required
                  />
                  {nameError && (
                    <span className="font-support text-support-sm text-status-urgent" role="alert">
                      {nameError}
                    </span>
                  )}
                </label>
              )}

              <label className="flex flex-col gap-space-1">
                <span className="font-body text-body-medium text-on-card">Password</span>
                <PasswordInput
                  name="password"
                  placeholder={mode === "existing" ? "Your account password" : "Minimum 8 characters"}
                  autoComplete={mode === "existing" ? "current-password" : "new-password"}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setPasswordError(null);
                  }}
                  aria-invalid={!!passwordError}
                  required
                />
                {passwordError && (
                  <span className="font-support text-support-sm text-status-urgent" role="alert">
                    {passwordError}
                  </span>
                )}
              </label>

              <Button type="submit" className="w-full" disabled={pending}>
                {pending
                  ? "Accepting invitation…"
                  : mode === "existing"
                    ? "Accept invitation"
                    : "Create account & join"}
              </Button>
            </form>
          </>
        )}

        <footer className="pt-space-4 border-t border-border text-center">
          <Link to="/login" className="inline-flex items-center gap-space-2 font-label text-label-lg text-primary hover:underline">
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            <span>Back to sign in</span>
          </Link>
        </footer>
      </div>
    </AuthLayout>
  );
}
