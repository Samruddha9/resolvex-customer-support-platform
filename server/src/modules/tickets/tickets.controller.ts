import { Request, Response, NextFunction } from "express";
import type { MembershipRole } from "@prisma/client";
import { AppError } from "../../middleware/error-handler";
import * as ticketService from "./tickets.service";
import * as accessLinksService from "../access-links/access-links.service";
import type { ListTicketsQuery } from "./tickets.schemas";
import type { PortalMessagesQuery, ReplyBodyInput } from "../portal/portal.schemas";

function workspaceContext(req: Request): {
  actorUserId: string;
  businessId: string;
  role: MembershipRole;
} {
  if (!req.user || !req.membership) {
    throw new AppError(403, "NO_MEMBERSHIP", "An active workspace membership is required.");
  }
  return {
    actorUserId: req.user.id,
    businessId: req.membership.businessId,
    role: req.membership.role,
  };
}

export async function list(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { businessId } = workspaceContext(req);
    res
      .status(200)
      .json(
        await ticketService.listTickets(businessId, req.query as unknown as ListTicketsQuery)
      );
  } catch (err) {
    next(err);
  }
}

export async function getById(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { businessId } = workspaceContext(req);
    const ticket = await ticketService.getTicket(businessId, req.params.ticketId);
    res.status(200).json({ ticket });
  } catch (err) {
    next(err);
  }
}

export async function create(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { actorUserId, businessId } = workspaceContext(req);
    const { ticket, access } = await ticketService.createTicket(
      actorUserId,
      businessId,
      req.body
    );
    res.status(201).json({ ticket, access });
  } catch (err) {
    next(err);
  }
}

export async function update(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { actorUserId, businessId } = workspaceContext(req);
    const ticket = await ticketService.updateTicket(
      actorUserId,
      businessId,
      req.params.ticketId,
      req.body
    );
    res.status(200).json({ ticket });
  } catch (err) {
    next(err);
  }
}

export async function updateStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { actorUserId, businessId } = workspaceContext(req);
    const ticket = await ticketService.updateTicketStatus(
      actorUserId,
      businessId,
      req.params.ticketId,
      req.body
    );
    res.status(200).json({ ticket });
  } catch (err) {
    next(err);
  }
}

export async function updatePriority(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { actorUserId, businessId } = workspaceContext(req);
    const ticket = await ticketService.updateTicketPriority(
      actorUserId,
      businessId,
      req.params.ticketId,
      req.body
    );
    res.status(200).json({ ticket });
  } catch (err) {
    next(err);
  }
}

export async function assign(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { actorUserId, businessId } = workspaceContext(req);
    const ticket = await ticketService.assignTicket(
      actorUserId,
      businessId,
      req.params.ticketId,
      req.body
    );
    res.status(200).json({ ticket });
  } catch (err) {
    next(err);
  }
}

export async function addNote(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { actorUserId, businessId } = workspaceContext(req);
    const note = await ticketService.addTicketNote(
      actorUserId,
      businessId,
      req.params.ticketId,
      req.body
    );
    res.status(201).json({ note });
  } catch (err) {
    next(err);
  }
}

export async function createMessage(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { actorUserId, businessId } = workspaceContext(req);
    const message = await ticketService.createTicketMessage(
      actorUserId,
      businessId,
      req.params.ticketId,
      (req.body as ReplyBodyInput).body
    );
    res.status(201).json({ message });
  } catch (err) {
    next(err);
  }
}

export async function listMessages(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { businessId } = workspaceContext(req);
    res
      .status(200)
      .json(
        await ticketService.getTicketMessages(
          businessId,
          req.params.ticketId,
          req.query as unknown as PortalMessagesQuery
        )
      );
  } catch (err) {
    next(err);
  }
}

export async function listAccessLinks(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { businessId } = workspaceContext(req);
    res.status(200).json(await accessLinksService.listAccessLinks(businessId, req.params.ticketId));
  } catch (err) {
    next(err);
  }
}

export async function issueAccessLink(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { actorUserId, businessId } = workspaceContext(req);
    const result = await accessLinksService.issueAccessLink(actorUserId, businessId, req.params.ticketId);
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
}

export async function reissueAccessLink(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { actorUserId, businessId } = workspaceContext(req);
    const result = await accessLinksService.reissueAccessLink(actorUserId, businessId, req.params.ticketId);
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

export async function revokeAccessLink(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { actorUserId, businessId } = workspaceContext(req);
    const result = await accessLinksService.revokeAccessLink(
      actorUserId,
      businessId,
      req.params.ticketId,
      req.params.linkId
    );
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}
