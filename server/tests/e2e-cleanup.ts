/**
 * E2E cleanup — deletes ONLY records created by the Playwright suite.
 *
 * Identification: users whose email matches the dedicated e2e namespace
 * `e2e-*@resolvex.test`. Exact IDs are collected first; deletion uses
 * `id IN (...)` on those IDs only. No TRUNCATE, no unrestricted deleteMany,
 * no pattern-based deletion.
 *
 * Cascade rules remove dependent Membership/Session/PasswordResetToken rows.
 * Businesses are deleted by exact ID only after verifying every member of
 * each business is itself an e2e user (defense against touching shared rows).
 *
 * Run: npx tsx tests/e2e-cleanup.ts   (from server/, uses .env.test only)
 */
import { config as loadEnvFile } from "dotenv";
import { fileURLToPath } from "node:url";

const E2E_EMAIL_PREFIX = "e2e-";
const E2E_EMAIL_SUFFIX = "@resolvex.test";

async function main(): Promise<void> {
  const envTestPath = fileURLToPath(new URL("../.env.test", import.meta.url));
  const loaded = loadEnvFile({ path: envTestPath });
  if (loaded.error) {
    throw new Error(`[e2e-cleanup] Failed to load .env.test: ${loaded.error.message}`);
  }
  process.env.NODE_ENV = "test";

  const raw = process.env.DATABASE_URL;
  let dbName = "";
  try {
    dbName = new URL(raw ?? "").pathname;
  } catch {
    dbName = "";
  }
  if (dbName !== "/resolvex_test") {
    throw new Error("[e2e-cleanup] Refusing to run: DATABASE_URL does not target resolvex_test.");
  }

  const { prisma } = await import("../src/lib/prisma");

  // 1. Identify e2e users by dedicated namespace.
  const e2eUsers = await prisma.user.findMany({
    where: {
      email: { startsWith: E2E_EMAIL_PREFIX, endsWith: E2E_EMAIL_SUFFIX },
    },
    select: {
      id: true,
      email: true,
      memberships: { select: { businessId: true } },
    },
  });

  const userIds = e2eUsers.map((u) => u.id);
  const candidateBusinessIds = [
    ...new Set(e2eUsers.flatMap((u) => u.memberships.map((m) => m.businessId))),
  ];

  // 2. Safety check: only delete a business if ALL of its members are e2e users.
  const safeBusinessIds: string[] = [];
  const e2eIdSet = new Set(userIds);
  for (const businessId of candidateBusinessIds) {
    const members = await prisma.membership.findMany({
      where: { businessId },
      select: { userId: true },
    });
    if (members.length > 0 && members.every((m) => e2eIdSet.has(m.userId))) {
      safeBusinessIds.push(businessId);
    } else {
      console.warn(`[e2e-cleanup] Skipping business ${businessId}: has non-e2e members`);
    }
  }

  // 3. Delete Phase 6C+ rows that RESTRICT business/user deletion first:
  //    Message.customerId/userId are Restrict FKs and Message has no
  //    businessId, so resolve e2e ticket IDs and delete messages by ticket.
  //    PublicSubmissionIdempotency.businessId is also Restrict.
  if (safeBusinessIds.length > 0) {
    const e2eTickets = await prisma.ticket.findMany({
      where: { businessId: { in: safeBusinessIds } },
      select: { id: true },
    });
    const ticketIds = e2eTickets.map((t) => t.id);
    if (ticketIds.length > 0) {
      const res = await prisma.message.deleteMany({
        where: { ticketId: { in: ticketIds } },
      });
      console.log(`[e2e-cleanup] Deleted ${res.count} e2e message(s) by exact ticket IDs`);
    }
    const idem = await prisma.publicSubmissionIdempotency.deleteMany({
      where: { businessId: { in: safeBusinessIds } },
    });
    console.log(`[e2e-cleanup] Deleted ${idem.count} e2e idempotency record(s)`);
  }

  // 4. Delete by exact IDs only.
  if (safeBusinessIds.length > 0) {
    const res = await prisma.business.deleteMany({
      where: { id: { in: safeBusinessIds } },
    });
    console.log(`[e2e-cleanup] Deleted ${res.count} e2e business(es) by exact ID`);
  }
  if (userIds.length > 0) {
    const res = await prisma.user.deleteMany({
      where: { id: { in: userIds } },
    });
    console.log(`[e2e-cleanup] Deleted ${res.count} e2e user(s) by exact ID`);
  }

  // 5. Verify nothing remains.
  const remainingUsers = await prisma.user.count({ where: { id: { in: userIds } } });
  const remainingBusinesses = await prisma.business.count({
    where: { id: { in: safeBusinessIds } },
  });
  console.log(
    `[e2e-cleanup] Verification: ${remainingUsers} user(s), ${remainingBusinesses} business(es) remaining`
  );

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
