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

/** Successful auth payload returned by register/login and GET /auth/me. */
export interface AuthSession {
  user: AuthUser;
  business: AuthBusiness;
  membership: AuthMembership;
}

export interface ForgotPasswordResponse {
  message: string;
  /** Present only in development/test environments (approved Decision 10). */
  resetUrl?: string;
}
