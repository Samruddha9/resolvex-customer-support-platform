-- Stage 6D.4 — approved OI-1 schema exception (owner authorization 2026-12-30).
-- Additive only: nullable per-business attachment quota override.
-- NULL = inherit the global ATTACHMENT_QUOTA_DEFAULT_BYTES configuration.
-- Effective override range is enforced at resolution time (1–100 GiB);
-- no CHECK constraint is added because the accepted bounds are an
-- application-level owner decision, not a storage invariant.
ALTER TABLE "Business" ADD COLUMN "attachmentQuotaBytes" BIGINT;
