import { Prisma } from "@prisma/client";
import type { CustomerStatus, MembershipRole } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { AppError } from "../../middleware/error-handler";
import * as ticketService from "../tickets/tickets.service";
import type { ListCustomerTicketsQuery } from "../tickets/tickets.schemas";
import type { TicketListResult } from "../tickets/tickets.service";
import type {
  CreateCustomerInput,
  ListCustomersQuery,
  UpdateCustomerInput,
} from "./customers.schemas";

const EDITABLE_FIELDS = ["name", "email", "phone", "company", "notes"] as const;
type EditableField = (typeof EDITABLE_FIELDS)[number];

export interface CustomerListItemDto {
  customerId: string;
  name: string;
  email: string | null;
  phone: string | null;
  company: string | null;
  status: CustomerStatus;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CustomerTicketStatsDto {
  total: number;
  open: number;
  inProgress: number;
  waiting: number;
  resolved: number;
}

export interface CustomerDetailDto extends CustomerListItemDto {
  /** Present only in OWNER responses; omitted entirely for AGENT. */
  notes?: string | null;
  ticketStats: CustomerTicketStatsDto;
  lastTicketInteractionAt: Date | null;
}

/** Detail DTO before ticket summary fields are attached. */
type CustomerBaseDetailDto = Omit<
  CustomerDetailDto,
  "ticketStats" | "lastTicketInteractionAt"
>;

export interface CustomerListResult {
  customers: CustomerListItemDto[];
  page: number;
  pageSize: number;
  total: number;
}

type CustomerRecord = Prisma.CustomerGetPayload<Record<string, never>>;

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function normalizeNullableEmail(email: string | null | undefined): string | null {
  if (email == null) return null;
  const normalized = normalizeEmail(email);
  return normalized === "" ? null : normalized;
}

function emptyToNull(value: string | null | undefined): string | null {
  if (value == null) return null;
  return value.trim() === "" ? null : value;
}

function toListItem(customer: CustomerRecord): CustomerListItemDto {
  return {
    customerId: customer.id,
    name: customer.name,
    email: customer.email,
    phone: customer.phone,
    company: customer.company,
    status: customer.status,
    archivedAt: customer.archivedAt,
    createdAt: customer.createdAt,
    updatedAt: customer.updatedAt,
  };
}

function toDetailDto(
  customer: CustomerRecord,
  includeNotes: boolean
): CustomerBaseDetailDto {
  const base = toListItem(customer);
  return includeNotes ? { ...base, notes: customer.notes } : base;
}

async function ticketSummaryFor(customerId: string): Promise<{
  ticketStats: CustomerTicketStatsDto;
  lastTicketInteractionAt: Date | null;
}> {
  const [groups, aggregate, latestNote] = await Promise.all([
    prisma.ticket.groupBy({
      by: ["status"],
      where: { customerId },
      _count: { _all: true },
    }),
    prisma.ticket.aggregate({
      where: { customerId },
      _max: { updatedAt: true },
    }),
    prisma.internalNote.findFirst({
      where: { ticket: { customerId } },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    }),
  ]);

  const stats: CustomerTicketStatsDto = {
    total: 0,
    open: 0,
    inProgress: 0,
    waiting: 0,
    resolved: 0,
  };
  for (const group of groups) {
    const count = group._count._all;
    stats.total += count;
    switch (group.status) {
      case "OPEN":
        stats.open = count;
        break;
      case "IN_PROGRESS":
        stats.inProgress = count;
        break;
      case "WAITING":
        stats.waiting = count;
        break;
      case "RESOLVED":
        stats.resolved = count;
        break;
    }
  }

  const timestamps = [aggregate._max.updatedAt, latestNote?.createdAt].filter(
    (value): value is Date => value instanceof Date
  );
  const lastTicketInteractionAt =
    timestamps.length > 0
      ? new Date(Math.max(...timestamps.map((t) => t.getTime())))
      : null;

  return { ticketStats: stats, lastTicketInteractionAt };
}

async function withTicketSummary(
  dto: CustomerBaseDetailDto
): Promise<CustomerDetailDto> {
  return { ...dto, ...(await ticketSummaryFor(dto.customerId)) };
}

async function assertCustomerVisible(
  businessId: string,
  customerId: string,
  role: MembershipRole
): Promise<void> {
  const customer = await prisma.customer.findFirst({
    where: { id: customerId, businessId },
    select: { id: true, status: true },
  });
  if (!customer) throw customerNotFound();
  // Archived records are OWNER-only; AGENT receives 404 (no existence leak).
  if (customer.status === "ARCHIVED" && role !== "OWNER") {
    throw customerNotFound();
  }
}

export async function listCustomerTickets(
  businessId: string,
  role: MembershipRole,
  customerId: string,
  query: ListCustomerTicketsQuery
): Promise<TicketListResult> {
  await assertCustomerVisible(businessId, customerId, role);
  return ticketService.listCustomerTickets(businessId, customerId, query);
}

function isUniqueViolation(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002"
  );
}

function customerNotFound(): AppError {
  return new AppError(404, "CUSTOMER_NOT_FOUND", "Customer not found.");
}

function emailExists(): AppError {
  return new AppError(
    409,
    "CUSTOMER_EMAIL_EXISTS",
    "A customer with this email already exists in this workspace."
  );
}

async function assertEmailAvailable(
  businessId: string,
  email: string | null,
  excludeId?: string
): Promise<void> {
  if (!email) return;
  const existing = await prisma.customer.findFirst({
    where: {
      businessId,
      email,
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    select: { id: true },
  });
  if (existing) throw emailExists();
}

export async function listCustomers(
  businessId: string,
  role: MembershipRole,
  query: ListCustomersQuery
): Promise<CustomerListResult> {
  const wantsArchived = query.archived === "true";
  if (wantsArchived && role !== "OWNER") {
    throw new AppError(403, "FORBIDDEN", "You do not have permission to perform this action.");
  }

  const where: Prisma.CustomerWhereInput = {
    businessId,
    status: wantsArchived ? "ARCHIVED" : "ACTIVE",
  };

  const q = query.q;
  if (q) {
    where.OR = [
      { name: { contains: q, mode: "insensitive" } },
      { email: { contains: q, mode: "insensitive" } },
    ];
  }

  const [total, rows] = await Promise.all([
    prisma.customer.count({ where }),
    prisma.customer.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
  ]);

  return {
    customers: rows.map(toListItem),
    page: query.page,
    pageSize: query.pageSize,
    total,
  };
}

export async function getCustomer(
  businessId: string,
  customerId: string,
  role: MembershipRole
): Promise<CustomerDetailDto> {
  const customer = await prisma.customer.findFirst({
    where: { id: customerId, businessId },
  });
  if (!customer) throw customerNotFound();
  // Archived records are OWNER-only; AGENT receives 404 (no existence leak).
  if (customer.status === "ARCHIVED" && role !== "OWNER") {
    throw customerNotFound();
  }
  return withTicketSummary(toDetailDto(customer, role === "OWNER"));
}

export async function createCustomer(
  actorUserId: string,
  businessId: string,
  input: CreateCustomerInput
): Promise<CustomerDetailDto> {
  const email = normalizeNullableEmail(input.email);
  await assertEmailAvailable(businessId, email);

  try {
    const customer = await prisma.$transaction(async (tx) => {
      const created = await tx.customer.create({
        data: {
          businessId,
          name: input.name,
          email,
          phone: emptyToNull(input.phone),
          company: emptyToNull(input.company),
          notes: emptyToNull(input.notes),
        },
      });

      await tx.auditLog.create({
        data: {
          businessId,
          actorUserId,
          action: "CUSTOMER_CREATED",
          targetType: "CUSTOMER",
          targetId: created.id,
          metadata: { customerId: created.id },
        },
      });

      return created;
    });

    return withTicketSummary(toDetailDto(customer, true));
  } catch (err) {
    if (isUniqueViolation(err)) throw emailExists();
    throw err;
  }
}

function effectiveValue(
  field: EditableField,
  input: UpdateCustomerInput,
  customer: CustomerRecord
): unknown {
  if (!(field in input)) return customer[field];
  const value = input[field];
  if (field === "email") return normalizeNullableEmail(value as string | null | undefined);
  if (field === "name") return value === undefined ? customer[field] : value;
  return emptyToNull(value as string | null | undefined);
}

export async function updateCustomer(
  actorUserId: string,
  businessId: string,
  customerId: string,
  input: UpdateCustomerInput
): Promise<CustomerDetailDto> {
  const current = await prisma.customer.findFirst({
    where: { id: customerId, businessId },
  });
  if (!current) throw customerNotFound();
  if (current.status === "ARCHIVED") {
    throw new AppError(
      409,
      "CUSTOMER_ARCHIVED",
      "Archived customers cannot be edited. Restore the customer first."
    );
  }

  const email =
    "email" in input ? normalizeNullableEmail(input.email) : current.email;
  if ("email" in input && email !== current.email) {
    await assertEmailAvailable(businessId, email, current.id);
  }

  const data: Prisma.CustomerUpdateInput = {};
  const changedFields: EditableField[] = [];

  for (const field of EDITABLE_FIELDS) {
    if (!(field in input)) continue;
    const next = effectiveValue(field, input, current);
    const prev = current[field];
    if (next !== prev) {
      changedFields.push(field);
      (data as Record<string, unknown>)[field] =
        field === "email" ? email : next;
    }
  }

  if (changedFields.length === 0) {
    return withTicketSummary(toDetailDto(current, true));
  }

  try {
    const customer = await prisma.$transaction(async (tx) => {
      const updated = await tx.customer.update({
        where: { id: current.id },
        data,
      });

      await tx.auditLog.create({
        data: {
          businessId,
          actorUserId,
          action: "CUSTOMER_UPDATED",
          targetType: "CUSTOMER",
          targetId: current.id,
          metadata: { customerId: current.id, changedFields },
        },
      });

      return updated;
    });

    return withTicketSummary(toDetailDto(customer, true));
  } catch (err) {
    if (isUniqueViolation(err)) throw emailExists();
    throw err;
  }
}

async function setCustomerArchived(
  actorUserId: string,
  businessId: string,
  customerId: string,
  archive: boolean
): Promise<CustomerDetailDto> {
  const fromStatus: CustomerStatus = archive ? "ACTIVE" : "ARCHIVED";
  const toStatus: CustomerStatus = archive ? "ARCHIVED" : "ACTIVE";

  const dto = await prisma.$transaction(async (tx) => {
    const current = await tx.customer.findFirst({
      where: { id: customerId, businessId },
    });
    if (!current) throw customerNotFound();

    if (archive && current.status === "ARCHIVED") {
      throw new AppError(
        409,
        "CUSTOMER_ALREADY_ARCHIVED",
        "This customer is already archived."
      );
    }
    if (!archive && current.status === "ACTIVE") {
      throw new AppError(
        409,
        "CUSTOMER_NOT_ARCHIVED",
        "Only archived customers can be restored."
      );
    }

    const updated = await tx.customer.updateMany({
      where: { id: current.id, businessId, status: fromStatus },
      data: { status: toStatus, archivedAt: archive ? new Date() : null },
    });

    if (updated.count !== 1) {
      throw new AppError(
        409,
        "CUSTOMER_STATE_CONFLICT",
        "The customer changed while updating. Refresh and try again."
      );
    }

    const customer = await tx.customer.findUniqueOrThrow({
      where: { id: current.id },
    });

    await tx.auditLog.create({
      data: {
        businessId,
        actorUserId,
        action: archive ? "CUSTOMER_ARCHIVED" : "CUSTOMER_RESTORED",
        targetType: "CUSTOMER",
        targetId: current.id,
        metadata: { customerId: current.id },
      },
    });

    return toDetailDto(customer, true);
  });

  return withTicketSummary(dto);
}

export function archiveCustomer(
  actorUserId: string,
  businessId: string,
  customerId: string
): Promise<CustomerDetailDto> {
  return setCustomerArchived(actorUserId, businessId, customerId, true);
}

export function restoreCustomer(
  actorUserId: string,
  businessId: string,
  customerId: string
): Promise<CustomerDetailDto> {
  return setCustomerArchived(actorUserId, businessId, customerId, false);
}
