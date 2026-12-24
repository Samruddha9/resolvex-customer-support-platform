import { apiFetch } from "./api";
import type {
  AuthSession,
  ForgotPasswordResponse,
} from "../types/auth";

export interface RegisterInput {
  businessName: string;
  ownerName: string;
  email: string;
  password: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface ResetPasswordInput {
  token: string;
  password: string;
}

export const authService = {
  register(input: RegisterInput): Promise<AuthSession> {
    return apiFetch<AuthSession>("/auth/register", { body: input });
  },

  login(input: LoginInput): Promise<AuthSession> {
    return apiFetch<AuthSession>("/auth/login", { body: input });
  },

  logout(): Promise<void> {
    return apiFetch<void>("/auth/logout", { method: "POST" });
  },

  me(): Promise<AuthSession> {
    return apiFetch<AuthSession>("/auth/me");
  },

  forgotPassword(email: string): Promise<ForgotPasswordResponse> {
    return apiFetch<ForgotPasswordResponse>("/auth/forgot-password", {
      body: { email },
    });
  },

  resetPassword(input: ResetPasswordInput): Promise<void> {
    return apiFetch<void>("/auth/reset-password", { body: input });
  },
};
