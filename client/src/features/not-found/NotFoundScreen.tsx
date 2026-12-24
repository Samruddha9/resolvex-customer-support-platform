import { Link } from "../../app/navigation";
import { LifeBuoy } from "lucide-react";

export default function NotFoundScreen() {
  return (
    <main className="min-h-screen bg-page flex flex-col items-center justify-center gap-space-4 p-space-6 text-center">
      <div className="w-14 h-14 rounded-full bg-primary flex items-center justify-center">
        <LifeBuoy className="w-7 h-7 text-on-primary" aria-hidden="true" />
      </div>
      <p className="font-support text-support-md text-secondary-text tabular-nums">404</p>
      <h1 className="font-page text-page-heading text-on-card">Page not found</h1>
      <p className="font-body text-body-md text-secondary-text max-w-sm">
        The page you are looking for does not exist or may have been moved.
      </p>
      <div className="flex items-center gap-space-3 mt-space-2">
        <Link to="/dashboard" className="rounded bg-primary text-on-primary px-space-4 py-space-2 font-label text-label-lg hover:bg-primary-hover">
          Go to dashboard
        </Link>
        <Link to="/login" className="rounded border border-border bg-card px-space-4 py-space-2 font-label text-label-lg text-on-card hover:bg-subtle">
          Sign in
        </Link>
      </div>
    </main>
  );
}
