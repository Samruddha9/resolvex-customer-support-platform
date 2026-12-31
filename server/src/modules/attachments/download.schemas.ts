import { z } from "zod";

export const ticketAttachmentParamsSchema = z.object({
  ticketId: z.string().min(1).max(64),
  attachmentId: z.string().min(1).max(64),
});

export const ticketAttachmentsQuerySchema = z.object({}).strict();

export type TicketAttachmentParams = z.infer<typeof ticketAttachmentParamsSchema>;
