import { z } from "zod";

export const customerTicketParamsSchema = z.object({
  ticketId: z.string().min(1).max(64),
});

export const exchangeCustomerAccessTokenSchema = z
  .object({
    token: z.string().min(1).max(256),
  })
  .strict();

export const portalMessagesQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().min(1).max(1024).optional(),
});

export const replyBodySchema = z.strictObject({
  body: z.string().trim().min(1, "Message body is required").max(10000),
});

export type ReplyBodyInput = z.infer<typeof replyBodySchema>;
export type CustomerTicketParams = z.infer<typeof customerTicketParamsSchema>;
export type ExchangeCustomerAccessTokenInput = z.infer<typeof exchangeCustomerAccessTokenSchema>;
export type PortalMessagesQuery = z.infer<typeof portalMessagesQuerySchema>;
