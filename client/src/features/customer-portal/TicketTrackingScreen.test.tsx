import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NavigationProvider } from "../../app/navigation";
import { ApiError } from "../../services/api";
import { portalService } from "../../services/portal";
import { attachmentsService, uploadAttachment } from "../../services/attachments";
import type { PortalAttachment } from "../../types/attachment";
import type { ConversationMessage, PortalTicket } from "../../types/message";
import TicketTrackingScreen from "./TicketTrackingScreen";

vi.mock("../../services/portal", () => ({
  portalService: {
    getTicket: vi.fn(),
    listMessages: vi.fn(),
    createMessage: vi.fn(),
    logout: vi.fn(),
    exchangeSession: vi.fn(),
  },
}));
vi.mock("../../services/attachments", () => ({
  attachmentsService: {
    listStaff: vi.fn(),
    listPortal: vi.fn().mockResolvedValue({ attachments: [] }),
    deleteStaff: vi.fn(),
  },
  uploadAttachment: vi.fn(),
  downloadAttachment: vi.fn(),
  newIdempotencyKey: () => "test-idem-key-0000000001",
}));

const getTicket = vi.mocked(portalService.getTicket);
const listMessages = vi.mocked(portalService.listMessages);
const createMessage = vi.mocked(portalService.createMessage);
const logout = vi.mocked(portalService.logout);
const listPortalAttachments = vi.mocked(attachmentsService.listPortal);
const upload = vi.mocked(uploadAttachment);

const ticket: PortalTicket = {
  reference: "RX-00420",
  subject: "Where is my package?",
  category: "GENERAL",
  status: "OPEN",
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
};

const customerMsg: ConversationMessage = {
  id: "msg_c1",
  body: "My package never arrived",
  senderType: "CUSTOMER",
  createdAt: "2026-12-01T10:00:00.000Z",
};

const staffMsg: ConversationMessage = {
  id: "msg_s1",
  body: "We have opened a trace",
  senderType: "STAFF",
  createdAt: "2026-12-01T11:00:00.000Z",
};

function renderScreen(ticketId = "tick_1") {
  return render(
    <NavigationProvider>
      <TicketTrackingScreen params={{ ticketId }} />
    </NavigationProvider>
  );
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
  window.history.pushState({}, "", "/support/ticket/tick_1");
  getTicket.mockResolvedValue({ ticket });
  listMessages.mockResolvedValue({
    messages: [customerMsg, staffMsg],
    pagination: { nextCursor: null, hasMore: false },
  });
  createMessage.mockResolvedValue({
    message: {
      id: "msg_reply",
      body: "any update?",
      senderType: "CUSTOMER",
      createdAt: "2026-12-02T09:00:00.000Z",
    },
  });
  logout.mockResolvedValue(undefined);
});

describe("TicketTrackingScreen — loading and rendering", () => {
  it("loads the ticket and first message page for the route ticket", async () => {
    renderScreen("tick_1");
    expect(getTicket).toHaveBeenCalledWith("tick_1");
    expect(listMessages).toHaveBeenCalledWith("tick_1", { limit: 20 });

    expect(await screen.findByText("RX-00420")).toBeInTheDocument();
    expect(screen.getAllByText("Where is my package?").length).toBeGreaterThan(0);
    expect(screen.getByText("My package never arrived")).toBeInTheDocument();
    expect(screen.getByText("We have opened a trace")).toBeInTheDocument();
    expect(screen.getByText("You")).toBeInTheDocument();
    expect(screen.getByText("Support team")).toBeInTheDocument();
    expect(screen.getByText("Open")).toBeInTheDocument();
  });

  it("shows an empty conversation state", async () => {
    listMessages.mockResolvedValue({
      messages: [],
      pagination: { nextCursor: null, hasMore: false },
    });
    renderScreen();
    expect(await screen.findByText(/No messages yet/)).toBeInTheDocument();
  });

  it("shows the session-expired state on 401", async () => {
    getTicket.mockRejectedValue(
      new ApiError(401, "CUSTOMER_UNAUTHENTICATED", "Authentication required.")
    );
    renderScreen();
    expect(await screen.findByText("Session expired")).toBeInTheDocument();
    expect(
      screen.getByText(/secure session has expired or is no longer valid/)
    ).toBeInTheDocument();
  });

  it("shows a not-found error on 404 with retry", async () => {
    getTicket
      .mockRejectedValueOnce(new ApiError(404, "TICKET_NOT_FOUND", "Ticket not found."))
      .mockResolvedValue({ ticket });
    renderScreen();

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("RX-00420")).toBeInTheDocument();
  });
});

describe("TicketTrackingScreen — pagination", () => {
  it("loads the next page via cursor and appends without duplicates", async () => {
    const older: ConversationMessage = {
      id: "msg_c0",
      body: "first contact",
      senderType: "CUSTOMER",
      createdAt: "2026-11-30T10:00:00.000Z",
    };
    listMessages
      .mockResolvedValueOnce({
        messages: [staffMsg],
        pagination: { nextCursor: "cursor-2", hasMore: true },
      })
      .mockResolvedValueOnce({
        messages: [staffMsg, older],
        pagination: { nextCursor: null, hasMore: false },
      });

    renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: "Load more messages" }));

    await waitFor(() =>
      expect(listMessages).toHaveBeenLastCalledWith("tick_1", {
        limit: 20,
        cursor: "cursor-2",
      })
    );
    expect(await screen.findByText("first contact")).toBeInTheDocument();
    expect(screen.getAllByText("We have opened a trace")).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Load more messages" })
    ).not.toBeInTheDocument();
  });
});

describe("TicketTrackingScreen — reply composer", () => {
  it("rejects a whitespace-only reply without calling the API", async () => {
    renderScreen();
    await screen.findByText("My package never arrived");

    fireEvent.change(screen.getByLabelText("Reply message"), {
      target: { value: "   \n\t  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send reply" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Write a message before sending."
    );
    expect(createMessage).not.toHaveBeenCalled();
  });

  it("rejects an oversized reply", async () => {
    renderScreen();
    await screen.findByText("My package never arrived");

    fireEvent.change(screen.getByLabelText("Reply message"), {
      target: { value: "x".repeat(10001) },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send reply" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("10,000");
    expect(createMessage).not.toHaveBeenCalled();
  });

  it("sends a trimmed reply and appends the confirmed message", async () => {
    const user = userEvent.setup();
    renderScreen();
    await screen.findByText("My package never arrived");

    await user.type(screen.getByLabelText("Reply message"), "  any update?  ");
    await user.click(screen.getByRole("button", { name: "Send reply" }));

    await waitFor(() =>
      expect(createMessage).toHaveBeenCalledWith("tick_1", { body: "any update?" })
    );
    expect(screen.getAllByText("any update?").length).toBeGreaterThan(0);
    expect(screen.getByLabelText("Reply message")).toHaveValue("");
  });

  it("prevents duplicate submissions while pending", async () => {
    const pending = deferred<{ message: ConversationMessage }>();
    createMessage.mockReturnValue(pending.promise);
    renderScreen();
    await screen.findByText("My package never arrived");

    const textarea = screen.getByLabelText("Reply message");
    fireEvent.change(textarea, { target: { value: "double click test" } });
    const button = screen.getByRole("button", { name: "Send reply" });
    fireEvent.click(button);
    fireEvent.click(button);

    expect(createMessage).toHaveBeenCalledTimes(1);
    pending.resolve({
      message: {
        id: "msg_pending",
        body: "double click test",
        senderType: "CUSTOMER",
        createdAt: "2026-12-02T09:00:00.000Z",
      },
    });
    expect(await screen.findByText("double click test")).toBeInTheDocument();
  });

  it("shows the server error and preserves the draft on failure", async () => {
    createMessage.mockRejectedValue(
      new ApiError(429, "RATE_LIMITED", "Too many replies. Please wait.")
    );
    renderScreen();
    await screen.findByText("My package never arrived");

    const textarea = screen.getByLabelText("Reply message");
    fireEvent.change(textarea, { target: { value: "draft stays" } });
    fireEvent.click(screen.getByRole("button", { name: "Send reply" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Too many replies. Please wait."
    );
    expect(textarea).toHaveValue("draft stays");
  });
});

describe("TicketTrackingScreen — logout", () => {
  it("revokes the session and shows the signed-out state", async () => {
    const user = userEvent.setup();
    renderScreen();
    await screen.findByText("RX-00420");

    await user.click(screen.getByRole("button", { name: "Sign out" }));

    await waitFor(() => expect(logout).toHaveBeenCalledWith("tick_1"));
    expect(await screen.findByText("You've been signed out")).toBeInTheDocument();
    // Conversation and composer are no longer rendered.
    expect(screen.queryByLabelText("Reply message")).not.toBeInTheDocument();
  });
});

describe("TicketTrackingScreen — attachments (6D.7 portal)", () => {
  const portalAtt: PortalAttachment = {
    id: "att_p1",
    filename: "receipt.png",
    mimeType: "image/png",
    sizeBytes: 10,
    scanStatus: "CLEAN",
    storageStatus: "CLEAN",
    downloadAvailable: true,
    parentId: "msg_c1",
    uploadedByType: "CUSTOMER",
    createdAt: "2026-12-01T10:30:00.000Z",
  };

  it("groups portal attachments under their parent message via parentId", async () => {
    listPortalAttachments.mockResolvedValueOnce({ attachments: [portalAtt] });
    renderScreen();
    expect(
      await screen.findByRole("button", { name: /Download receipt\.png/ })
    ).toBeInTheDocument();
    // Customer audience: no delete affordance anywhere.
    expect(screen.queryByRole("button", { name: /Delete/ })).not.toBeInTheDocument();
  });

  it("attachments on unloaded parent messages render in the fallback section", async () => {
    listPortalAttachments.mockResolvedValueOnce({
      attachments: [{ ...portalAtt, id: "att_old", parentId: "msg_unloaded" }],
    });
    renderScreen();
    await screen.findByText("My package never arrived");
    const section = await screen.findByLabelText("Attachments");
    expect(section).toHaveTextContent("receipt.png");
  });

  it("reply → per-file upload against the created customer message (D-B)", async () => {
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
          createdAt: "2026-12-02T09:00:01.000Z",
        },
      ],
      parent: { type: "MESSAGE", id: "msg_reply", ticketId: "tick_1" },
      idempotency: { replayed: false },
    });
    renderScreen();
    await screen.findByText("My package never arrived");

    fireEvent.change(screen.getByLabelText("Reply message"), {
      target: { value: "photo attached" },
    });
    const user = userEvent.setup();
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, new File([new Uint8Array(10)], "a.png", { type: "image/png" }));
    await within(await screen.findByLabelText("Staged files")).findByText("a.png");
    fireEvent.click(screen.getByRole("button", { name: "Send reply" }));

    await waitFor(() => expect(createMessage).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    const [path, file, key] = upload.mock.calls[0];
    expect(path).toBe("/portal/tickets/tick_1/messages/msg_reply/attachments");
    expect((file as File).name).toBe("a.png");
    expect(key).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(createMessage).toHaveBeenCalledTimes(1);
  });
});

describe("TicketTrackingScreen — picker staging (B-1)", () => {
  it("stages multiple queued files and allows removing one before send", async () => {
    const user = userEvent.setup();
    renderScreen();
    await screen.findByText("My package never arrived");

    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, [
      new File([new Uint8Array(10)], "a.png", { type: "image/png" }),
      new File([new Uint8Array(10)], "b.png", { type: "image/png" }),
    ]);

    const stagedList = await screen.findByLabelText("Staged files");
    expect(within(stagedList).getByText("a.png")).toBeInTheDocument();
    expect(within(stagedList).getByText("b.png")).toBeInTheDocument();

    await user.click(within(stagedList).getByRole("button", { name: "Remove a.png" }));
    expect(within(stagedList).queryByText("a.png")).not.toBeInTheDocument();
    expect(within(stagedList).getByText("b.png")).toBeInTheDocument();

    // Nothing was sent — no message created, no upload attempted.
    expect(createMessage).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });
});
