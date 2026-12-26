import { z } from "zod";

const ticketStatusSchema = z.enum(["OPEN", "IN_PROGRESS", "WAITING", "RESOLVED"]);
const ticketPrioritySchema = z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]);
const ticketCategorySchema = z.enum([
  "GENERAL",
  "TECHNICAL",
  "BILLING",
  "ACCOUNT",
  "OTHER",
]);

export const createTicketSchema = z.strictObject({
  customerId: z.string().min(1).max(64),
  subject: z.string().trim().min(1, "Subject is required").max(200),
  description: z.string().trim().min(1, "Description is required").max(10000),
  category: ticketCategorySchema.nullable().optional(),
  priority: ticketPrioritySchema.optional(),
  assigneeId: z.string().min(1).max(64).nullable().optional(),
});

export const updateTicketSchema = z.strictObject({
  subject: z.string().trim().min(1, "Subject is required").max(200).optional(),
  description: z
    .string()
    .trim()
    .min(1, "Description is required")
    .max(10000)
    .optional(),
  category: ticketCategorySchema.nullable().optional(),
});

export const ticketStatusUpdateSchema = z.strictObject({
  status: ticketStatusSchema,
});

export const ticketPriorityUpdateSchema = z.strictObject({
  priority: ticketPrioritySchema,
});

export const ticketAssignmentSchema = z.strictObject({
  assigneeId: z.string().min(1).max(64).nullable(),
});

export const createTicketNoteSchema = z.strictObject({
  body: z.string().trim().min(1, "Note body is required").max(5000),
});

export const ticketParamsSchema = z.object({
  ticketId: z.string().min(1).max(64),
});

const SORTABLE_FIELDS = ["createdAt", "updatedAt", "priority", "reference"] as const;

const ticketQueryShape = {
  q: z.string().trim().max(200).optional(),
  status: ticketStatusSchema.optional(),
  priority: ticketPrioritySchema.optional(),
  category: ticketCategorySchema.optional(),
  // Membership id of an assignee, or the literal "unassigned".
  assigneeId: z.string().min(1).max(64).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  sortBy: z.enum(SORTABLE_FIELDS).default("updatedAt"),
  sortDir: z.enum(["asc", "desc"]).default("desc"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
} as const;

export const listTicketsQuerySchema = z.strictObject({
  ...ticketQueryShape,
  customerId: z.string().min(1).max(64).optional(),
});

export const listCustomerTicketsQuerySchema = z.strictObject(ticketQueryShape);

export type CreateTicketInput = z.infer<typeof createTicketSchema>;
export type UpdateTicketInput = z.infer<typeof updateTicketSchema>;
export type TicketStatusUpdateInput = z.infer<typeof ticketStatusUpdateSchema>;
export type TicketPriorityUpdateInput = z.infer<typeof ticketPriorityUpdateSchema>;
export type TicketAssignmentInput = z.infer<typeof ticketAssignmentSchema>;
export type CreateTicketNoteInput = z.infer<typeof createTicketNoteSchema>;
export type TicketParams = z.infer<typeof ticketParamsSchema>;
export type ListTicketsQuery = z.infer<typeof listTicketsQuerySchema>;
export type ListCustomerTicketsQuery = z.infer<typeof listCustomerTicketsQuerySchema>;
