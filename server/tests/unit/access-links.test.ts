import { describe, it, expect } from "vitest";
import {
  buildAccessUrl,
  effectiveAccessLinkStatus,
  toAccessLinkMetadata,
  type AccessLinkRecord,
} from "../../src/modules/access-links/access-links.dto";

const baseLink: AccessLinkRecord = {
  id: "link_123",
  status: "ACTIVE",
  source: "STAFF_ISSUED",
  expiresAt: new Date("2030-01-01T00:00:00.000Z"),
  revokedAt: null,
  lastUsedAt: null,
  useCount: 0,
  createdAt: new Date("2029-12-01T00:00:00.000Z"),
};

describe("access-link DTO", () => {
  it("returns only safe metadata fields", () => {
    const dto = toAccessLinkMetadata(baseLink);
    expect(Object.keys(dto).sort()).toEqual(
      ["accessLinkId", "createdAt", "expiresAt", "lastUsedAt", "revokedAt", "source", "status", "useCount"].sort()
    );
    expect(dto.accessLinkId).toBe("link_123");
    expect(dto.status).toBe("ACTIVE");
  });

  it("computes effective EXPIRED for stale active links without mutating status", () => {
    const stale = { ...baseLink, expiresAt: new Date("2020-01-01T00:00:00.000Z") };
    expect(effectiveAccessLinkStatus(stale.status, stale.expiresAt, new Date("2021-01-01T00:00:00.000Z"))).toBe("EXPIRED");
    expect(toAccessLinkMetadata(stale).status).toBe("EXPIRED");
    expect(stale.status).toBe("ACTIVE");
  });

  it("builds the approved access URL with an encoded token", () => {
    const url = new URL(buildAccessUrl("abc/def+ghi"));
    expect(url.pathname).toBe("/support/access");
    expect(url.searchParams.get("token")).toBe("abc/def+ghi");
  });
});
