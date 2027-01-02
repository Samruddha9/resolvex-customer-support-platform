import { Prisma } from "@prisma/client";
import type {
  TicketCategory,
  TicketPriority,
  TicketStatus,
} from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { appendTicketOutboxEvent } from "../../lib/outbox";
import { nextTicketReference } from "../../lib/ticket-references";
import { customerAccessTokenTtlMs } from "../../config/env";
import { generateToken, hashToken } from "../../lib/tokens";
import { queueStaffAccessLinkEmailTx } from "../../lib/access-link-email";
import { resolveEmailSecretKeyringFromEnv } from "../../integrations/email/runtime";
import { AppError } from "../../middleware/error-handler";
import { buildAccessUrl } from "../access-links/access-links.dto";
import {
  decodeMessageCursor,
  encodeMessageCursor,
  toPortalMessageDto,
  type PortalMessageDto,
} from "../portal/portal.dto";
import type { PortalMessagesQuery } from "../portal/portal.schemas";
import type {
  CreateTicketInput,
  CreateTicketNoteInput,
  ListTicketsQuery,
  TicketAssignmentInput,
  TicketPriorityUpdateInput,
  TicketStatusUpdateInput,
  UpdateTicketInput,
} from "./tickets.schemas";

const ticketListInclude = {
  customer: { select: { id: true, name: true, email: true } },
  assignee: {
    select: { id: true, user: { select: { id: true, name: true } } },
  },
} as const;

const ticketDetailInclude = {
  ...ticketListInclude,
  createdBy: { select: { id: true, name: true } },
  internalNotes: {
    orderBy: { createdAt: "asc" as const },
    include: { author: { select: { id: true, name: true } } },
  },
} as const;

type TicketListRecord = Prisma.TicketGetPayload<{
  include: typeof ticketListInclude;
}>;
type TicketDetailRecord = Prisma.TicketGetPayload<{
  include: typeof ticketDetailInclude;
}>;

export interface CustomerSummaryDto {
  customerId: string;
  name: string;
  email: string | null;
}

export interface AssigneeSummaryDto {
  membershipId: string;
  userId: string;
  name: string;
}

export interface CreatorSummaryDto {
  userId: string;
  name: string;
}

export interface InternalNoteDto {
  noteId: string;
  body: string;
  author: CreatorSummaryDto | null;
  createdAt: Date;
}

export interface TicketListItemDto {
  ticketId: string;
  reference: string;
  subject: string;
  category: TicketCategory | null;
  status: TicketStatus;
  priority: TicketPriority;
  customer: CustomerSummaryDto;
  assignee: AssigneeSummaryDto | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface TicketDetailDto extends TicketListItemDto {
  description: string;
  creator: CreatorSummaryDto | null;
  notes: InternalNoteDto[];
}

export interface TicketListResult {
  tickets: TicketListItemDto[];
  page: number;
  pageSize: number;
  total: number;
}

/**
 * Staff ticket creation result. `access` carries the one-time raw access
 * URL for the automatically issued STAFF_CREATE link — disclosed exactly
 * once in this response and never persisted or returned again.
 */
export interface CreateTicketResult {
  ticket: TicketDetailDto;
  access: { url: string; expiresAt: Date };
}

function toCustomerSummary(
  customer: TicketListRecord["customer"]
): CustomerSummaryDto {
  return { customerId: customer.id, name: customer.name, email: customer.email };
}

function toAssigneeSummary(
  assignee: TicketListRecord["assignee"]
): AssigneeSummaryDto | null {
  if (!assignee) return null;
  return {
    membershipId: assignee.id,
    userId: assignee.user.id,
    name: assignee.user.name,
  };
}

function toCreatorSummary(
  user: { id: string; name: string } | null
): CreatorSummaryDto | null {
  if (!user) return null;
  return { userId: user.id, name: user.name };
}

function toListItem(ticket: TicketListRecord): TicketListItemDto {
  return {
    ticketId: ticket.id,
    reference: ticket.reference,
    subject: ticket.subject,
    category: ticket.category,
    status: ticket.status,
    priority: ticket.priority,
    customer: toCustomerSummary(ticket.customer),
    assignee: toAssigneeSummary(ticket.assignee),
    createdAt: ticket.createdAt,
    updatedAt: ticket.updatedAt,
  };
}

function toDetailDto(ticket: TicketDetailRecord): TicketDetailDto {
  return {
    ...toListItem(ticket),
    description: ticket.description,
    creator: toCreatorSummary(ticket.createdBy),
    notes: ticket.internalNotes.map((note) => ({
      noteId: note.id,
      body: note.body,
      author: toCreatorSummary(note.author),
      createdAt: note.createdAt,
    })),
  };
}

function ticketNotFound(): AppError {
  return new AppError(404, "TICKET_NOT_FOUND", "Ticket not found.");
}

function customerNotFound(): AppError {
  return new AppError(404, "CUSTOMER_NOT_FOUND", "Customer not found.");
}

function assigneeNotFound(): AppError {
  return new AppError(
    404,
    "ASSIGNEE_NOT_FOUND",
    "An active agent with this ID was not found in this workspace."
  );
}

function isUniqueViolation(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002"
  );
}

function stateConflict(): AppError {
  return new AppError(
    409,
    "TICKET_STATE_CONFLICT",
    "The ticket changed while updating. Refresh and try again."
  );
}

function buildListWhere(
  businessId: string,
  customerId: string | undefined,
  query: ListTicketsQuery
): Prisma.TicketWhereInput {
  const where: Prisma.TicketWhereInput = { businessId };
  if (customerId) where.customerId = customerId;
  if (query.status) where.status = query.status;
  if (query.priority) where.priority = query.priority;
  if (query.category) where.category = query.category;
  if (query.customerId) where.customerId = query.customerId;
  if (query.assigneeId === "unassigned") {
    where.assigneeId = null;
  } else if (query.assigneeId) {
    where.assigneeId = query.assigneeId;
  }
  if (query.from || query.to) {
    where.createdAt = {
      ...(query.from ? { gte: query.from } : {}),
      ...(query.to ? { lte: query.to } : {}),
    };
  }
  if (query.q) {
    where.OR = [
      { reference: { contains: query.q, mode: "insensitive" } },
      { subject: { contains: query.q, mode: "insensitive" } },
      { customer: { name: { contains: query.q, mode: "insensitive" } } },
      { customer: { email: { contains: query.q, mode: "insensitive" } } },
    ];
  }
  return where;
}

function listOrderBy(query: ListTicketsQuery): Prisma.TicketOrderByWithRelationInput[] {
  return [{ [query.sortBy]: query.sortDir }, { id: "asc" }];
}

async function runTicketList(
  tx: Prisma.TransactionClient | typeof prisma,
  where: Prisma.TicketWhereInput,
  query: ListTicketsQuery
): Promise<TicketListResult> {
  const [total, rows] = await Promise.all([
    tx.ticket.count({ where }),
    tx.ticket.findMany({
      where,
      include: ticketListInclude,
      orderBy: listOrderBy(query),
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
  ]);
  return {
    tickets: rows.map(toListItem),
    page: query.page,
    pageSize: query.pageSize,
    total,
  };
}

export async function listTickets(
  businessId: string,
  query: ListTicketsQuery
): Promise<TicketListResult> {
  return runTicketList(prisma, buildListWhere(businessId, undefined, query), query);
}

/**
 * Paginated ticket history for a customer. The caller is responsible for
 * customer existence and archived-customer role checks.
 */
export async function listCustomerTickets(
  businessId: string,
  customerId: string,
  query: ListTicketsQuery
): Promise<TicketListResult> {
  return runTicketList(prisma, buildListWhere(businessId, customerId, query), query);
}

async function assertAssignableAgent(
  tx: Prisma.TransactionClient,
  businessId: string,
  assigneeId: string
): Promise<void> {
  const membership = await tx.membership.findFirst({
    where: { id: assigneeId, businessId, role: "AGENT", status: "ACTIVE" },
    select: { id: true },
  });
  if (!membership) throw assigneeNotFound();
}

export async function createTicket(
  actorUserId: string,
  businessId: string,
  input: CreateTicketInput
): Promise<CreateTicketResult> {
  try {
    const { ticket, access } = await prisma.$transaction(async (tx) => {
      const customer = await tx.customer.findFirst({
        where: { id: input.customerId, businessId },
        select: {
          id: true,
          status: true,
          email: true,
          emailVerifiedEmail: true,
          emailVerifiedAt: true,
        },
      });
      if (!customer) throw customerNotFound();
      if (customer.status === "ARCHIVED") {
        throw new AppError(
          409,
          "CUSTOMER_ARCHIVED",
          "Archived customers cannot receive new tickets."
        );
      }

      if (input.assigneeId) {
        await assertAssignableAgent(tx, businessId, input.assigneeId);
      }

      const reference = await nextTicketReference(tx, businessId);

      const created = await tx.ticket.create({
        data: {
          businessId,
          customerId: customer.id,
          reference,
          subject: input.subject,
          description: input.description,
          category: input.category ?? null,
          priority: input.priority ?? "MEDIUM",
          assigneeId: input.assigneeId ?? null,
          createdByUserId: actorUserId,
        },
        include: ticketDetailInclude,
      });

      await tx.auditLog.create({
        data: {
          businessId,
          actorUserId,
          action: "TICKET_CREATED",
          targetType: "TICKET",
          targetId: created.id,
          metadata: {
            ticketId: created.id,
            reference: created.reference,
            customerId: created.customerId,
          },
        },
      });

      // Approved Phase 6 requirement (Business-Decisions §8.7): every
      // staff-created ticket automatically receives a customer access link
      // (source STAFF_CREATE). The raw token is hashed before persistence
      // and its URL is disclosed only in this creation response.
      const rawAccessToken = generateToken();
      const accessToken = await tx.customerAccessToken.create({
        data: {
          businessId,
          ticketId: created.id,
          customerId: customer.id,
          tokenHash: hashToken(rawAccessToken),
          status: "ACTIVE",
          expiresAt: new Date(Date.now() + customerAccessTokenTtlMs),
          source: "STAFF_CREATE",
          createdByUserId: actorUserId,
        },
      });

      await tx.auditLog.create({
        data: {
          businessId,
          actorUserId,
          action: "CUSTOMER_ACCESS_ISSUED",
          targetType: "TICKET",
          targetId: created.id,
          metadata: {
            accessLinkId: accessToken.id,
            source: "STAFF_CREATE",
          },
        },
      });

      // Phase 7A S3d (contract Rev 2.7 §3.4/§14.6): email the access
      // link when the customer is verified. Supplementary channel —
      // skipped silently when email is unconfigured or the customer is
      // unverified (staff still holds the URL; D-E1 covers later
      // verification).
      const accessLinkKeyring = resolveEmailSecretKeyringFromEnv();
      if (accessLinkKeyring) {
        const biz = await tx.business.findUnique({
          where: { id: businessId },
          select: { name: true },
        });
        await queueStaffAccessLinkEmailTx(tx, {
          accessTokenId: accessToken.id,
          rawToken: rawAccessToken,
          ticketId: created.id,
          customerId: customer.id,
          businessId,
          customerEmail: customer.email,
          customerEmailVerifiedEmail: customer.emailVerifiedEmail,
          customerEmailVerifiedAt: customer.emailVerifiedAt,
          businessName: biz?.name ?? "ResolveX",
          reference: created.reference,
          secretKeyring: accessLinkKeyring,
          tokenSource: "STAFF_CREATE",
        });
      }

      // Phase 7A S2a (7A-02/7A-39): durable outbox event in the same tx.
      await appendTicketOutboxEvent(tx, {
        businessId,
        ticketId: created.id,
        type: "TICKET_CREATED",
        payload: {
          actorUserId,
          customerId: customer.id,
          assigneeMembershipId: input.assigneeId ?? null,
        },
      });

      return {
        ticket: created,
        access: {
          url: buildAccessUrl(rawAccessToken),
          expiresAt: accessToken.expiresAt,
        },
      };
    });

    return { ticket: toDetailDto(ticket), access };
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new AppError(
        409,
        "TICKET_REFERENCE_CONFLICT",
        "A ticket with this reference already exists. Please retry."
      );
    }
    throw err;
  }
}

export async function getTicket(
  businessId: string,
  ticketId: string
): Promise<TicketDetailDto> {
  const ticket = await prisma.ticket.findFirst({
    where: { id: ticketId, businessId },
    include: ticketDetailInclude,
  });
  if (!ticket) throw ticketNotFound();
  return toDetailDto(ticket);
}

const EDITABLE_FIELDS = ["subject", "description", "category"] as const;
type EditableField = (typeof EDITABLE_FIELDS)[number];

export async function updateTicket(
  actorUserId: string,
  businessId: string,
  ticketId: string,
  input: UpdateTicketInput
): Promise<TicketDetailDto> {
  return prisma.$transaction(async (tx) => {
    const current = await tx.ticket.findFirst({
      where: { id: ticketId, businessId },
      include: ticketDetailInclude,
    });
    if (!current) throw ticketNotFound();

    const data: Prisma.TicketUpdateInput = {};
    const changedFields: EditableField[] = [];
    // Guard the update on the previously-read values of every field being
    // written, so a concurrent edit to the same field forces a conflict
    // instead of a silent lost update or stale audit metadata.
    const guardWhere: Prisma.TicketWhereInput = {
      id: current.id,
      businessId,
    };

    for (const field of EDITABLE_FIELDS) {
      if (!(field in input)) continue;
      const next = input[field];
      const prev = current[field];
      if (next !== prev) {
        changedFields.push(field);
        (data as Record<string, unknown>)[field] =
          next === undefined ? prev : next;
        (guardWhere as Record<string, unknown>)[field] = prev;
      }
    }

    if (changedFields.length === 0) {
      return toDetailDto(current);
    }

    const result = await tx.ticket.updateMany({
      where: guardWhere,
      data,
    });
    if (result.count !== 1) {
      throw stateConflict();
    }

    const updated = await tx.ticket.findUniqueOrThrow({
      where: { id: current.id },
      include: ticketDetailInclude,
    });

    await tx.auditLog.create({
      data: {
        businessId,
        actorUserId,
        action: "TICKET_UPDATED",
        targetType: "TICKET",
        targetId: current.id,
        metadata: { ticketId: current.id, changedFields },
      },
    });

    return toDetailDto(updated);
  });
}

async function transitionTicketField(
  actorUserId: string,
  businessId: string,
  ticketId: string,
  input: { status?: TicketStatus; priority?: TicketPriority },
  audit: {
    action: "TICKET_STATUS_CHANGED" | "TICKET_PRIORITY_CHANGED";
    field: "status" | "priority";
    conflictCode: string;
  }
): Promise<TicketDetailDto> {
  const current = await prisma.ticket.findFirst({
    where: { id: ticketId, businessId },
    include: ticketDetailInclude,
  });
  if (!current) throw ticketNotFound();

  const next = input[audit.field];
  const prev = current[audit.field];
  if (next === prev) {
    return toDetailDto(current);
  }

  const ticket = await prisma.$transaction(async (tx) => {
    const result = await tx.ticket.updateMany({
      where: { id: current.id, businessId, [audit.field]: prev },
      data: { [audit.field]: next },
    });
    if (result.count !== 1) {
      throw new AppError(
        409,
        audit.conflictCode,
        "The ticket changed while updating. Refresh and try again."
      );
    }

    const updated = await tx.ticket.findUniqueOrThrow({
      where: { id: current.id },
      include: ticketDetailInclude,
    });

    await tx.auditLog.create({
      data: {
        businessId,
        actorUserId,
        action: audit.action,
        targetType: "TICKET",
        targetId: current.id,
        metadata: { ticketId: current.id, from: prev, to: next },
      },
    });

    // Phase 7A S2a (7A-12/7A-28/7A-39): status transitions only — priority
    // changes share this helper but are excluded from the event catalog.
    if (audit.field === "status") {
      await appendTicketOutboxEvent(tx, {
        businessId,
        ticketId: current.id,
        type: "TICKET_STATUS_CHANGED",
        payload: {
          actorUserId,
          from: prev as TicketStatus,
          to: next as TicketStatus,
        },
      });
    }

    return updated;
  });

  return toDetailDto(ticket);
}

export function updateTicketStatus(
  actorUserId: string,
  businessId: string,
  ticketId: string,
  input: TicketStatusUpdateInput
): Promise<TicketDetailDto> {
  return transitionTicketField(actorUserId, businessId, ticketId, input, {
    action: "TICKET_STATUS_CHANGED",
    field: "status",
    conflictCode: "TICKET_STATE_CONFLICT",
  });
}

export function updateTicketPriority(
  actorUserId: string,
  businessId: string,
  ticketId: string,
  input: TicketPriorityUpdateInput
): Promise<TicketDetailDto> {
  return transitionTicketField(actorUserId, businessId, ticketId, input, {
    action: "TICKET_PRIORITY_CHANGED",
    field: "priority",
    conflictCode: "TICKET_STATE_CONFLICT",
  });
}

export async function assignTicket(
  actorUserId: string,
  businessId: string,
  ticketId: string,
  input: TicketAssignmentInput
): Promise<TicketDetailDto> {
  const current = await prisma.ticket.findFirst({
    where: { id: ticketId, businessId },
    include: ticketDetailInclude,
  });
  if (!current) throw ticketNotFound();

  const nextAssigneeId = input.assigneeId;
  if (nextAssigneeId === current.assigneeId) {
    return toDetailDto(current);
  }

  const ticket = await prisma.$transaction(async (tx) => {
    if (nextAssigneeId) {
      await assertAssignableAgent(tx, businessId, nextAssigneeId);
    }

    const result = await tx.ticket.updateMany({
      where: { id: current.id, businessId, assigneeId: current.assigneeId },
      data: { assigneeId: nextAssigneeId },
    });
    if (result.count !== 1) {
      throw stateConflict();
    }

    const updated = await tx.ticket.findUniqueOrThrow({
      where: { id: current.id },
      include: ticketDetailInclude,
    });

    await tx.auditLog.create({
      data: {
        businessId,
        actorUserId,
        action: "TICKET_ASSIGNED",
        targetType: "TICKET",
        targetId: current.id,
        metadata: {
          ticketId: current.id,
          from: current.assigneeId,
          to: nextAssigneeId,
        },
      },
    });

    // Phase 7A S2a (7A-13/7A-39): covers assign, reassign and unassign.
    await appendTicketOutboxEvent(tx, {
      businessId,
      ticketId: current.id,
      type: "TICKET_ASSIGNMENT_CHANGED",
      payload: {
        actorUserId,
        fromAssigneeMembershipId: current.assigneeId,
        toAssigneeMembershipId: nextAssigneeId,
      },
    });

    return updated;
  });

  return toDetailDto(ticket);
}

export async function addTicketNote(
  actorUserId: string,
  businessId: string,
  ticketId: string,
  input: CreateTicketNoteInput
): Promise<InternalNoteDto> {
  const note = await prisma.$transaction(async (tx) => {
    const ticket = await tx.ticket.findFirst({
      where: { id: ticketId, businessId },
      select: { id: true },
    });
    if (!ticket) throw ticketNotFound();

    const created = await tx.internalNote.create({
      data: {
        businessId,
        ticketId: ticket.id,
        authorUserId: actorUserId,
        body: input.body,
      },
      include: { author: { select: { id: true, name: true } } },
    });

    await tx.auditLog.create({
      data: {
        businessId,
        actorUserId,
        action: "TICKET_NOTE_ADDED",
        targetType: "TICKET",
        targetId: ticket.id,
        metadata: { ticketId: ticket.id, noteId: created.id },
      },
    });

    return created;
  });

  return {
    noteId: note.id,
    body: note.body,
    author: toCreatorSummary(note.author),
    createdAt: note.createdAt,
  };
}

export interface TicketMessagesResult {
  messages: PortalMessageDto[];
  pagination: { nextCursor: string | null; hasMore: boolean };
}

/**
 * Creates a STAFF public reply on a ticket owned by the authenticated
 * workspace. Sender identity comes exclusively from the staff auth context.
 * One transaction covers the tenant-scoped ticket check, message creation,
 * the Ticket.updatedAt bump, and the MESSAGE_CREATED audit; any failure
 * rolls back all writes. Status, priority, and assignment are never changed.
 */
export async function createTicketMessage(
  actorUserId: string,
  businessId: string,
  ticketId: string,
  body: string
): Promise<PortalMessageDto> {
  return prisma.$transaction(async (tx) => {
    const ticket = await tx.ticket.findFirst({
      where: { id: ticketId, businessId },
      select: { id: true },
    });
    if (!ticket) throw ticketNotFound();

    const message = await tx.message.create({
      data: {
        ticketId,
        senderType: "STAFF",
        userId: actorUserId,
        customerId: null,
        body,
      },
    });

    await tx.ticket.update({
      where: { id: ticketId },
      data: { updatedAt: new Date() },
    });

    await tx.auditLog.create({
      data: {
        businessId,
        actorUserId,
        actorCustomerId: null,
        action: "MESSAGE_CREATED",
        targetType: "TICKET",
        targetId: ticketId,
        metadata: { messageId: message.id, senderType: "STAFF" },
      },
    });

    // Phase 7A S3d (contract Rev 2.7 §14.3): durable outbox event in the
    // same tx — drives the customer-facing CUSTOMER_STAFF_REPLY email.
    await appendTicketOutboxEvent(tx, {
      businessId,
      ticketId,
      type: "STAFF_MESSAGE_CREATED",
      payload: { actorUserId, messageId: message.id },
    });

    return toPortalMessageDto(message);
  });
}

/**
 * Returns one oldest-first page of public Message records for a ticket in
 * the authenticated workspace. InternalNote records are a separate model and
 * cannot appear. Keyset pagination on (createdAt, id) matches the portal
 * contract; the query is always pinned to the tenant-verified ticketId.
 */
export async function getTicketMessages(
  businessId: string,
  ticketId: string,
  query: PortalMessagesQuery
): Promise<TicketMessagesResult> {
  const ticket = await prisma.ticket.findFirst({
    where: { id: ticketId, businessId },
    select: { id: true },
  });
  if (!ticket) throw ticketNotFound();

  const cursor = query.cursor ? decodeMessageCursor(query.cursor) : null;

  const rows = await prisma.message.findMany({
    where: {
      ticketId,
      ...(cursor
        ? {
            OR: [
              { createdAt: { gt: cursor.createdAt } },
              { createdAt: cursor.createdAt, id: { gt: cursor.id } },
            ],
          }
        : {}),
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: query.limit + 1,
    select: { id: true, body: true, senderType: true, createdAt: true },
  });

  const hasMore = rows.length > query.limit;
  const page = rows.slice(0, query.limit);
  const last = page[page.length - 1];

  return {
    messages: page.map(toPortalMessageDto),
    pagination: {
      nextCursor: hasMore && last ? encodeMessageCursor(last) : null,
      hasMore,
    },
  };
}
