import { Router, Request, Response, NextFunction } from "express";
import type { z } from "zod";
import { parseBody } from "../../lib/validate";
import { requireAuth } from "../../middleware/authentication";
import { requireMembership, requireRole } from "../../middleware/authorization";
import { customerLimiter } from "../../middleware/rate-limit";
import {
  createCustomerSchema,
  customerParamsSchema,
  listCustomersQuerySchema,
  updateCustomerSchema,
} from "./customers.schemas";
import { listCustomerTicketsQuerySchema } from "../tickets/tickets.schemas";
import * as customerController from "./customers.controller";

export const customersRouter = Router();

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
const ownerGuard = [requireAuth, requireMembership, requireRole("OWNER")] as const;
const mutationGuards = [customerLimiter, ...ownerGuard] as const;

customersRouter.get("/", ...readGuard, validateQuery(listCustomersQuerySchema), customerController.list);

customersRouter.get(
  "/:customerId",
  ...readGuard,
  validateParams(customerParamsSchema),
  customerController.getById
);

customersRouter.get(
  "/:customerId/tickets",
  ...readGuard,
  validateParams(customerParamsSchema),
  validateQuery(listCustomerTicketsQuerySchema),
  customerController.listTickets
);

customersRouter.post(
  "/",
  ...mutationGuards,
  validate(createCustomerSchema),
  customerController.create
);

customersRouter.patch(
  "/:customerId",
  ...mutationGuards,
  validateParams(customerParamsSchema),
  validate(updateCustomerSchema),
  customerController.update
);

customersRouter.post(
  "/:customerId/archive",
  ...mutationGuards,
  validateParams(customerParamsSchema),
  customerController.archive
);

customersRouter.post(
  "/:customerId/restore",
  ...mutationGuards,
  validateParams(customerParamsSchema),
  customerController.restore
);
