-- Phase 7A S3c — replacement access-token provenance (D-C1 approved).
-- Adds EMAIL_VERIFICATION_REPLACEMENT to CustomerAccessSource;
-- no table rewrite, no data change.
ALTER TYPE "CustomerAccessSource"
ADD VALUE 'EMAIL_VERIFICATION_REPLACEMENT';
