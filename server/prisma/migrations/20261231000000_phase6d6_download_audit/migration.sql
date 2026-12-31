-- Stage 6D.6 — additive AuditAction enum values for secure downloads (D1).
-- ALTER TYPE ... ADD VALUE is additive only; no table rewrite, no data change.
ALTER TYPE "AuditAction" ADD VALUE 'ATTACHMENT_DOWNLOAD_SUCCEEDED';
ALTER TYPE "AuditAction" ADD VALUE 'ATTACHMENT_DOWNLOAD_REJECTED';
