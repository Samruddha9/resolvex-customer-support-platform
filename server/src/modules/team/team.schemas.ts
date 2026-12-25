import { z } from "zod";
import { passwordSchema } from "../../lib/passwords";

export const createInvitationSchema = z.object({
  email: z.email("Enter a valid email address").max(254),
});

export const acceptInvitationSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("existing"),
    token: z.string().min(1, "Invitation token is required"),
    password: z.string().min(1, "Password is required"),
  }),
  z.object({
    mode: z.literal("signup"),
    token: z.string().min(1, "Invitation token is required"),
    name: z.string().trim().min(1, "Name is required").max(120),
    password: passwordSchema,
  }),
]);

export const invitationParamsSchema = z.object({
  invitationId: z.string().min(1).max(64),
});

export const membershipParamsSchema = z.object({
  membershipId: z.string().min(1).max(64),
});

export type CreateInvitationInput = z.infer<typeof createInvitationSchema>;
export type AcceptInvitationInput = z.infer<typeof acceptInvitationSchema>;
export type InvitationParams = z.infer<typeof invitationParamsSchema>;
export type MembershipParams = z.infer<typeof membershipParamsSchema>;
