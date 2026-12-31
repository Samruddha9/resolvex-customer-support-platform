import { z } from "zod";

export const staffMessageAttachmentParamsSchema = z.object({
  ticketId: z.string().min(1).max(64),
  messageId: z.string().min(1).max(64),
});

export const staffNoteAttachmentParamsSchema = z.object({
  ticketId: z.string().min(1).max(64),
  noteId: z.string().min(1).max(64),
});

export const customerMessageAttachmentParamsSchema = z.object({
  ticketId: z.string().min(1).max(64),
  messageId: z.string().min(1).max(64),
});

export type StaffMessageAttachmentParams = z.infer<typeof staffMessageAttachmentParamsSchema>;
export type StaffNoteAttachmentParams = z.infer<typeof staffNoteAttachmentParamsSchema>;
export type CustomerMessageAttachmentParams = z.infer<typeof customerMessageAttachmentParamsSchema>;
