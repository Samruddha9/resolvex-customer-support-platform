import { z } from "zod";

export const accessLinkTicketParamsSchema = z.object({
  ticketId: z.string().min(1).max(64),
});

export const accessLinkRevokeParamsSchema = z.object({
  ticketId: z.string().min(1).max(64),
  linkId: z.string().min(1).max(64),
});

export type AccessLinkTicketParams = z.infer<typeof accessLinkTicketParamsSchema>;
export type AccessLinkRevokeParams = z.infer<typeof accessLinkRevokeParamsSchema>;
