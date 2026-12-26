import { Request, Response, NextFunction } from "express";
import type { MembershipRole } from "@prisma/client";
import { AppError } from "../../middleware/error-handler";
import * as customerService from "./customers.service";
import type { ListCustomersQuery } from "./customers.schemas";
import type { ListCustomerTicketsQuery } from "../tickets/tickets.schemas";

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
    const { businessId, role } = workspaceContext(req);
    res
      .status(200)
      .json(
        await customerService.listCustomers(
          businessId,
          role,
          req.query as unknown as ListCustomersQuery
        )
      );
  } catch (err) {
    next(err);
  }
}

export async function getById(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { businessId, role } = workspaceContext(req);
    const customer = await customerService.getCustomer(
      businessId,
      req.params.customerId,
      role
    );
    res.status(200).json({ customer });
  } catch (err) {
    next(err);
  }
}

export async function listTickets(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { businessId, role } = workspaceContext(req);
    res.status(200).json(
      await customerService.listCustomerTickets(
        businessId,
        role,
        req.params.customerId,
        req.query as unknown as ListCustomerTicketsQuery
      )
    );
  } catch (err) {
    next(err);
  }
}

export async function create(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { actorUserId, businessId } = workspaceContext(req);
    const customer = await customerService.createCustomer(actorUserId, businessId, req.body);
    res.status(201).json({ customer });
  } catch (err) {
    next(err);
  }
}

export async function update(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { actorUserId, businessId } = workspaceContext(req);
    const customer = await customerService.updateCustomer(
      actorUserId,
      businessId,
      req.params.customerId,
      req.body
    );
    res.status(200).json({ customer });
  } catch (err) {
    next(err);
  }
}

export async function archive(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { actorUserId, businessId } = workspaceContext(req);
    const customer = await customerService.archiveCustomer(
      actorUserId,
      businessId,
      req.params.customerId
    );
    res.status(200).json({ customer });
  } catch (err) {
    next(err);
  }
}

export async function restore(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { actorUserId, businessId } = workspaceContext(req);
    const customer = await customerService.restoreCustomer(
      actorUserId,
      businessId,
      req.params.customerId
    );
    res.status(200).json({ customer });
  } catch (err) {
    next(err);
  }
}
