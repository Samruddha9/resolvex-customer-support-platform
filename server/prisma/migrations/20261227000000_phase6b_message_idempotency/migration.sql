-- CreateEnum
CREATE TYPE "MessageSenderType" AS ENUM ('CUSTOMER', 'STAFF');

-- AlterTable
ALTER TABLE "Business" ADD COLUMN "isActive" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "Message" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "senderType" "MessageSenderType" NOT NULL,
    "customerId" TEXT,
    "userId" TEXT,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Message_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PublicSubmissionIdempotency" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PublicSubmissionIdempotency_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Message_ticketId_createdAt_id_idx" ON "Message"("ticketId", "createdAt", "id");

-- CreateIndex
CREATE INDEX "Message_customerId_idx" ON "Message"("customerId");

-- CreateIndex
CREATE INDEX "Message_userId_idx" ON "Message"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "PublicSubmissionIdempotency_businessId_keyHash_key" ON "PublicSubmissionIdempotency"("businessId", "keyHash");

-- CreateIndex
CREATE INDEX "PublicSubmissionIdempotency_expiresAt_idx" ON "PublicSubmissionIdempotency"("expiresAt");

-- CreateIndex
CREATE INDEX "PublicSubmissionIdempotency_ticketId_idx" ON "PublicSubmissionIdempotency"("ticketId");

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublicSubmissionIdempotency" ADD CONSTRAINT "PublicSubmissionIdempotency_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublicSubmissionIdempotency" ADD CONSTRAINT "PublicSubmissionIdempotency_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Sender identity is enforced at the database layer; Prisma schema cannot
-- express CHECK constraints, so this stays as raw SQL like the existing
-- deferrable-FK and partial-index precedents.
ALTER TABLE "Message" ADD CONSTRAINT "Message_sender_identity_check" CHECK (
  ("senderType" = 'CUSTOMER'::"MessageSenderType" AND "customerId" IS NOT NULL AND "userId" IS NULL)
  OR
  ("senderType" = 'STAFF'::"MessageSenderType" AND "userId" IS NOT NULL AND "customerId" IS NULL)
);
