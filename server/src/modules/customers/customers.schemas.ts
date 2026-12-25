import { z } from "zod";

const optionalText = (max: number) =>
  z.string().trim().max(max).nullable().optional();

const emailField = z.preprocess(
  (value) => {
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    return trimmed === "" ? null : trimmed;
  },
  z.email("Enter a valid email address").max(254).nullable().optional()
);

export const createCustomerSchema = z.strictObject({
  name: z.string().trim().min(1, "Name is required").max(120),
  email: emailField,
  phone: optionalText(40),
  company: optionalText(160),
  notes: optionalText(2000),
});

export const updateCustomerSchema = z.strictObject({
  name: z.string().trim().min(1, "Name is required").max(120).optional(),
  email: emailField,
  phone: optionalText(40),
  company: optionalText(160),
  notes: optionalText(2000),
});

export const customerParamsSchema = z.object({
  customerId: z.string().min(1).max(64),
});

export const listCustomersQuerySchema = z.strictObject({
  q: z.string().trim().max(200).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  archived: z.enum(["true", "false"]).optional(),
});

export type CreateCustomerInput = z.infer<typeof createCustomerSchema>;
export type UpdateCustomerInput = z.infer<typeof updateCustomerSchema>;
export type CustomerParams = z.infer<typeof customerParamsSchema>;
export type ListCustomersQuery = z.infer<typeof listCustomersQuerySchema>;
