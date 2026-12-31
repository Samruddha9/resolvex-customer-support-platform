import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AttachmentChip } from "./AttachmentChip";
import { AttachmentList } from "./AttachmentList";
import { AttachmentPicker, MAX_FILE_BYTES, MAX_STAGED_FILES } from "./AttachmentPicker";
import { AttachmentUploadStatus } from "./AttachmentUploadStatus";
import { DeleteAttachmentDialog } from "./DeleteAttachmentDialog";
import type { StaffAttachment } from "../../types/attachment";
import type { UploadItem } from "../../hooks/useStagedUploads";

function staffAtt(overrides: Partial<StaffAttachment> = {}): StaffAttachment {
  return {
    id: "att_1",
    filename: "invoice.pdf",
    mimeType: "application/pdf",
    sizeBytes: 2048,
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

describe("AttachmentChip — §10/§11", () => {
  it("downloadable chip offers Download and uses DTO filename in label", async () => {
    const onDownload = vi.fn();
    render(
      <AttachmentChip attachment={staffAtt()} audience="staff" onDownload={onDownload} />
    );
    const btn = screen.getByRole("button", { name: /Download invoice\.pdf/ });
    await userEvent.click(btn);
    expect(onDownload).toHaveBeenCalledWith(expect.objectContaining({ id: "att_1" }));
    expect(screen.getByText(/invoice\.pdf \(2\.0 KB\)/)).toBeInTheDocument();
  });

  it("non-downloadable states render status copy, never a download button", () => {
    render(
      <AttachmentChip
        attachment={staffAtt({ scanStatus: "PENDING", storageStatus: "QUARANTINED", downloadAvailable: false })}
        audience="customer"
      />
    );
    expect(screen.queryByRole("button", { name: /Download/ })).not.toBeInTheDocument();
    expect(screen.getByText("Security check in progress…")).toBeInTheDocument();
  });

  it("INFECTED shows rejection copy to customers", () => {
    render(
      <AttachmentChip
        attachment={staffAtt({ scanStatus: "INFECTED", storageStatus: "QUARANTINED", downloadAvailable: false })}
        audience="customer"
      />
    );
    expect(screen.getByText("Rejected by security scan.")).toBeInTheDocument();
  });

  it("staff audience shows delete affordance; customer audience never does", () => {
    const { rerender } = render(
      <AttachmentChip attachment={staffAtt()} audience="staff" onDelete={vi.fn()} />
    );
    expect(screen.getByRole("button", { name: /Delete invoice\.pdf/ })).toBeInTheDocument();

    rerender(<AttachmentChip attachment={staffAtt()} audience="customer" onDelete={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /Delete/ })).not.toBeInTheDocument();
  });
});

describe("AttachmentList", () => {
  it("renders one chip per attachment and nothing for an empty list", () => {
    const { container, rerender } = render(
      <AttachmentList attachments={[]} audience="staff" />
    );
    expect(container).toBeEmptyDOMElement();

    rerender(
      <AttachmentList
        attachments={[staffAtt({ id: "a1" }), staffAtt({ id: "a2", filename: "b.txt" })]}
        audience="staff"
      />
    );
    expect(screen.getAllByText(/\(/)).toHaveLength(2);
  });
});

describe("AttachmentPicker — client-side display checks only", () => {
  it("stages picked files and reports removal", async () => {
    const onStage = vi.fn();
    const onRemove = vi.fn();
    render(
      <AttachmentPicker
        staged={[{ id: "s1", file: new File([new Uint8Array(10)], "a.png"), idempotencyKey: "k" }]}
        onStage={onStage}
        onRemove={onRemove}
      />
    );
    expect(screen.getByText("a.png")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Remove a.png" }));
    expect(onRemove).toHaveBeenCalledWith("s1");
  });

  it("rejects oversized files (>10 MB) without staging", () => {
    const onStage = vi.fn();
    const { container } = render(
      <AttachmentPicker staged={[]} onStage={onStage} onRemove={vi.fn()} />
    );
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const big = new File([new Uint8Array(MAX_FILE_BYTES + 1)], "big.bin");
    fireEvent.change(input, { target: { files: [big] } });
    expect(onStage).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("10 MB");
  });

  it("enforces the 5-file staged cap", () => {
    const onStage = vi.fn();
    const staged = Array.from({ length: MAX_STAGED_FILES }, (_, i) => ({
      id: `s${i}`,
      file: new File([new Uint8Array(1)], `f${i}.png`),
      idempotencyKey: `k${i}`,
    }));
    const { container } = render(
      <AttachmentPicker staged={staged} onStage={onStage} onRemove={vi.fn()} />
    );
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File([new Uint8Array(1)], "x.png")] } });
    expect(onStage).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("5 files");
  });
});

describe("AttachmentUploadStatus", () => {
  const item = (status: UploadItem["status"], error: string | null = null): UploadItem => ({
    id: `i_${status}`,
    file: new File([new Uint8Array(10)], `${status}.png`),
    idempotencyKey: "k",
    status,
    error,
    attachment: null,
  });

  it("shows per-file outcomes; retry only on failed rows", async () => {
    const onRetry = vi.fn();
    render(
      <AttachmentUploadStatus
        items={[item("done"), item("failed", "Upload failed") ]}
        onRetry={onRetry}
      />
    );
    expect(screen.getByText("Uploaded — security check pending")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Upload failed");
    const retryButtons = screen.getAllByRole("button", { name: /Retry/ });
    expect(retryButtons).toHaveLength(1);
    await userEvent.click(retryButtons[0]);
    expect(onRetry).toHaveBeenCalledWith("i_failed");
  });
});

describe("DeleteAttachmentDialog — §12", () => {
  it("confirms delete and closes on success", async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(
      <DeleteAttachmentDialog attachment={staffAtt()} onClose={onClose} onConfirm={onConfirm} />
    );
    await userEvent.click(screen.getByRole("button", { name: "Delete attachment" }));
    expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ id: "att_1" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("surfaces backend errors and stays open", async () => {
    const onConfirm = vi.fn().mockRejectedValue(new Error("Already deleted"));
    const onClose = vi.fn();
    render(
      <DeleteAttachmentDialog attachment={staffAtt()} onClose={onClose} onConfirm={onConfirm} />
    );
    await userEvent.click(screen.getByRole("button", { name: "Delete attachment" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Already deleted");
    expect(onClose).not.toHaveBeenCalled();
  });
});
