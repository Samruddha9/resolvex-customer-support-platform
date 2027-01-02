-- Phase 7A S3e — webhook→delivery resolution index (contract Rev 3.0 §15.9).
-- Additive non-unique index only; no table rewrite, no data change.
CREATE INDEX "EmailDelivery_providerMessageId_idx"
  ON "EmailDelivery"("providerMessageId");
