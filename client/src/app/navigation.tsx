import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type AnchorHTMLAttributes,
  type ReactNode,
} from "react";

export interface RouteParams {
  [key: string]: string;
}

interface NavigationContextValue {
  path: string;
  search: string;
  params: RouteParams;
  navigate: (to: string) => void;
}

const NavigationContext = createContext<NavigationContextValue | null>(null);

function currentLocation(): { path: string; search: string } {
  return {
    path: window.location.pathname || "/",
    search: window.location.search,
  };
}

export function NavigationProvider({ children }: { children: ReactNode }) {
  const [location, setLocation] = useState<{ path: string; search: string }>(currentLocation);

  useEffect(() => {
    const onPopState = () => setLocation(currentLocation());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const navigate = useCallback((to: string) => {
    if (to !== window.location.pathname + window.location.search) {
      window.history.pushState({}, "", to);
    }
    setLocation(currentLocation());
    window.scrollTo({ top: 0 });
  }, []);

  const value = useMemo(
    () => ({ path: location.path, search: location.search, navigate, params: {} as RouteParams }),
    [location, navigate]
  );

  return (
    <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>
  );
}

export function useNavigate() {
  const ctx = useContext(NavigationContext);
  if (!ctx) throw new Error("useNavigate must be used inside NavigationProvider");
  return ctx.navigate;
}

export function usePathname() {
  const ctx = useContext(NavigationContext);
  if (!ctx) throw new Error("usePathname must be used inside NavigationProvider");
  return ctx.path;
}

export function useSearchParams(): URLSearchParams {
  const ctx = useContext(NavigationContext);
  if (!ctx) throw new Error("useSearchParams must be used inside NavigationProvider");
  return useMemo(() => new URLSearchParams(ctx.search), [ctx.search]);
}

interface LinkProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  to: string;
}

export function Link({ to, children, onClick, ...rest }: LinkProps) {
  const navigate = useNavigate();
  return (
    <a
      href={to}
      {...rest}
      onClick={(e) => {
        onClick?.(e);
        if (!e.defaultPrevented && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
          e.preventDefault();
          navigate(to);
        }
      }}
    >
      {children}
    </a>
  );
}
