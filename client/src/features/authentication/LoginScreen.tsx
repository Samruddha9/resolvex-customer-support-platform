import { useState, type FormEvent } from "react";
import { Inbox, Link2, ShieldCheck } from "lucide-react";
import { AuthLayout, PasswordInput } from "../../layouts/AuthLayout";
import { Link, useNavigate, useSearchParams } from "../../app/navigation";
import { useAuth } from "../../app/providers/AuthProvider";
import { ApiError } from "../../services/api";
import { safeRedirectPath } from "../../lib/redirect";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/controls";

export default function LoginScreen() {
  const navigate = useNavigate();
  const searchParams = useSearchParams();
  const { login } = useAuth();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setPending(true);
    try {
      await login({ email: email.trim(), password });
      navigate(safeRedirectPath(searchParams.get("next"), "/dashboard"));
    } catch (err) {
      if (err instanceof ApiError) {
        setError(
          err.status === 401
            ? "Invalid email or password."
            : err.message || "Sign-in failed. Please try again."
        );
      } else {
        setError("Couldn't reach ResolveX. Check your connection and try again.");
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <AuthLayout
      headline="Customer support. Under control."
      subcopy="A centralized support workspace built for small and medium-sized businesses to organize tickets, collaborate with agents, and resolve customer issues faster."
      features={[
        { icon: Inbox, title: "Unified ticket inbox", description: "Track priority, ownership, and SLA deadlines in one view." },
        { icon: ShieldCheck, title: "Private internal notes", description: "Coordinate with your team without exposing internal context." },
        { icon: Link2, title: "Branded customer portal", description: "Customers submit and track requests without creating an account." },
      ]}
    >
      <div className="w-full max-w-md bg-card border border-border rounded-lg p-space-8 flex flex-col gap-space-6">
        <header className="flex flex-col gap-space-1">
          <h2 className="font-page text-page-heading-mobile lg:text-page-heading text-on-card">Welcome back</h2>
          <p className="font-body text-body-md text-secondary-text">Sign in to your ResolveX business workspace.</p>
        </header>

        <form className="flex flex-col gap-space-4" onSubmit={onSubmit} noValidate>
          <label className="flex flex-col gap-space-1">
            <span className="font-body text-body-medium text-on-card">Work email</span>
            <Input
              id="login-email"
              name="email"
              type="email"
              placeholder="you@company.com"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </label>

          <div className="flex flex-col gap-space-1">
            <div className="flex items-center justify-between">
              <label htmlFor="login-password" className="font-body text-body-medium text-on-card">Password</label>
              <Link to="/forgot-password" className="font-support text-support-md text-primary hover:underline">Forgot password?</Link>
            </div>
            <PasswordInput
              id="login-password"
              name="password"
              placeholder="Enter your password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>

          {error && (
            <p className="font-support text-support-sm text-status-urgent" role="alert">
              {error}
            </p>
          )}

          <Button type="submit" className="w-full" disabled={pending}>
            {pending ? "Signing in…" : "Sign in to workspace"}
          </Button>
        </form>

        <footer className="pt-space-4 border-t border-border text-center">
          <p className="font-body text-body-md text-secondary-text">
            New to ResolveX?{" "}
            <Link to="/register" className="font-label text-label-lg text-primary hover:underline">Create a business account</Link>
          </p>
        </footer>
      </div>
    </AuthLayout>
  );
}
