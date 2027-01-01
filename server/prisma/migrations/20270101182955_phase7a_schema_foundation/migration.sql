-- CreateEnum
CREATE TYPE "BusinessLifecycleState" AS ENUM ('ACTIVE', 'DELETING', 'DELETED');

-- CreateEnum
CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'PROCESSING', 'DONE', 'SUPPRESSED', 'FAILED');

-- CreateEnum
CREATE TYPE "NotificationType" AS ENUM ('TICKET_CREATED', 'CUSTOMER_REPLY', 'TICKET_ASSIGNED', 'TICKET_STATUS_CHANGED');

-- CreateEnum
CREATE TYPE "OutboxEventType" AS ENUM ('TICKET_CREATED', 'CUSTOMER_MESSAGE_CREATED', 'TICKET_ASSIGNMENT_CHANGED', 'TICKET_STATUS_CHANGED');

-- CreateEnum
CREATE TYPE "EmailKind" AS ENUM ('PASSWORD_RESET', 'TEAM_INVITATION', 'STAFF_EMAIL_VERIFICATION', 'CUSTOMER_EMAIL_VERIFICATION', 'CUSTOMER_ACCESS_LINK', 'CUSTOMER_TICKET_CONFIRMATION', 'CUSTOMER_STAFF_REPLY', 'CUSTOMER_TICKET_RESOLVED', 'CUSTOMER_TICKET_REOPENED', 'STAFF_TICKET_CREATED', 'STAFF_CUSTOMER_REPLY', 'STAFF_ASSIGNMENT', 'STAFF_STATUS_CHANGE');

-- CreateEnum
CREATE TYPE "EmailDeliveryStatus" AS ENUM ('QUEUED', 'SENDING', 'SENT', 'FAILED_PERMANENT', 'SUPPRESSED');

-- CreateEnum
CREATE TYPE "EmailAttemptOutcome" AS ENUM ('SENT', 'RETRYABLE', 'PERMANENT', 'THROTTLED');

-- CreateEnum
CREATE TYPE "SuppressionScope" AS ENUM ('NON_ESSENTIAL');

-- CreateEnum
CREATE TYPE "SuppressionReason" AS ENUM ('BOUNCE', 'COMPLAINT');

-- CreateEnum
CREATE TYPE "WebhookEventStatus" AS ENUM ('RECEIVED', 'PROCESSED', 'FAILED', 'IGNORED');

-- CreateEnum
CREATE TYPE "SocketTicketKind" AS ENUM ('STAFF', 'CUSTOMER');

-- CreateEnum
CREATE TYPE "DeletionRequestState" AS ENUM ('SCHEDULED', 'CANCELLED', 'EXECUTING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "DeletionJobState" AS ENUM ('AWAITING_TOMBSTONE', 'TOMBSTONE_WRITTEN', 'FINALIZING', 'PURGING', 'VERIFIED', 'FAILED');

-- CreateEnum
CREATE TYPE "PlatformAdminRole" AS ENUM ('OPERATOR', 'ADMIN');

-- AlterTable
ALTER TABLE "Business" ADD COLUMN     "deletedAt" TIMESTAMP(3),
ADD COLUMN     "deletedByOperatorId" TEXT,
ADD COLUMN     "deletionTombstoneId" TEXT,
ADD COLUMN     "lifecycleState" "BusinessLifecycleState" NOT NULL DEFAULT 'ACTIVE';

-- AlterTable
ALTER TABLE "Customer" ADD COLUMN     "emailVerifiedAt" TIMESTAMP(3),
ADD COLUMN     "emailVerifiedEmail" TEXT;

-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "reauthenticatedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "emailVerifiedAt" TIMESTAMP(3),
ADD COLUMN     "emailVerifiedEmail" TEXT;

-- CreateTable
CREATE TABLE "TicketOutboxSequence" (
    "ticketId" TEXT NOT NULL,
    "lastSeq" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "TicketOutboxSequence_pkey" PRIMARY KEY ("ticketId")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "type" "NotificationType" NOT NULL,
    "eventId" TEXT NOT NULL,
    "metadata" JSONB,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationOutboxEvent" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "type" "OutboxEventType" NOT NULL,
    "seq" INTEGER NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 10,
    "nextAttemptAt" TIMESTAMP(3),
    "claimedBy" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "fencingToken" BIGINT NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "NotificationOutboxEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailDelivery" (
    "id" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "kind" "EmailKind" NOT NULL,
    "status" "EmailDeliveryStatus" NOT NULL DEFAULT 'QUEUED',
    "provider" TEXT NOT NULL DEFAULT 'resend',
    "businessId" TEXT,
    "ticketId" TEXT,
    "recipientEmail" TEXT NOT NULL,
    "recipientUserId" TEXT,
    "recipientCustomerId" TEXT,
    "notificationId" TEXT,
    "templateId" TEXT NOT NULL,
    "templateVersion" TEXT NOT NULL,
    "templateData" JSONB,
    "orderingKey" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastAttemptAt" TIMESTAMP(3),
    "claimedBy" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "fencingToken" BIGINT NOT NULL DEFAULT 0,
    "providerMessageId" TEXT,
    "lastErrorClass" TEXT,
    "lastErrorSafe" TEXT,
    "legalHold" BOOLEAN NOT NULL DEFAULT false,
    "anonymizedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "terminalAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailDeliveryAttempt" (
    "id" TEXT NOT NULL,
    "deliveryId" TEXT NOT NULL,
    "attemptNo" INTEGER NOT NULL,
    "outcome" "EmailAttemptOutcome" NOT NULL,
    "providerStatusCode" INTEGER,
    "providerMessageId" TEXT,
    "errorClass" TEXT,
    "errorSafe" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailDeliveryAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailDeliverySecret" (
    "id" TEXT NOT NULL,
    "deliveryId" TEXT NOT NULL,
    "ciphertext" TEXT NOT NULL,
    "nonce" TEXT NOT NULL,
    "keyVersion" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailDeliverySecret_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailSuppression" (
    "id" TEXT NOT NULL,
    "emailHash" TEXT NOT NULL,
    "scope" "SuppressionScope" NOT NULL DEFAULT 'NON_ESSENTIAL',
    "reason" "SuppressionReason" NOT NULL,
    "sourceEventId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "liftedAt" TIMESTAMP(3),

    CONSTRAINT "EmailSuppression_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailWebhookEvent" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'resend',
    "providerEventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "deliveryId" TEXT,
    "businessId" TEXT,
    "emailHash" TEXT,
    "providerMessageId" TEXT,
    "status" "WebhookEventStatus" NOT NULL DEFAULT 'RECEIVED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 10,
    "nextAttemptAt" TIMESTAMP(3),
    "claimedBy" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "fencingToken" BIGINT NOT NULL DEFAULT 0,
    "lastErrorSafe" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailWebhookEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerEmailVerificationToken" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "targetEmail" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "invalidatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomerEmailVerificationToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StaffEmailVerificationToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "targetEmail" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "invalidatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StaffEmailVerificationToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SocketConnectionTicket" (
    "id" TEXT NOT NULL,
    "kind" "SocketTicketKind" NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "userId" TEXT,
    "businessId" TEXT,
    "sessionId" TEXT,
    "membershipId" TEXT,
    "customerSessionId" TEXT,
    "ticketId" TEXT,
    "customerBusinessId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "ipHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SocketConnectionTicket_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BusinessDeletionRequest" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "state" "DeletionRequestState" NOT NULL DEFAULT 'SCHEDULED',
    "effectiveAt" TIMESTAMP(3) NOT NULL,
    "confirmSlug" TEXT NOT NULL,
    "confirmName" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "requestedByOperatorId" TEXT NOT NULL,
    "cancelReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "cancelledAt" TIMESTAMP(3),
    "executedAt" TIMESTAMP(3),

    CONSTRAINT "BusinessDeletionRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BusinessDeletionJob" (
    "businessId" TEXT NOT NULL,
    "tombstoneId" TEXT,
    "state" "DeletionJobState" NOT NULL DEFAULT 'AWAITING_TOMBSTONE',
    "purgeCursor" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "claimedBy" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "fencingToken" BIGINT NOT NULL DEFAULT 0,
    "lastErrorSafe" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "verifiedAt" TIMESTAMP(3),

    CONSTRAINT "BusinessDeletionJob_pkey" PRIMARY KEY ("businessId")
);

-- CreateTable
CREATE TABLE "TombstoneSyncCursor" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "lastSeq" BIGINT NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TombstoneSyncCursor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlatformAdmin" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" "PlatformAdminRole" NOT NULL DEFAULT 'OPERATOR',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlatformAdmin_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Notification_businessId_userId_readAt_createdAt_id_idx" ON "Notification"("businessId", "userId", "readAt", "createdAt", "id");

-- CreateIndex
CREATE INDEX "Notification_businessId_createdAt_idx" ON "Notification"("businessId", "createdAt");

-- CreateIndex
CREATE INDEX "Notification_ticketId_idx" ON "Notification"("ticketId");

-- CreateIndex
CREATE INDEX "Notification_createdAt_idx" ON "Notification"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Notification_eventId_userId_key" ON "Notification"("eventId", "userId");

-- CreateIndex
CREATE INDEX "NotificationOutboxEvent_status_nextAttemptAt_createdAt_idx" ON "NotificationOutboxEvent"("status", "nextAttemptAt", "createdAt");

-- CreateIndex
CREATE INDEX "NotificationOutboxEvent_ticketId_status_seq_idx" ON "NotificationOutboxEvent"("ticketId", "status", "seq");

-- CreateIndex
CREATE INDEX "NotificationOutboxEvent_businessId_createdAt_idx" ON "NotificationOutboxEvent"("businessId", "createdAt");

-- CreateIndex
CREATE INDEX "NotificationOutboxEvent_createdAt_idx" ON "NotificationOutboxEvent"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "NotificationOutboxEvent_ticketId_seq_key" ON "NotificationOutboxEvent"("ticketId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "EmailDelivery_idempotencyKey_key" ON "EmailDelivery"("idempotencyKey");

-- CreateIndex
CREATE INDEX "EmailDelivery_status_nextAttemptAt_idx" ON "EmailDelivery"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "EmailDelivery_orderingKey_status_createdAt_idx" ON "EmailDelivery"("orderingKey", "status", "createdAt");

-- CreateIndex
CREATE INDEX "EmailDelivery_businessId_createdAt_idx" ON "EmailDelivery"("businessId", "createdAt");

-- CreateIndex
CREATE INDEX "EmailDelivery_createdAt_idx" ON "EmailDelivery"("createdAt");

-- CreateIndex
CREATE INDEX "EmailDeliveryAttempt_createdAt_idx" ON "EmailDeliveryAttempt"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "EmailDeliveryAttempt_deliveryId_attemptNo_key" ON "EmailDeliveryAttempt"("deliveryId", "attemptNo");

-- CreateIndex
CREATE UNIQUE INDEX "EmailDeliverySecret_deliveryId_key" ON "EmailDeliverySecret"("deliveryId");

-- CreateIndex
CREATE UNIQUE INDEX "EmailSuppression_emailHash_key" ON "EmailSuppression"("emailHash");

-- CreateIndex
CREATE INDEX "EmailSuppression_createdAt_idx" ON "EmailSuppression"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "EmailWebhookEvent_providerEventId_key" ON "EmailWebhookEvent"("providerEventId");

-- CreateIndex
CREATE INDEX "EmailWebhookEvent_status_nextAttemptAt_idx" ON "EmailWebhookEvent"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "EmailWebhookEvent_deliveryId_idx" ON "EmailWebhookEvent"("deliveryId");

-- CreateIndex
CREATE INDEX "EmailWebhookEvent_businessId_idx" ON "EmailWebhookEvent"("businessId");

-- CreateIndex
CREATE INDEX "EmailWebhookEvent_createdAt_idx" ON "EmailWebhookEvent"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CustomerEmailVerificationToken_tokenHash_key" ON "CustomerEmailVerificationToken"("tokenHash");

-- CreateIndex
CREATE INDEX "CustomerEmailVerificationToken_customerId_businessId_idx" ON "CustomerEmailVerificationToken"("customerId", "businessId");

-- CreateIndex
CREATE INDEX "CustomerEmailVerificationToken_targetEmail_idx" ON "CustomerEmailVerificationToken"("targetEmail");

-- CreateIndex
CREATE INDEX "CustomerEmailVerificationToken_expiresAt_idx" ON "CustomerEmailVerificationToken"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "StaffEmailVerificationToken_tokenHash_key" ON "StaffEmailVerificationToken"("tokenHash");

-- CreateIndex
CREATE INDEX "StaffEmailVerificationToken_userId_idx" ON "StaffEmailVerificationToken"("userId");

-- CreateIndex
CREATE INDEX "StaffEmailVerificationToken_targetEmail_idx" ON "StaffEmailVerificationToken"("targetEmail");

-- CreateIndex
CREATE INDEX "StaffEmailVerificationToken_expiresAt_idx" ON "StaffEmailVerificationToken"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "SocketConnectionTicket_tokenHash_key" ON "SocketConnectionTicket"("tokenHash");

-- CreateIndex
CREATE INDEX "SocketConnectionTicket_expiresAt_idx" ON "SocketConnectionTicket"("expiresAt");

-- CreateIndex
CREATE INDEX "SocketConnectionTicket_userId_idx" ON "SocketConnectionTicket"("userId");

-- CreateIndex
CREATE INDEX "SocketConnectionTicket_businessId_idx" ON "SocketConnectionTicket"("businessId");

-- CreateIndex
CREATE INDEX "SocketConnectionTicket_customerSessionId_idx" ON "SocketConnectionTicket"("customerSessionId");

-- CreateIndex
CREATE INDEX "SocketConnectionTicket_customerBusinessId_idx" ON "SocketConnectionTicket"("customerBusinessId");

-- CreateIndex
CREATE UNIQUE INDEX "BusinessDeletionRequest_idempotencyKey_key" ON "BusinessDeletionRequest"("idempotencyKey");

-- CreateIndex
CREATE INDEX "BusinessDeletionRequest_businessId_state_idx" ON "BusinessDeletionRequest"("businessId", "state");

-- CreateIndex
CREATE INDEX "BusinessDeletionRequest_state_effectiveAt_idx" ON "BusinessDeletionRequest"("state", "effectiveAt");

-- CreateIndex
CREATE INDEX "BusinessDeletionJob_state_updatedAt_idx" ON "BusinessDeletionJob"("state", "updatedAt");

-- CreateIndex
CREATE INDEX "BusinessDeletionJob_state_nextAttemptAt_idx" ON "BusinessDeletionJob"("state", "nextAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "PlatformAdmin_userId_key" ON "PlatformAdmin"("userId");

-- RenameForeignKey
ALTER TABLE "Attachment" RENAME CONSTRAINT "Attachment_uploadedByCustomerId_fkey" TO "Attachment_businessId_uploadedByCustomerId_fkey";

-- AddForeignKey
ALTER TABLE "TicketOutboxSequence" ADD CONSTRAINT "TicketOutboxSequence_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "NotificationOutboxEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationOutboxEvent" ADD CONSTRAINT "NotificationOutboxEvent_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationOutboxEvent" ADD CONSTRAINT "NotificationOutboxEvent_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailDelivery" ADD CONSTRAINT "EmailDelivery_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailDelivery" ADD CONSTRAINT "EmailDelivery_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailDeliveryAttempt" ADD CONSTRAINT "EmailDeliveryAttempt_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "EmailDelivery"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailDeliverySecret" ADD CONSTRAINT "EmailDeliverySecret_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "EmailDelivery"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailSuppression" ADD CONSTRAINT "EmailSuppression_sourceEventId_fkey" FOREIGN KEY ("sourceEventId") REFERENCES "EmailWebhookEvent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailWebhookEvent" ADD CONSTRAINT "EmailWebhookEvent_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "EmailDelivery"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailWebhookEvent" ADD CONSTRAINT "EmailWebhookEvent_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerEmailVerificationToken" ADD CONSTRAINT "CustomerEmailVerificationToken_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerEmailVerificationToken" ADD CONSTRAINT "CustomerEmailVerificationToken_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StaffEmailVerificationToken" ADD CONSTRAINT "StaffEmailVerificationToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BusinessDeletionRequest" ADD CONSTRAINT "BusinessDeletionRequest_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BusinessDeletionJob" ADD CONSTRAINT "BusinessDeletionJob_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlatformAdmin" ADD CONSTRAINT "PlatformAdmin_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RenameIndex
ALTER INDEX "AttachmentUploadIdempotency_businessId_actorKey_parentType_pare" RENAME TO "AttachmentUploadIdempotency_businessId_actorKey_parentType__key";
