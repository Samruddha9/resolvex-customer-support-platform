import type { Prisma, PrismaClient } from "@prisma/client";
import { sessionTtlMs } from "../config/env";
import { generateToken, hashToken } from "./tokens";

type SessionWriter = Prisma.TransactionClient | PrismaClient;

/** Creates a database-backed session and returns the raw cookie token once. */
export async function createSessionRecord(
  db: SessionWriter,
  userId: string
): Promise<{ token: string; sessionId: string }> {
  const token = generateToken();
  const session = await db.session.create({
    data: {
      userId,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + sessionTtlMs),
    },
    select: { id: true },
  });
  return { token, sessionId: session.id };
}
