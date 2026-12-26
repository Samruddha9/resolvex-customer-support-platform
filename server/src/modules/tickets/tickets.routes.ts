import { Router, Request, Response, NextFunction } from "express";
import type { z } from "zod";
import { parseBody } from "../../lib/validate";
import { requireAuth } from "../../middleware/authentication";
import { requireMembership, requireRole } from "../../middleware/authorization";
import { ticketLimiter } from "../../middleware/rate-limit";
import {
  createTicketNoteSchema,
  createTicketSchema,
  listTicketsQuerySchema,
  ticketAssignmentSchema,
  ticketParamsSchema,
  ticketPriorityUpdateSchema,
  ticketStatusUpdateSchema,
  updateTicketSchema,
} from "./tickets.schemas";
import * as ticketController from "./tickets.controller";

export const ticketsRouter = Router();

function validate(schema: z.ZodType) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      req.body = parseBody(schema, req.body);
      next();
    } catch (err) {
      next(err);
    }
  };
}

function validateParams(schema: z.ZodType) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      req.params = parseBody(schema, req.params) as Request["params"];
      next();
    } catch (err) {
      next(err);
    }
  };
}

function validateQuery(schema: z.ZodType) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      req.query = parseBody(schema, req.query) as Request["query"];
      next();
    } catch (err) {
      next(err);
    }
  };
}

const readGuard = [requireAuth, requireMembership, requireRole("OWNER", "AGENT")] as const;
const mutationGuards = [ticketLimiter, ...readGuard] as const;

ticketsRouter.get(
  "/",
  ...readGuard,
  validateQuery(listTicketsQuerySchema),
  ticketController.list
);

ticketsRouter.post(
  "/",
  ...mutationGuards,
  validate(createTicketSchema),
  ticketController.create
);

ticketsRouter.get(
  "/:ticketId",
  ...readGuard,
  validateParams(ticketParamsSchema),
  ticketController.getById
);

ticketsRouter.patch(
  "/:ticketId",
  ...mutationGuards,
  validateParams(ticketParamsSchema),
  validate(updateTicketSchema),
  ticketController.update
);

ticketsRouter.post(
  "/:ticketId/status",
  ...mutationGuards,
  validateParams(ticketParamsSchema),
  validate(ticketStatusUpdateSchema),
  ticketController.updateStatus
);

ticketsRouter.post(
  "/:ticketId/priority",
  ...mutationGuards,
  validateParams(ticketParamsSchema),
  validate(ticketPriorityUpdateSchema),
  ticketController.updatePriority
);

ticketsRouter.post(
  "/:ticketId/assignment",
  ...mutationGuards,
  validateParams(ticketParamsSchema),
  validate(ticketAssignmentSchema),
  ticketController.assign
);

ticketsRouter.post(
  "/:ticketId/notes",
  ...mutationGuards,
  validateParams(ticketParamsSchema),
  validate(createTicketNoteSchema),
  ticketController.addNote
);
