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

  // Phase 6B dependents first: Message.customerId/userId and
  // PublicSubmissionIdempotency.businessId are RESTRICT, so remove them
  // explicitly instead of relying on cascade ordering.
  if (businessIdList.length > 0) {
    await prisma.publicSubmissionIdempotency.deleteMany({
      where: { businessId: { in: businessIdList } },
    });
    // Phase 6D.2: delete Attachments explicitly before Business deletion.
    // Attachment→Customer(uploadedByCustomerId) is RESTRICT and Attachment→User
    // (uploadedByUserId) is RESTRICT; removing attachment rows first avoids
    // RESTRICT ordering hazards during the Business cascade. The AFTER DELETE
    // trigger enqueues durable AttachmentCleanupRecord rows (permanent by
    // design — no Business FK); registry/attempt/idempotency/reservation/usage
    // rows likewise have no Business FK and intentionally survive.
    await prisma.attachment.deleteMany({
      where: { businessId: { in: businessIdList } },
    });
    await prisma.message.deleteMany({
      where: { ticket: { businessId: { in: businessIdList } } },
    });
  }
  if (userIdList.length > 0) {
    await prisma.message.deleteMany({ where: { userId: { in: userIdList } } });
  }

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
