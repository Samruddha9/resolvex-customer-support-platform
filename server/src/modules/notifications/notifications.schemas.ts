import { z } from "zod";

export const listNotificationsQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().min(1).max(1024).optional(),
  unread: z.enum(["true", "false"]).optional(),
});

export const notificationParamsSchema = z.object({
  notificationId: z.string().min(1).max(64),
});

export type ListNotificationsQuery = z.infer<typeof listNotificationsQuerySchema>;
export type NotificationParams = z.infer<typeof notificationParamsSchema>;
