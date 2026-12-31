import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ticketsService } from "../../services/tickets";
import { uploadAttachment } from "../../services/attachments";
import type { StaffAttachment } from "../../types/attachment";
import { TicketConversation } from "./TicketConversation";

vi.mock("../../services/tickets", () => ({
  ticketsService: {
    listTicketMessages: vi.fn(),
    createTicketMessage: vi.fn(),
  },
}));
vi.mock("../../services/attachments", () => ({
  attachmentsService: {
    listStaff: vi.fn(),
    listPortal: vi.fn(),
    deleteStaff: vi.fn(),
  },
  uploadAttachment: vi.fn(),
  downloadAttachment: vi.fn(),
  newIdempotencyKey: () => "test-idem-key-0000000001",
}));

const listTicketMessages = vi.mocked(ticketsService.listTicketMessages);
const createTicketMessage = vi.mocked(ticketsService.createTicketMessage);
const upload = vi.mocked(uploadAttachment);

const cleanAttachment: StaffAttachment = {
  id: "att_clean",
  filename: "photo.png",
  mimeType: "image/png",
  sizeBytes: 10,
  scanStatus: "CLEAN",
  storageStatus: "CLEAN",
  downloadAvailable: true,
  parentType: "MESSAGE",
  parentId: "msg_1",
  uploadedByType: "CUSTOMER",
  createdAt: "2026-12-01T10:00:00.000Z",
};

beforeEach(() => {
  vi.clearAllMocks();
  listTicketMessages.mockResolvedValue({
    messages: [
      {
        id: "msg_1",
        body: "Hello, my order is late",
        senderType: "CUSTOMER",
        createdAt: "2026-12-01T10:00:00.000Z",
      },
    ],
    pagination: { nextCursor: null, hasMore: false },
  });
  createTicketMessage.mockResolvedValue({
    message: {
      id: "msg_new",
      body: "Here is the update",
      senderType: "STAFF",
      createdAt: "2026-12-01T11:00:00.000Z",
    },
  });
  upload.mockResolvedValue({
    attachments: [
      {
        id: "att_up",
        filename: "a.png",
        mimeType: "image/png",
        sizeBytes: 10,
        scanStatus: "PENDING",
        storageStatus: "QUARANTINED",
        downloadAvailable: false,
        createdAt: "2026-12-01T11:00:01.000Z",
      },
    ],
    parent: { type: "MESSAGE", id: "msg_new", ticketId: "tick_1" },
    idempotency: { replayed: false },
  });
});

async function stageFile(name = "a.png") {
  const user = userEvent.setup();
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  await user.upload(input, new File([new Uint8Array(10)], name, { type: "image/png" }));
  // The name also appears in the upload-status list — scope to staged files.
  await within(await screen.findByLabelText("Staged files")).findByText(name);
}

describe("TicketConversation attachments (6D.7 staff)", () => {
  it("groups downloadable attachments under their parent message", async () => {
    render(
      <TicketConversation
        ticketId="tick_1"
        attachments={[cleanAttachment]}
        onDownloadAttachment={vi.fn()}
      />
    );
    expect(
      await screen.findByRole("button", { name: /Download photo\.png/ })
    ).toBeInTheDocument();
  });

  it("does not render attachments for a different parent message", async () => {
    render(
      <TicketConversation
        ticketId="tick_1"
        attachments={[{ ...cleanAttachment, parentId: "msg_other" }]}
      />
    );
    await screen.findByText("Hello, my order is late");
    expect(screen.queryByText(/photo\.png/)).not.toBeInTheDocument();
  });

  it("reply → per-file upload against the created message id (D-B)", async () => {
    const onRefresh = vi.fn();
    render(<TicketConversation ticketId="tick_1" onRefreshAttachments={onRefresh} />);

    await screen.findByText("Hello, my order is late");
    await userEvent.type(screen.getByLabelText("Staff reply message"), "Update attached");
    await stageFile("a.png");
    await userEvent.click(screen.getByRole("button", { name: "Send reply" }));

    await waitFor(() => expect(createTicketMessage).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));

    const [path, file, key] = upload.mock.calls[0];
    expect(path).toBe("/tickets/tick_1/messages/msg_new/attachments");
    expect((file as File).name).toBe("a.png");
    expect(key).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(onRefresh).toHaveBeenCalled();
    // Message created exactly once — uploads never resubmit it.
    expect(createTicketMessage).toHaveBeenCalledTimes(1);
  });

  it("B-1: stages multiple queued files, removes one, uploads only the rest with distinct keys", async () => {
    const user = userEvent.setup();
    render(<TicketConversation ticketId="tick_1" />);

    await screen.findByText("Hello, my order is late");
    await user.type(screen.getByLabelText("Staff reply message"), "Two files");

    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, [
      new File([new Uint8Array(10)], "a.png", { type: "image/png" }),
      new File([new Uint8Array(10)], "b.png", { type: "image/png" }),
    ]);

    // Both queued files are staged — the picker is NOT disabled by queued items.
    const stagedList = await screen.findByLabelText("Staged files");
    expect(within(stagedList).getByText("a.png")).toBeInTheDocument();
    expect(within(stagedList).getByText("b.png")).toBeInTheDocument();

    // Queued file removal works before upload begins.
    await user.click(within(stagedList).getByRole("button", { name: "Remove a.png" }));
    expect(within(stagedList).queryByText("a.png")).not.toBeInTheDocument();
    expect(within(stagedList).getByText("b.png")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Send reply" }));

    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    // Only the surviving file uploads — the removed file is never sent.
    const [path, file, key] = upload.mock.calls[0];
    expect(path).toBe("/tickets/tick_1/messages/msg_new/attachments");
    expect((file as File).name).toBe("b.png");
    expect(key).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(createTicketMessage).toHaveBeenCalledTimes(1);
  });

  it("a failed upload keeps its row with retry; message is not resent", async () => {
    upload.mockRejectedValueOnce(new Error("network down"));
    render(<TicketConversation ticketId="tick_1" />);

    await screen.findByText("Hello, my order is late");
    await userEvent.type(screen.getByLabelText("Staff reply message"), "With file");
    await stageFile();
    await userEvent.click(screen.getByRole("button", { name: "Send reply" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Upload failed");
    expect(createTicketMessage).toHaveBeenCalledTimes(1);

    upload.mockResolvedValueOnce({
      attachments: [],
      parent: { type: "MESSAGE", id: "msg_new", ticketId: "tick_1" },
      idempotency: { replayed: false },
    });
    await userEvent.click(screen.getByRole("button", { name: /Retry/ }));
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
    // Same idempotency key on retry (OI-3).
    expect(upload.mock.calls[1][2]).toBe(upload.mock.calls[0][2]);
    expect(createTicketMessage).toHaveBeenCalledTimes(1);
  });
});
