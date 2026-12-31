import { describe, expect, it } from "vitest";
import { attachmentState, formatBytes } from "./attachmentState";
import type { PortalAttachment, StaffAttachment } from "../../types/attachment";

function att(overrides: Partial<StaffAttachment>): StaffAttachment {
  return {
    id: "att_1",
    filename: "photo.png",
    mimeType: "image/png",
    sizeBytes: 1024,
    scanStatus: "CLEAN",
    storageStatus: "CLEAN",
    downloadAvailable: true,
    parentType: "MESSAGE",
    parentId: "msg_1",
    uploadedByType: "CUSTOMER",
    createdAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

const portal = (overrides: Partial<PortalAttachment>): PortalAttachment => {
  const { parentType, ...rest } = att(overrides as Partial<StaffAttachment>);
  void parentType;
  return rest as PortalAttachment;
};

describe("attachmentState — §10 precedence matrix", () => {
  it("CLEAN+CLEAN+downloadAvailable → ready/downloadable, no badge", () => {
    const info = attachmentState(att({}));
    expect(info.state).toBe("ready");
    expect(info.downloadable).toBe(true);
    expect(info.badge).toBeNull();
    expect(info.customerCopy).toBeNull();
  });

  it("downloadAvailable=false with CLEAN+CLEAN is NOT downloadable (backend gate)", () => {
    const info = attachmentState(att({ downloadAvailable: false }));
    expect(info.downloadable).toBe(false);
    expect(info.state).toBe("processing");
  });

  it("PENDING/SCANNING → scanning state, not downloadable", () => {
    for (const scanStatus of ["PENDING", "SCANNING"] as const) {
      const info = attachmentState(att({ scanStatus, downloadAvailable: false }));
      expect(info.state).toBe("scanning");
      expect(info.downloadable).toBe(false);
      expect(info.badge).toBe("Scanning");
    }
  });

  it("INFECTED → terminal rejection copy (customer + staff)", () => {
    const info = attachmentState(
      att({ scanStatus: "INFECTED", storageStatus: "QUARANTINED", downloadAvailable: false })
    );
    expect(info.state).toBe("infected");
    expect(info.downloadable).toBe(false);
    expect(info.customerCopy).toBe("Rejected by security scan.");
  });

  it("ERROR → check-failed copy, explicitly NOT a rejection", () => {
    const info = attachmentState(
      att({ scanStatus: "ERROR", storageStatus: "QUARANTINED", downloadAvailable: false })
    );
    expect(info.state).toBe("error");
    expect(info.badge).toBe("Check failed");
    expect(info.customerCopy).toContain("retrying automatically");
    expect(info.customerCopy).not.toContain("Rejected");
  });

  it("PROMOTION_PENDING → finishing state (covers CLEAN+PROMOTION_PENDING SC7)", () => {
    const info = attachmentState(
      att({ scanStatus: "CLEAN", storageStatus: "PROMOTION_PENDING", downloadAvailable: false })
    );
    expect(info.state).toBe("finishing");
    expect(info.customerCopy).toBe("Finishing security processing…");
  });

  it("RECONCILIATION_REQUIRED → unavailable (highest precedence)", () => {
    const info = attachmentState(
      att({ storageStatus: "RECONCILIATION_REQUIRED", scanStatus: "INFECTED", downloadAvailable: false })
    );
    expect(info.state).toBe("unavailable");
    expect(info.downloadable).toBe(false);
  });

  it("fallback (CLEAN+QUARANTINED) → processing, never downloadable", () => {
    const info = attachmentState(
      att({ scanStatus: "CLEAN", storageStatus: "QUARANTINED", downloadAvailable: false })
    );
    expect(info.state).toBe("processing");
    expect(info.downloadable).toBe(false);
  });

  it("works on the portal DTO shape (no parentType)", () => {
    const info = attachmentState(portal({ scanStatus: "PENDING", downloadAvailable: false }));
    expect(info.state).toBe("scanning");
  });
});

describe("formatBytes", () => {
  it("formats B/KB/MB", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
  });
});
