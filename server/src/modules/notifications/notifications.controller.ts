import { Request, Response, NextFunction } from "express";
import type { MembershipRole } from "@prisma/client";
import { AppError } from "../../middleware/error-handler";
import * as notificationService from "./notifications.service";
import type { ListNotificationsQuery } from "./notifications.schemas";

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
    const { actorUserId, businessId } = workspaceContext(req);
    res
      .status(200)
      .json(
        await notificationService.listNotifications(
          businessId,
          actorUserId,
          req.query as unknown as ListNotificationsQuery
        )
      );
  } catch (err) {
    next(err);
  }
}

export async function unreadCount(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { actorUserId, businessId } = workspaceContext(req);
    res
      .status(200)
      .json(await notificationService.countUnreadNotifications(businessId, actorUserId));
  } catch (err) {
    next(err);
  }
}

export async function markRead(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { actorUserId, businessId } = workspaceContext(req);
    const notification = await notificationService.markNotificationRead(
      businessId,
      actorUserId,
      req.params.notificationId
    );
    res.status(200).json({ notification });
  } catch (err) {
    next(err);
  }
}

export async function markAllRead(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { actorUserId, businessId } = workspaceContext(req);
    res
      .status(200)
      .json(await notificationService.markAllNotificationsRead(businessId, actorUserId));
  } catch (err) {
    next(err);
  }
}
