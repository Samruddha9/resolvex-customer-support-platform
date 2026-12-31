import type {
  CustomerAccessSource,
  CustomerAccessTokenStatus,
} from "@prisma/client";
import { env } from "../../config/env";

export interface AccessLinkRecord {
  id: string;
  status: CustomerAccessTokenStatus;
  source: CustomerAccessSource;
  expiresAt: Date;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  useCount: number;
  createdAt: Date;
}

export interface AccessLinkMetadataDto {
  accessLinkId: string;
  status: CustomerAccessTokenStatus;
  source: CustomerAccessSource;
  expiresAt: Date;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  useCount: number;
  createdAt: Date;
}

export interface IssuedAccessLinkResult {
  accessLink: AccessLinkMetadataDto;
  accessUrl: string;
}

export function effectiveAccessLinkStatus(
  status: CustomerAccessTokenStatus,
  expiresAt: Date,
  now: Date = new Date()
): CustomerAccessTokenStatus {
  return status === "ACTIVE" && expiresAt <= now ? "EXPIRED" : status;
}

export function toAccessLinkMetadata(link: AccessLinkRecord): AccessLinkMetadataDto {
  return {
    accessLinkId: link.id,
    status: effectiveAccessLinkStatus(link.status, link.expiresAt),
    source: link.source,
    expiresAt: link.expiresAt,
    revokedAt: link.revokedAt,
    lastUsedAt: link.lastUsedAt,
    useCount: link.useCount,
    createdAt: link.createdAt,
  };
}

export function buildAccessUrl(rawToken: string): string {
  const base = env.clientUrl.replace(/\/+$/, "");
  return `${base}/support/access?token=${encodeURIComponent(rawToken)}`;
}
