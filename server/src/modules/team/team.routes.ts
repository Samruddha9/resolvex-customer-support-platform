import { Router, Request, Response, NextFunction } from "express";
import type { z } from "zod";
import { parseBody } from "../../lib/validate";
import { requireAuth } from "../../middleware/authentication";
import { requireMembership, requireRole } from "../../middleware/authorization";
import { invitationLimiter } from "../../middleware/rate-limit";
import {
  acceptInvitationSchema,
  createInvitationSchema,
  invitationParamsSchema,
  membershipParamsSchema,
} from "./team.schemas";
import * as teamController from "./team.controller";

export const teamRouter = Router();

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

const ownerGuard = [requireAuth, requireMembership, requireRole("OWNER")] as const;
const agentReadGuard = [
  requireAuth,
  requireMembership,
  requireRole("OWNER", "AGENT"),
] as const;

teamRouter.get("/", ...ownerGuard, teamController.getOverview);

teamRouter.get("/agents", ...agentReadGuard, teamController.listAgents);

teamRouter.post(
  "/invitations",
  invitationLimiter,
  ...ownerGuard,
  validate(createInvitationSchema),
  teamController.createInvitation
);

teamRouter.post(
  "/invitations/accept",
  invitationLimiter,
  validate(acceptInvitationSchema),
  teamController.acceptInvitation
);

teamRouter.post(
  "/invitations/:invitationId/resend",
  invitationLimiter,
  ...ownerGuard,
  validateParams(invitationParamsSchema),
  teamController.resendInvitation
);

teamRouter.post(
  "/invitations/:invitationId/revoke",
  invitationLimiter,
  ...ownerGuard,
  validateParams(invitationParamsSchema),
  teamController.revokeInvitation
);

teamRouter.post(
  "/members/:membershipId/activate",
  invitationLimiter,
  ...ownerGuard,
  validateParams(membershipParamsSchema),
  teamController.activateMember
);

teamRouter.post(
  "/members/:membershipId/deactivate",
  invitationLimiter,
  ...ownerGuard,
  validateParams(membershipParamsSchema),
  teamController.deactivateMember
);
