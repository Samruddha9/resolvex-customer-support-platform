import { Request, Response, NextFunction } from "express";
import { AppError } from "../../middleware/error-handler";
import { setSessionCookie } from "../../lib/session-cookie";
import * as teamService from "./team.service";

function workspaceContext(req: Request): { actorUserId: string; businessId: string } {
  if (!req.user || !req.membership) {
    throw new AppError(403, "NO_MEMBERSHIP", "An active workspace membership is required.");
  }
  return { actorUserId: req.user.id, businessId: req.membership.businessId };
}

export async function getOverview(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { businessId } = workspaceContext(req);
    res.status(200).json(await teamService.getTeamOverview(businessId));
  } catch (err) {
    next(err);
  }
}

export async function listAgents(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { businessId } = workspaceContext(req);
    res.status(200).json({ agents: await teamService.listAgents(businessId) });
  } catch (err) {
    next(err);
  }
}

export async function createInvitation(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { actorUserId, businessId } = workspaceContext(req);
    const result = await teamService.createInvitation(actorUserId, businessId, req.body);
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
}

export async function resendInvitation(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { actorUserId, businessId } = workspaceContext(req);
    const result = await teamService.resendInvitation(
      actorUserId,
      businessId,
      req.params.invitationId
    );
    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
}

export async function revokeInvitation(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { actorUserId, businessId } = workspaceContext(req);
    const invitation = await teamService.revokeInvitation(
      actorUserId,
      businessId,
      req.params.invitationId
    );
    res.status(200).json({ invitation });
  } catch (err) {
    next(err);
  }
}

export async function activateMember(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { actorUserId, businessId } = workspaceContext(req);
    const member = await teamService.activateMember(
      actorUserId,
      businessId,
      req.params.membershipId
    );
    res.status(200).json({ member });
  } catch (err) {
    next(err);
  }
}

export async function deactivateMember(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { actorUserId, businessId } = workspaceContext(req);
    const member = await teamService.deactivateMember(
      actorUserId,
      businessId,
      req.params.membershipId
    );
    res.status(200).json({ member });
  } catch (err) {
    next(err);
  }
}

export async function acceptInvitation(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const result = await teamService.acceptInvitation(req.body);
    setSessionCookie(res, result.token);
    res.status(200).json({
      user: result.user,
      business: result.business,
      membership: result.membership,
    });
  } catch (err) {
    next(err);
  }
}
