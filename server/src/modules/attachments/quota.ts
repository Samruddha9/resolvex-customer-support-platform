/**
 * Stage 6D.4 — OI-1 effective quota resolution (owner decision 2026-12-30).
 *
 *   effectiveQuota(businessId):
 *     override = Business.attachmentQuotaBytes   (NULL ⇒ inherit global)
 *     valid override ⇒ 1–100 GiB, else fail closed 503
 *     NULL ⇒ ATTACHMENT_QUOTA_DEFAULT_BYTES env (approved default 5 GiB)
 *     missing/malformed/invalid ⇒ fail closed 503 — never a hardcoded
 *     silent fallback, never unlimited.
 *
 * Resolution happens BEFORE S1; the resulting bigint is passed as
 * $quotaLimit into the accepted §14.2/§14.3 check-and-increment.
 */

import { prisma } from "../../lib/prisma";
import { env } from "../../config/env";
import { AppError } from "../../middleware/error-handler";

const GIB = 1024n * 1024n * 1024n;
export const OVERRIDE_MIN_BYTES = 1n * GIB; // 1 GiB
export const OVERRIDE_MAX_BYTES = 100n * GIB; // 100 GiB

function quotaUnavailable(reason: string): AppError {
  return new AppError(
    503,
    "ATTACHMENT_SUBSYSTEM_UNAVAILABLE",
    `Attachment quota configuration unavailable: ${reason}`
  );
}

function parsePositiveBigInt(raw: string, what: string): bigint {
  if (!/^[0-9]+$/.test(raw.trim())) {
    throw quotaUnavailable(`${what} is not a non-negative integer`);
  }
  const v = BigInt(raw.trim());
  if (v <= 0n) throw quotaUnavailable(`${what} must be positive`);
  return v;
}

/**
 * Resolve the effective quota limit for a business.
 * Throws AppError(503) on any missing/invalid configuration — fail closed.
 */
export async function resolveEffectiveQuotaBytes(businessId: string): Promise<bigint> {
  const business = await prisma.business.findUnique({
    where: { id: businessId },
    select: { attachmentQuotaBytes: true },
  });
  if (!business) {
    throw quotaUnavailable("business not found");
  }
  const override = business.attachmentQuotaBytes;
  if (override !== null) {
    if (override < OVERRIDE_MIN_BYTES || override > OVERRIDE_MAX_BYTES) {
      throw quotaUnavailable(
        `business override ${override} outside approved 1–100 GiB range`
      );
    }
    return override;
  }
  const raw = env.attachmentQuotaDefaultBytes;
  if (raw === undefined || raw.trim() === "") {
    throw quotaUnavailable("ATTACHMENT_QUOTA_DEFAULT_BYTES is not configured");
  }
  return parsePositiveBigInt(raw, "ATTACHMENT_QUOTA_DEFAULT_BYTES");
}
