-- Phase 7A S3d — staff reply outbox event type (contract Rev 2.7 §14.3).
-- Additive enum value only; no table rewrite, no data change.
ALTER TYPE "OutboxEventType"
ADD VALUE 'STAFF_MESSAGE_CREATED';
