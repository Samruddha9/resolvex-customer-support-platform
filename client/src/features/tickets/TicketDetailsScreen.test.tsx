import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NavigationProvider } from "../../app/navigation";
import { ApiError } from "../../services/api";
import { teamService } from "../../services/team";
import { ticketsService } from "../../services/tickets";
import type { TicketDetail } from "../../types/ticket";
import type { TeamAgent } from "../../types/team";
import TicketDetailsScreen from "./TicketDetailsScreen";

vi.mock("../../services/tickets", () => ({
  ticketsService: {
    getTicket: vi.fn(),
    updateTicket: vi.fn(),
    updateTicketStatus: vi.fn(),
    updateTicketPriority: vi.fn(),
    assignTicket: vi.fn(),
    addTicketNote: vi.fn(),
    listTicketMessages: vi.fn(),
    createTicketMessage: vi.fn(),
    listTickets: vi.fn(),
    createTicket: vi.fn(),
    listCustomerTickets: vi.fn(),
  },
}));
vi.mock("../../services/team", () => ({
  teamService: { listAgents: vi.fn() },
}));
vi.mock("../../services/attachments", () => ({
  attachmentsService: {
    listStaff: vi.fn().mockResolvedValue({ attachments: [] }),
    listPortal: vi.fn(),
    deleteStaff: vi.fn(),
  },
  uploadAttachment: vi.fn(),
  downloadAttachment: vi.fn(),
  newIdempotencyKey: () => "test-idem-key-0000000001",
}));
vi.mock("../../app/providers/AuthProvider", () => ({
  useAuth: () => ({
    status: "authed",
    user: { id: "u_self", email: "agent@example.com", name: "Test Agent" },
    business: { id: "b1", name: "Test Biz", slug: "test-biz" },
    membership: { id: "mem_self", role: "OWNER" },
    login: vi.fn(),
    register: vi.fn(),
    acceptInvitation: vi.fn(),
    logout: vi.fn(),
    retry: vi.fn(),
  }),
}));

const getTicket = vi.mocked(ticketsService.getTicket);
const updateTicket = vi.mocked(ticketsService.updateTicket);
const updateTicketStatus = vi.mocked(ticketsService.updateTicketStatus);
const updateTicketPriority = vi.mocked(ticketsService.updateTicketPriority);
const assignTicket = vi.mocked(ticketsService.assignTicket);
const addTicketNote = vi.mocked(ticketsService.addTicketNote);
const listTicketMessages = vi.mocked(ticketsService.listTicketMessages);
const createTicketMessage = vi.mocked(ticketsService.createTicketMessage);
const listAgents = vi.mocked(teamService.listAgents);

const detail: TicketDetail = {
  ticketId: "tick_1",
  reference: "RX-00001",
  subject: "Cannot log in",
  description: "Password reset loop.",
  category: "TECHNICAL",
  status: "OPEN",
  priority: "MEDIUM",
  customer: { customerId: "cust_1", name: "Ada Lovelace", email: "ada@example.com" },
  assignee: null,
  creator: { userId: "u_owner", name: "Olivia Owner" },
  notes: [
    {
      noteId: "n1",
      body: "First internal note",
      author: { userId: "u_agent", name: "Priya Sharma" },
      createdAt: "2026-12-01T10:05:00.000Z",
    },
    {
      noteId: "n2",
      body: "Second internal note",
      author: null,
      createdAt: "2026-12-01T11:00:00.000Z",
    },
  ],
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-20T09:30:00.000Z",
};

const agent: TeamAgent = {
  membershipId: "mem_agent_1",
  userId: "u_agent_1",
  name: "Priya Sharma",
  email: "priya@example.com",
};

function renderScreen(ticketId = "tick_1") {
  return render(
    <NavigationProvider>
      <TicketDetailsScreen params={{ ticketId }} />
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
  window.history.pushState({}, "", "/tickets/tick_1");
  getTicket.mockResolvedValue({ ticket: detail });
  listAgents.mockResolvedValue({ agents: [agent] });
  listTicketMessages.mockResolvedValue({
    messages: [],
    pagination: { nextCursor: null, hasMore: false },
  });
  createTicketMessage.mockResolvedValue({
    message: {
      id: "msg_new",
      body: "staff reply",
      senderType: "STAFF",
      createdAt: "2026-12-02T10:00:00.000Z",
    },
  });
});

describe("TicketDetailsScreen — loading and data", () => {
  it("fetches the ticket by route param and renders the DTO", async () => {
    renderScreen();
    expect(getTicket).toHaveBeenCalledWith("tick_1");

    expect((await screen.findAllByText("RX-00001")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Cannot log in").length).toBeGreaterThan(0);
    expect(screen.getByText("Password reset loop.")).toBeInTheDocument();
    expect(screen.getAllByText("Ada Lovelace").length).toBeGreaterThan(0);
    expect(screen.getAllByText("ada@example.com").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Technical").length).toBeGreaterThan(0);
    expect(screen.getByText("Olivia Owner")).toBeInTheDocument();
    expect(screen.getAllByText("Unassigned").length).toBeGreaterThan(0);
  });

  it("renders internal notes oldest-first with author and timestamp", async () => {
    renderScreen();
    await screen.findAllByText("RX-00001");

    const first = await screen.findByText("First internal note");
    const second = screen.getByText("Second internal note");
    expect(
      first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(screen.getAllByText("Priya Sharma").length).toBeGreaterThan(0);
    expect(screen.getByText("Unknown author")).toBeInTheDocument();
    expect(screen.getAllByText(/Internal note · Private to team/).length).toBeGreaterThan(0);
  });

  it("shows a not-found state for a missing ticket ID without fetching", async () => {
    render(
      <NavigationProvider>
        <TicketDetailsScreen params={{}} />
      </NavigationProvider>
    );
    expect(await screen.findByText("Ticket not found")).toBeInTheDocument();
    expect(getTicket).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: /Back to inbox/ })).toHaveAttribute("href", "/tickets");
  });

  it("shows a not-found state on TICKET_NOT_FOUND", async () => {
    getTicket.mockRejectedValue(new ApiError(404, "TICKET_NOT_FOUND", "Ticket not found"));
    renderScreen();
    expect(await screen.findByText("Ticket not found")).toBeInTheDocument();
  });

  it("shows ErrorState with working retry on generic failure", async () => {
    getTicket.mockRejectedValueOnce(new Error("network down"));
    renderScreen();
    expect(await screen.findByText("network down")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect((await screen.findAllByText("RX-00001")).length).toBeGreaterThan(0);
    expect(getTicket).toHaveBeenCalledTimes(2);
  });

  it("removes unsupported sample features", async () => {
    renderScreen();
    await screen.findAllByText("RX-00001");
    expect(screen.queryByText("Public reply")).not.toBeInTheDocument();
    expect(screen.queryByText("SLA status")).not.toBeInTheDocument();
    expect(screen.queryByText("Activity history")).not.toBeInTheDocument();
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    expect(screen.queryByText("Insert canned response")).not.toBeInTheDocument();
  });
});

describe("TicketDetailsScreen — status and priority", () => {
  it("applies a status change optimistically and reconciles the response", async () => {
    const updated = { ...detail, status: "IN_PROGRESS" as const };
    updateTicketStatus.mockResolvedValue({ ticket: updated });
    renderScreen();
    await screen.findAllByText("RX-00001");

    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "IN_PROGRESS" } });
    expect(updateTicketStatus).toHaveBeenCalledWith("tick_1", { status: "IN_PROGRESS" });
    await waitFor(() => expect(screen.getByLabelText("Status")).toHaveValue("IN_PROGRESS"));
  });

  it("does not call the API when selecting the current status", async () => {
    renderScreen();
    await screen.findAllByText("RX-00001");
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "OPEN" } });
    expect(updateTicketStatus).not.toHaveBeenCalled();
  });

  it("rolls back and shows an error when the status update fails", async () => {
    updateTicketStatus.mockRejectedValue(new ApiError(500, "X", "Status failed"));
    renderScreen();
    await screen.findAllByText("RX-00001");

    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "WAITING" } });
    expect(await screen.findByRole("alert")).toHaveTextContent("Status failed");
    await waitFor(() => expect(screen.getByLabelText("Status")).toHaveValue("OPEN"));
  });

  it("disables the status control while pending", async () => {
    const d = deferred<{ ticket: TicketDetail }>();
    updateTicketStatus.mockReturnValue(d.promise);
    renderScreen();
    await screen.findAllByText("RX-00001");

    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "RESOLVED" } });
    await waitFor(() => expect(screen.getByLabelText("Status")).toBeDisabled());
    d.resolve({ ticket: { ...detail, status: "RESOLVED" } });
    await waitFor(() => expect(screen.getByLabelText("Status")).not.toBeDisabled());
  });

  it("Mark resolved uses the status API and hides once resolved", async () => {
    updateTicketStatus.mockResolvedValue({ ticket: { ...detail, status: "RESOLVED" } });
    renderScreen();
    await screen.findAllByText("RX-00001");

    fireEvent.click(screen.getByRole("button", { name: "Mark resolved" }));
    expect(updateTicketStatus).toHaveBeenCalledWith("tick_1", { status: "RESOLVED" });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Mark resolved" })).not.toBeInTheDocument()
    );
  });

  it("applies a priority change via the priority endpoint", async () => {
    updateTicketPriority.mockResolvedValue({ ticket: { ...detail, priority: "URGENT" } });
    renderScreen();
    await screen.findAllByText("RX-00001");

    fireEvent.change(screen.getByLabelText("Priority"), { target: { value: "URGENT" } });
    expect(updateTicketPriority).toHaveBeenCalledWith("tick_1", { priority: "URGENT" });
    await waitFor(() => expect(screen.getByLabelText("Priority")).toHaveValue("URGENT"));
  });

  it("refetches and notifies on TICKET_STATE_CONFLICT", async () => {
    updateTicketStatus.mockRejectedValue(new ApiError(409, "TICKET_STATE_CONFLICT", "changed"));
    renderScreen();
    await screen.findAllByText("RX-00001");
    expect(getTicket).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "RESOLVED" } });
    expect(await screen.findByText(/updated elsewhere/)).toBeInTheDocument();
    await waitFor(() => expect(getTicket).toHaveBeenCalledTimes(2));
  });
});

describe("TicketDetailsScreen — assignment", () => {
  it("assigns an agent by membershipId", async () => {
    assignTicket.mockResolvedValue({
      ticket: { ...detail, assignee: { membershipId: "mem_agent_1", userId: "u_agent_1", name: "Priya Sharma" } },
    });
    renderScreen();
    await screen.findAllByText("RX-00001");
    await waitFor(() =>
      expect(within(screen.getByLabelText("Assignee")).getByText("Priya Sharma")).toBeInTheDocument()
    );

    fireEvent.change(screen.getByLabelText("Assignee"), { target: { value: "mem_agent_1" } });
    expect(assignTicket).toHaveBeenCalledWith("tick_1", { assigneeId: "mem_agent_1" });
    await waitFor(() => expect(screen.getByLabelText("Assignee")).toHaveValue("mem_agent_1"));
  });

  it("unassigns with explicit null", async () => {
    const assigned = { ...detail, assignee: { membershipId: "mem_agent_1", userId: "u_agent_1", name: "Priya Sharma" } };
    getTicket.mockResolvedValue({ ticket: assigned });
    assignTicket.mockResolvedValue({ ticket: detail });
    renderScreen();
    await screen.findAllByText("RX-00001");

    fireEvent.change(screen.getByLabelText("Assignee"), { target: { value: "" } });
    expect(assignTicket).toHaveBeenCalledWith("tick_1", { assigneeId: null });
    await waitFor(() => expect(screen.getByLabelText("Assignee")).toHaveValue(""));
  });

  it("rolls back on assignment failure", async () => {
    assignTicket.mockRejectedValue(new ApiError(500, "X", "Assign failed"));
    renderScreen();
    await screen.findAllByText("RX-00001");
    await waitFor(() =>
      expect(within(screen.getByLabelText("Assignee")).getByText("Priya Sharma")).toBeInTheDocument()
    );

    fireEvent.change(screen.getByLabelText("Assignee"), { target: { value: "mem_agent_1" } });
    expect(await screen.findByRole("alert")).toHaveTextContent("Assign failed");
    await waitFor(() => expect(screen.getByLabelText("Assignee")).toHaveValue(""));
  });

  it("refreshes agents and explains on ASSIGNEE_NOT_FOUND", async () => {
    assignTicket.mockRejectedValue(new ApiError(404, "ASSIGNEE_NOT_FOUND", "Agent unavailable"));
    renderScreen();
    await screen.findAllByText("RX-00001");
    const agentCallsBefore = listAgents.mock.calls.length;

    fireEvent.change(screen.getByLabelText("Assignee"), { target: { value: "mem_agent_1" } });
    expect(await screen.findByText(/no longer available/)).toBeInTheDocument();
    await waitFor(() => expect(listAgents.mock.calls.length).toBeGreaterThan(agentCallsBefore));
  });

  it("keeps the ticket usable when agents fail to load", async () => {
    listAgents.mockRejectedValue(new Error("agents down"));
    const assigned = { ...detail, assignee: { membershipId: "mem_agent_1", userId: "u_agent_1", name: "Priya Sharma" } };
    getTicket.mockResolvedValue({ ticket: assigned });
    renderScreen();
    await screen.findAllByText("RX-00001");

    expect(await screen.findByText(/Couldn't load the agent list/)).toBeInTheDocument();
    const select = screen.getByLabelText("Assignee");
    expect(select).toHaveValue("mem_agent_1");
    expect(within(select).getByText("Priya Sharma")).toBeInTheDocument();
  });
});

describe("TicketDetailsScreen — editing", () => {
  it("opens a prefilled edit form and disables Save until dirty", async () => {
    renderScreen();
    await screen.findAllByText("RX-00001");

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByLabelText("Subject")).toHaveValue("Cannot log in");
    expect(screen.getByLabelText("Description")).toHaveValue("Password reset loop.");
    expect(screen.getByLabelText("Category")).toHaveValue("TECHNICAL");
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
  });

  it("saves only changed fields via PATCH and shows the result", async () => {
    updateTicket.mockResolvedValue({ ticket: { ...detail, subject: "New subject", category: null } });
    renderScreen();
    await screen.findAllByText("RX-00001");

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "New subject" } });
    fireEvent.change(screen.getByLabelText("Category"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(updateTicket).toHaveBeenCalledWith("tick_1", { subject: "New subject", category: null })
    );
    expect((await screen.findAllByText("New subject")).length).toBeGreaterThan(0);
    expect(screen.queryByLabelText("Subject")).not.toBeInTheDocument();
  });

  it("validates required fields on submit", async () => {
    renderScreen();
    await screen.findAllByText("RX-00001");
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    expect(await screen.findByText("Subject is required.")).toBeInTheDocument();
    expect(updateTicket).not.toHaveBeenCalled();
  });

  it("cancel discards changes without calling the API", async () => {
    renderScreen();
    await screen.findAllByText("RX-00001");
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "Discarded" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByLabelText("Subject")).not.toBeInTheDocument();
    expect(screen.getAllByText("Cannot log in").length).toBeGreaterThan(0);
    expect(updateTicket).not.toHaveBeenCalled();
  });

  it("preserves the draft and shows an error on PATCH failure", async () => {
    updateTicket.mockRejectedValue(new ApiError(500, "X", "Save failed"));
    renderScreen();
    await screen.findAllByText("RX-00001");
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "Kept draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Save failed");
    expect(screen.getByLabelText("Subject")).toHaveValue("Kept draft");
  });

  it("refetches and notifies on edit conflict", async () => {
    updateTicket.mockRejectedValue(new ApiError(409, "TICKET_STATE_CONFLICT", "changed"));
    renderScreen();
    await screen.findAllByText("RX-00001");
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "X" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    expect(await screen.findByText(/updated elsewhere/)).toBeInTheDocument();
    await waitFor(() => expect(getTicket).toHaveBeenCalledTimes(2));
  });
});

describe("TicketDetailsScreen — internal notes", () => {
  it("blocks empty submissions", async () => {
    renderScreen();
    await screen.findAllByText("RX-00001");
    const submit = screen.getByRole("button", { name: "Add note" });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Internal note"), { target: { value: "   " } });
    expect(submit).toBeDisabled();
    expect(addTicketNote).not.toHaveBeenCalled();
  });

  it("submits a note, appends the confirmed note and clears the draft", async () => {
    const newNote = {
      noteId: "n3",
      body: "Following up",
      author: { userId: "u_self", name: "Test Agent" },
      createdAt: "2026-12-21T09:00:00.000Z",
    };
    addTicketNote.mockResolvedValue({ note: newNote });
    renderScreen();
    await screen.findAllByText("RX-00001");

    fireEvent.change(screen.getByLabelText("Internal note"), { target: { value: "Following up" } });
    fireEvent.click(screen.getByRole("button", { name: "Add note" }));

    expect(addTicketNote).toHaveBeenCalledWith("tick_1", { body: "Following up" });
    expect(await screen.findByText("Following up")).toBeInTheDocument();
    expect(screen.getByLabelText("Internal note")).toHaveValue("");
  });

  it("preserves the draft and shows an error on failure", async () => {
    addTicketNote.mockRejectedValue(new ApiError(500, "X", "Note failed"));
    renderScreen();
    await screen.findAllByText("RX-00001");

    fireEvent.change(screen.getByLabelText("Internal note"), { target: { value: "Keep me" } });
    fireEvent.click(screen.getByRole("button", { name: "Add note" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Note failed");
    expect(screen.getByLabelText("Internal note")).toHaveValue("Keep me");
  });

  it("disables submit while pending to prevent duplicates", async () => {
    const d = deferred<{ note: (typeof detail.notes)[number] }>();
    addTicketNote.mockReturnValue(d.promise);
    renderScreen();
    await screen.findAllByText("RX-00001");

    fireEvent.change(screen.getByLabelText("Internal note"), { target: { value: "Once" } });
    fireEvent.click(screen.getByRole("button", { name: "Add note" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Adding…" })).toBeDisabled());
    fireEvent.click(screen.getByRole("button", { name: "Adding…" }));

    d.resolve({ note: { noteId: "n9", body: "Once", author: null, createdAt: "2026-12-21T09:00:00.000Z" } });
    await waitFor(() => expect(addTicketNote).toHaveBeenCalledTimes(1));
  });
});

describe("TicketDetailsScreen — mutation queue", () => {
  it("serializes concurrent status and priority mutations", async () => {
    const statusD = deferred<{ ticket: TicketDetail }>();
    const priorityD = deferred<{ ticket: TicketDetail }>();
    updateTicketStatus.mockReturnValue(statusD.promise);
    updateTicketPriority.mockReturnValue(priorityD.promise);
    renderScreen();
    await screen.findAllByText("RX-00001");

    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "IN_PROGRESS" } });
    fireEvent.change(screen.getByLabelText("Priority"), { target: { value: "HIGH" } });

    // The priority mutation must wait for the in-flight status mutation.
    await waitFor(() => expect(updateTicketStatus).toHaveBeenCalled());
    expect(updateTicketPriority).not.toHaveBeenCalled();

    statusD.resolve({ ticket: { ...detail, status: "IN_PROGRESS" } });
    await waitFor(() =>
      expect(updateTicketPriority).toHaveBeenCalledWith("tick_1", { priority: "HIGH" })
    );

    priorityD.resolve({ ticket: { ...detail, status: "IN_PROGRESS", priority: "HIGH" } });
    await waitFor(() => expect(screen.getByLabelText("Status")).toHaveValue("IN_PROGRESS"));
    await waitFor(() => expect(screen.getByLabelText("Priority")).toHaveValue("HIGH"));
    await waitFor(() => {
      expect(screen.getByLabelText("Status")).not.toBeDisabled();
      expect(screen.getByLabelText("Priority")).not.toBeDisabled();
    });
  });

  it("preserves a note appended while a mutation is in flight", async () => {
    const statusD = deferred<{ ticket: TicketDetail }>();
    updateTicketStatus.mockReturnValue(statusD.promise);
    const newNote = {
      noteId: "n3",
      body: "Mid-flight note",
      author: null,
      createdAt: "2026-12-21T09:00:00.000Z",
    };
    addTicketNote.mockResolvedValue({ note: newNote });
    renderScreen();
    await screen.findAllByText("RX-00001");

    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "IN_PROGRESS" } });
    await waitFor(() => expect(updateTicketStatus).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText("Internal note"), {
      target: { value: "Mid-flight note" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add note" }));
    expect(await screen.findByText("Mid-flight note")).toBeInTheDocument();

    // The mutation response predates the note; reconciliation keeps it.
    statusD.resolve({ ticket: { ...detail, status: "IN_PROGRESS" } });
    await waitFor(() => expect(screen.getByLabelText("Status")).toHaveValue("IN_PROGRESS"));
    expect(screen.getByText("Mid-flight note")).toBeInTheDocument();
    expect(screen.getByText("First internal note")).toBeInTheDocument();
    expect(screen.getByText("Second internal note")).toBeInTheDocument();
  });

  it("rolls back only the failed field, preserving a confirmed change", async () => {
    const priorityD = deferred<{ ticket: TicketDetail }>();
    updateTicketPriority.mockReturnValue(priorityD.promise);
    updateTicketStatus.mockRejectedValue(new ApiError(500, "X", "Status failed"));
    renderScreen();
    await screen.findAllByText("RX-00001");

    // Queue both while the priority mutation is still in flight.
    fireEvent.change(screen.getByLabelText("Priority"), { target: { value: "HIGH" } });
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "WAITING" } });
    await waitFor(() => expect(updateTicketPriority).toHaveBeenCalled());

    priorityD.resolve({ ticket: { ...detail, priority: "HIGH" } });
    await waitFor(() =>
      expect(updateTicketStatus).toHaveBeenCalledWith("tick_1", { status: "WAITING" })
    );

    expect(await screen.findByRole("alert")).toHaveTextContent("Status failed");
    await waitFor(() => expect(screen.getByLabelText("Status")).toHaveValue("OPEN"));
    expect(screen.getByLabelText("Priority")).toHaveValue("HIGH");
  });
});

describe("TicketDetailsScreen — customer card", () => {
  it("shows real customer fields and links to /customers", async () => {
    renderScreen();
    await screen.findAllByText("RX-00001");

    const link = screen.getByRole("link", { name: "View profile" });
    expect(link).toHaveAttribute("href", "/customers");
    expect(screen.queryByText("Total tickets")).not.toBeInTheDocument();
    expect(screen.queryByText("Last interaction")).not.toBeInTheDocument();
  });
});

describe("TicketDetailsScreen — note attachment picker (B-1)", () => {
  it("stages multiple files for an internal note and allows removing a queued file", async () => {
    renderScreen();
    await screen.findAllByText("RX-00001");
    // Conversation composer mounts after its async message fetch.
    await screen.findByLabelText("Staff reply message");

    const inputs = document.querySelectorAll('input[type="file"]');
    expect(inputs.length).toBe(2); // conversation composer + note composer
    const noteInput = inputs[1] as HTMLInputElement;

    // Two sequential picks accumulate as queued staged files.
    fireEvent.change(noteInput, {
      target: { files: [new File([new Uint8Array(10)], "n1.png", { type: "image/png" })] },
    });
    fireEvent.change(noteInput, {
      target: { files: [new File([new Uint8Array(10)], "n2.png", { type: "image/png" })] },
    });

    const stagedList = await screen.findByLabelText("Staged files");
    expect(within(stagedList).getByText("n1.png")).toBeInTheDocument();
    expect(within(stagedList).getByText("n2.png")).toBeInTheDocument();

    // Queued removal is enabled before upload begins.
    fireEvent.click(within(stagedList).getByRole("button", { name: "Remove n1.png" }));
    expect(within(stagedList).queryByText("n1.png")).not.toBeInTheDocument();
    expect(within(stagedList).getByText("n2.png")).toBeInTheDocument();
  });
});
