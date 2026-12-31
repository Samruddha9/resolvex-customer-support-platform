-- CreateEnum
CREATE TYPE "CustomerAccessTokenStatus" AS ENUM ('ACTIVE', 'REVOKED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "CustomerAccessSource" AS ENUM ('PORTAL_SUBMISSION', 'STAFF_CREATE', 'STAFF_ISSUED', 'STAFF_REISSUED');

-- AlterEnum
ALTER TYPE "AuditAction" ADD VALUE 'CUSTOMER_ACCESS_ISSUED';
ALTER TYPE "AuditAction" ADD VALUE 'CUSTOMER_ACCESS_REISSUED';
ALTER TYPE "AuditAction" ADD VALUE 'CUSTOMER_ACCESS_REVOKED';
ALTER TYPE "AuditAction" ADD VALUE 'CUSTOMER_SESSION_CREATED';
ALTER TYPE "AuditAction" ADD VALUE 'CUSTOMER_SESSION_REVOKED';

-- CreateTable
CREATE TABLE "CustomerAccessToken" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "status" "CustomerAccessTokenStatus" NOT NULL DEFAULT 'ACTIVE',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "revokedByUserId" TEXT,
    "lastUsedAt" TIMESTAMP(3),
    "useCount" INTEGER NOT NULL DEFAULT 0,
    "source" "CustomerAccessSource" NOT NULL,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomerAccessToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerSession" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "accessTokenId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomerSession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CustomerAccessToken_tokenHash_key" ON "CustomerAccessToken"("tokenHash");

-- CreateIndex
CREATE INDEX "CustomerAccessToken_ticketId_status_expiresAt_idx" ON "CustomerAccessToken"("ticketId", "status", "expiresAt");

-- CreateIndex
CREATE INDEX "CustomerAccessToken_businessId_createdAt_idx" ON "CustomerAccessToken"("businessId", "createdAt");

-- CreateIndex
CREATE INDEX "CustomerAccessToken_customerId_idx" ON "CustomerAccessToken"("customerId");

-- CreateIndex
CREATE UNIQUE INDEX "CustomerSession_tokenHash_key" ON "CustomerSession"("tokenHash");

-- CreateIndex
CREATE INDEX "CustomerSession_ticketId_customerId_expiresAt_idx" ON "CustomerSession"("ticketId", "customerId", "expiresAt");

-- CreateIndex
CREATE INDEX "CustomerSession_businessId_createdAt_idx" ON "CustomerSession"("businessId", "createdAt");

-- CreateIndex
CREATE INDEX "CustomerSession_accessTokenId_idx" ON "CustomerSession"("accessTokenId");

-- AlterTable
ALTER TABLE "AuditLog" ADD COLUMN "actorCustomerId" TEXT;

-- CreateIndex
CREATE INDEX "AuditLog_actorCustomerId_idx" ON "AuditLog"("actorCustomerId");

-- AddForeignKey
ALTER TABLE "CustomerAccessToken" ADD CONSTRAINT "CustomerAccessToken_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerAccessToken" ADD CONSTRAINT "CustomerAccessToken_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerAccessToken" ADD CONSTRAINT "CustomerAccessToken_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerAccessToken" ADD CONSTRAINT "CustomerAccessToken_revokedByUserId_fkey" FOREIGN KEY ("revokedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerAccessToken" ADD CONSTRAINT "CustomerAccessToken_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSession" ADD CONSTRAINT "CustomerSession_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSession" ADD CONSTRAINT "CustomerSession_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSession" ADD CONSTRAINT "CustomerSession_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSession" ADD CONSTRAINT "CustomerSession_accessTokenId_fkey" FOREIGN KEY ("accessTokenId") REFERENCES "CustomerAccessToken"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_actorCustomerId_fkey" FOREIGN KEY ("actorCustomerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Partial unique index: at most one ACTIVE access link per ticket.
-- Prisma schema cannot express partial indexes; keep this raw SQL in the
-- migration only, consistent with the existing deferrable-FK precedent.
CREATE UNIQUE INDEX "CustomerAccessToken_one_active_per_ticket"
ON "CustomerAccessToken"("ticketId")
WHERE "status" = 'ACTIVE';
