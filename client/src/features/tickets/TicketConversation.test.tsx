import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError } from "../../services/api";
import { ticketsService } from "../../services/tickets";
import type { ConversationMessage } from "../../types/message";
import { TicketConversation } from "./TicketConversation";

vi.mock("../../services/tickets", () => ({
  ticketsService: {
    listTicketMessages: vi.fn(),
    createTicketMessage: vi.fn(),
  },
}));

const listTicketMessages = vi.mocked(ticketsService.listTicketMessages);
const createTicketMessage = vi.mocked(ticketsService.createTicketMessage);

const customerMsg: ConversationMessage = {
  id: "msg_c1",
  body: "My order never arrived",
  senderType: "CUSTOMER",
  createdAt: "2026-12-01T10:00:00.000Z",
};

const staffMsg: ConversationMessage = {
  id: "msg_s1",
  body: "We are looking into it",
  senderType: "STAFF",
  createdAt: "2026-12-01T11:00:00.000Z",
};

function renderConversation(ticketId = "tick_1") {
  return render(<TicketConversation ticketId={ticketId} />);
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
  listTicketMessages.mockResolvedValue({
    messages: [customerMsg, staffMsg],
    pagination: { nextCursor: null, hasMore: false },
  });
  createTicketMessage.mockResolvedValue({
    message: {
      id: "msg_new",
      body: "staff follow-up",
      senderType: "STAFF",
      createdAt: "2026-12-02T09:00:00.000Z",
    },
  });
});

describe("TicketConversation — loading and rendering", () => {
  it("fetches messages for the ticket and renders them oldest-first", async () => {
    renderConversation("tick_1");
    expect(listTicketMessages).toHaveBeenCalledWith("tick_1", { limit: 20 });

    expect(await screen.findByText("My order never arrived")).toBeInTheDocument();
    expect(screen.getByText("We are looking into it")).toBeInTheDocument();
    expect(screen.getByText("Customer")).toBeInTheDocument();
    expect(screen.getByText("Support team")).toBeInTheDocument();

    const bodies = screen
      .getAllByText(/My order never arrived|We are looking into it/)
      .map((el) => el.textContent);
    expect(bodies).toEqual(["My order never arrived", "We are looking into it"]);
  });

  it("shows the empty state when the conversation has no messages", async () => {
    listTicketMessages.mockResolvedValue({
      messages: [],
      pagination: { nextCursor: null, hasMore: false },
    });
    renderConversation();
    expect(
      await screen.findByText(/No public messages yet/)
    ).toBeInTheDocument();
  });

  it("shows an error state with retry on fetch failure", async () => {
    listTicketMessages
      .mockRejectedValueOnce(new ApiError(500, "SERVER_ERROR", "Boom"))
      .mockResolvedValueOnce({
        messages: [customerMsg],
        pagination: { nextCursor: null, hasMore: false },
      });
    renderConversation();

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("My order never arrived")).toBeInTheDocument();
    expect(listTicketMessages).toHaveBeenCalledTimes(2);
  });
});

describe("TicketConversation — pagination", () => {
  it("loads the next cursor page and appends without duplicates", async () => {
    const older: ConversationMessage = {
      id: "msg_c0",
      body: "earlier message",
      senderType: "CUSTOMER",
      createdAt: "2026-11-30T10:00:00.000Z",
    };
    listTicketMessages
      .mockResolvedValueOnce({
        messages: [staffMsg],
        pagination: { nextCursor: "cursor-2", hasMore: true },
      })
      .mockResolvedValueOnce({
        // Server returns one overlapping id to prove client-side dedupe.
        messages: [staffMsg, older],
        pagination: { nextCursor: null, hasMore: false },
      });

    renderConversation();
    const loadMore = await screen.findByRole("button", { name: "Load more messages" });
    fireEvent.click(loadMore);

    await waitFor(() =>
      expect(listTicketMessages).toHaveBeenLastCalledWith("tick_1", {
        limit: 20,
        cursor: "cursor-2",
      })
    );
    expect(await screen.findByText("earlier message")).toBeInTheDocument();
    // staffMsg appears exactly once despite being returned twice.
    expect(screen.getAllByText("We are looking into it")).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Load more messages" })
    ).not.toBeInTheDocument();
  });
});

describe("TicketConversation — reply composer", () => {
  it("rejects a whitespace-only reply without calling the API", async () => {
    renderConversation();
    await screen.findByText("My order never arrived");

    fireEvent.change(screen.getByLabelText("Staff reply message"), {
      target: { value: "   \n\t  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send reply" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Write a message before sending."
    );
    expect(createTicketMessage).not.toHaveBeenCalled();
  });

  it("rejects a reply over 10,000 trimmed characters", async () => {
    renderConversation();
    await screen.findByText("My order never arrived");

    const textarea = screen.getByLabelText("Staff reply message");
    fireEvent.change(textarea, { target: { value: "x".repeat(10001) } });
    fireEvent.click(screen.getByRole("button", { name: "Send reply" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("10,000");
    expect(createTicketMessage).not.toHaveBeenCalled();
  });

  it("sends a trimmed reply and appends the confirmed message", async () => {
    const user = userEvent.setup();
    renderConversation();
    await screen.findByText("My order never arrived");

    await user.type(screen.getByLabelText("Staff reply message"), "  hello customer  ");
    await user.click(screen.getByRole("button", { name: "Send reply" }));

    await waitFor(() =>
      expect(createTicketMessage).toHaveBeenCalledWith("tick_1", {
        body: "hello customer",
      })
    );
    expect(await screen.findByText("staff follow-up")).toBeInTheDocument();
    expect(screen.getByLabelText("Staff reply message")).toHaveValue("");
  });

  it("prevents duplicate submissions while a reply is pending", async () => {
    const pending = deferred<{ message: ConversationMessage }>();
    createTicketMessage.mockReturnValue(pending.promise);
    renderConversation();
    await screen.findByText("My order never arrived");

    const textarea = screen.getByLabelText("Staff reply message");
    fireEvent.change(textarea, { target: { value: "first attempt" } });
    const button = screen.getByRole("button", { name: "Send reply" });
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.submit(textarea.closest("form") as HTMLFormElement);

    expect(createTicketMessage).toHaveBeenCalledTimes(1);

    pending.resolve({
      message: {
        id: "msg_pending",
        body: "first attempt",
        senderType: "STAFF",
        createdAt: "2026-12-02T09:00:00.000Z",
      },
    });
    expect(await screen.findByText("first attempt")).toBeInTheDocument();
  });

  it("shows the API error and preserves the draft on failure", async () => {
    createTicketMessage.mockRejectedValue(
      new ApiError(429, "RATE_LIMITED", "Too many replies. Slow down.")
    );
    renderConversation();
    await screen.findByText("My order never arrived");

    const textarea = screen.getByLabelText("Staff reply message");
    fireEvent.change(textarea, { target: { value: "keep me" } });
    fireEvent.click(screen.getByRole("button", { name: "Send reply" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Too many replies. Slow down."
    );
    expect(textarea).toHaveValue("keep me");
  });
});
