export interface AuthUser {
  id: string;
  email: string;
  name: string;
}

export interface AuthBusiness {
  id: string;
  name: string;
  slug: string;
}

export type MembershipRole = "OWNER" | "AGENT";

export interface AuthMembership {
  id: string;
  role: MembershipRole;
}

/**
 * Successful auth payload returned by register/login, invitation acceptance,
 * and GET /auth/me.
 *
 * `business` and `membership` are nullable because /auth/me returns null for
 * both when the user has no ACTIVE workspace membership (e.g. after membership
 * deactivation). Register/login/acceptance always return non-null values.
 */
export interface AuthSession {
  user: AuthUser;
  business: AuthBusiness | null;
  membership: AuthMembership | null;
}

export interface ForgotPasswordResponse {
  message: string;
  /** Present only in development/test environments (approved Decision 10). */
  resetUrl?: string;
}
