import { useEffect, type ReactNode } from "react";
import { NavigationProvider, useNavigate, usePathname } from "./app/navigation";
import { matchRoute, type RouteDef } from "./app/router";
import { routes, ROOT_PATH } from "./app/routes";
import { AuthProvider, useAuth } from "./app/providers/AuthProvider";
import { ErrorState } from "./components/ui/Feedback";
import NotFoundScreen from "./features/not-found/NotFoundScreen";

function RootRedirect() {
  const navigate = useNavigate();
  useEffect(() => {
    navigate("/login");
  }, [navigate]);
  return null;
}

function AuthUnavailable() {
  const { retry } = useAuth();
  return (
    <div className="min-h-screen flex items-center justify-center bg-surface p-space-6">
      <ErrorState
        message="We couldn't reach the ResolveX service. Check your connection and try again."
        onRetry={retry}
      />
    </div>
  );
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  const navigate = useNavigate();
  const pathname = usePathname();

  useEffect(() => {
    if (status === "guest") {
      navigate(`/login?next=${encodeURIComponent(pathname)}`);
    }
  }, [status, navigate, pathname]);

  if (status === "error") return <AuthUnavailable />;
  if (status !== "authed") return null;
  return <>{children}</>;
}

function GuestOnly({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    if (status === "authed") navigate("/dashboard");
  }, [status, navigate]);

  if (status === "error") return <AuthUnavailable />;
  if (status !== "guest") return null;
  return <>{children}</>;
}

function CurrentScreen({ routes }: { routes: RouteDef[] }) {
  const pathname = usePathname();
  if (pathname === ROOT_PATH) return <RootRedirect />;

  const match = matchRoute(pathname, routes);
  if (!match) {
    // Show the not-found screen while keeping the URL unchanged.
    return <NotFoundScreen />;
  }
  const { route, params } = match;
  const Component = route.component;
  const screen = <Component params={params} />;

  if (route.guard === "protected") return <RequireAuth>{screen}</RequireAuth>;
  if (route.guard === "guest") return <GuestOnly>{screen}</GuestOnly>;
  return screen;
}

export default function App() {
  return (
    <NavigationProvider>
      <AuthProvider>
        <CurrentScreen routes={routes} />
      </AuthProvider>
    </NavigationProvider>
  );
}
