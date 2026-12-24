import { Request, Response, NextFunction } from "express";
import { env } from "../config/env";
import { prisma } from "../lib/prisma";
import { hashToken } from "../lib/tokens";
import { AppError } from "./error-handler";

/**
 * Requires a valid, unexpired, unrevoked session cookie.
 * Attaches req.user and the user's oldest ACTIVE membership (with business)
 * per approved Decision 17 (oldest membership, ID tie-breaker).
 */
export async function requireAuth(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const token = req.cookies?.[env.sessionCookieName];
    if (!token) {
      throw new AppError(401, "UNAUTHENTICATED", "Authentication required.");
    }

    const session = await prisma.session.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { user: true },
    });

    if (
      !session ||
      session.revokedAt !== null ||
      session.expiresAt <= new Date() ||
      session.user.status !== "ACTIVE"
    ) {
      throw new AppError(401, "SESSION_INVALID", "Session is invalid or expired.");
    }

    const membership = await prisma.membership.findFirst({
      where: { userId: session.userId, status: "ACTIVE" },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      include: { business: true },
    });

    req.user = session.user;
    req.membership = membership ?? undefined;
    next();
  } catch (err) {
    next(err);
  }
}
