import { prisma } from "../../src/lib/prisma";

/**
 * Exact-ID cleanup for integration tests.
 * Only records explicitly registered via trackCreatedUser/trackCreatedBusiness
 * are deleted — never pattern-based or table-wide deletion.
 * Prisma cascade rules remove dependent Membership/Session/PasswordResetToken rows.
 */

const userIds = new Set<string>();
const businessIds = new Set<string>();

export function trackCreatedUser(id: string): void {
  userIds.add(id);
}

export function trackCreatedBusiness(id: string): void {
  businessIds.add(id);
}

export async function cleanupTrackedRecords(): Promise<void> {
  const businessIdList = [...businessIds];
  const userIdList = [...userIds];
  userIds.clear();
  businessIds.clear();

  // Businesses first: cascades their Membership rows.
  if (businessIdList.length > 0) {
    await prisma.business.deleteMany({ where: { id: { in: businessIdList } } });
  }
  // Users next: cascades Sessions, PasswordResetTokens and remaining Memberships.
  if (userIdList.length > 0) {
    await prisma.user.deleteMany({ where: { id: { in: userIdList } } });
  }
}

export async function disconnectPrisma(): Promise<void> {
  await prisma.$disconnect();
}
