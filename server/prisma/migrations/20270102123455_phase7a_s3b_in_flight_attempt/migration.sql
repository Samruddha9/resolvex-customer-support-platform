-- Phase 7A S3b — durable pre-provider attempt intent (D-A1 approved).
-- Adds IN_FLIGHT to EmailAttemptOutcome; no table rewrite, no data change.
ALTER TYPE "EmailAttemptOutcome" ADD VALUE 'IN_FLIGHT';
