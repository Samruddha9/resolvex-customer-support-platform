import { z } from "zod";
import { passwordSchema } from "../../lib/passwords";

export const registerSchema = z.object({
  businessName: z.string().trim().min(1, "Business name is required").max(120),
  ownerName: z.string().trim().min(1, "Your name is required").max(120),
  email: z.email("Enter a valid email address").max(254),
  password: passwordSchema,
});

export const loginSchema = z.object({
  email: z.email("Enter a valid email address").max(254),
  password: z.string().min(1, "Password is required"),
});

export const forgotPasswordSchema = z.object({
  email: z.email("Enter a valid email address").max(254),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(1, "Reset token is required"),
  password: passwordSchema,
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
