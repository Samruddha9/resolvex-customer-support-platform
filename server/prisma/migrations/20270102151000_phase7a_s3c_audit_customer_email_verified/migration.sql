-- Phase 7A S3c — audit action for customer email verification.
-- Additive enum value only; no table rewrite, no data change.
ALTER TYPE "AuditAction"
ADD VALUE 'CUSTOMER_EMAIL_VERIFIED';
