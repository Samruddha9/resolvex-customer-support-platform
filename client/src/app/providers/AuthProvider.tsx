import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { authService } from "../../services/auth";
import { teamService } from "../../services/team";
import { ApiError } from "../../services/api";
import type {
  AuthBusiness,
  AuthMembership,
  AuthSession,
  AuthUser,
} from "../../types/auth";
import type { LoginInput, RegisterInput } from "../../services/auth";
import type { AcceptInvitationInput } from "../../types/team";

export type AuthStatus = "loading" | "authed" | "guest" | "error";

interface AuthContextValue {
  status: AuthStatus;
  user: AuthUser | null;
  business: AuthBusiness | null;
  membership: AuthMembership | null;
  login: (input: LoginInput) => Promise<void>;
  register: (input: RegisterInput) => Promise<void>;
  /** Accepts a workspace invitation; the backend sets the session cookie and returns the auth payload. */
  acceptInvitation: (input: AcceptInvitationInput) => Promise<void>;
  logout: () => Promise<void>;
  /** Re-runs /auth/me initialization after an "error" status. */
  retry: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [session, setSession] = useState<AuthSession | null>(null);

  const init = useCallback(() => {
    authService
      .me()
      .then((s) => {
        setSession(s);
        setStatus("authed");
      })
      .catch((err: unknown) => {
        setSession(null);
        // Only a confirmed 401 means "guest". Network failures, 5xx, and
        // unexpected errors surface as "error" so outages are never
        // silently treated as signed-out sessions.
        setStatus(
          err instanceof ApiError && err.status === 401 ? "guest" : "error"
        );
      });
  }, []);

  useEffect(() => {
    init();
  }, [init]);

  const login = useCallback(async (input: LoginInput) => {
    const s = await authService.login(input);
    setSession(s);
    setStatus("authed");
  }, []);

  const register = useCallback(async (input: RegisterInput) => {
    // Registration auto-authenticates (approved Decision 13).
    const s = await authService.register(input);
    setSession(s);
    setStatus("authed");
  }, []);

  const acceptInvitation = useCallback(async (input: AcceptInvitationInput) => {
    // Successful acceptance auto-authenticates: adopt the returned session.
    const s = await teamService.acceptInvitation(input);
    setSession(s);
    setStatus("authed");
  }, []);

  const logout = useCallback(async () => {
    // Only clear local state if the server confirms revocation.
    await authService.logout();
    setSession(null);
    setStatus("guest");
  }, []);

  const retry = useCallback(() => {
    setStatus("loading");
    init();
  }, [init]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      user: session?.user ?? null,
      business: session?.business ?? null,
      membership: session?.membership ?? null,
      login,
      register,
      acceptInvitation,
      logout,
      retry,
    }),
    [status, session, login, register, acceptInvitation, logout, retry]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
