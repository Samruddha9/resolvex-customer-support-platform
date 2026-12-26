import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NavigationProvider } from "../../app/navigation";
import { teamService } from "../../services/team";
import { ticketsService } from "../../services/tickets";
import type { TicketListItem, TicketListResponse } from "../../types/ticket";
import type { TeamAgent } from "../../types/team";
import TicketInboxScreen from "./TicketInboxScreen";

vi.mock("../../services/tickets", () => ({
  ticketsService: { listTickets: vi.fn() },
}));
vi.mock("../../services/team", () => ({
  teamService: { listAgents: vi.fn() },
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

const listTickets = vi.mocked(ticketsService.listTickets);
const listAgents = vi.mocked(teamService.listAgents);

const ticket: TicketListItem = {
  ticketId: "tick_1",
  reference: "RX-00001",
  subject: "Cannot log in",
  category: "TECHNICAL",
  status: "OPEN",
  priority: "HIGH",
  customer: { customerId: "cust_1", name: "Ada Lovelace", email: "ada@example.com" },
  assignee: { membershipId: "mem_agent_1", userId: "u_agent_1", name: "Priya Sharma" },
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-20T09:30:00.000Z",
};

const agent: TeamAgent = {
  membershipId: "mem_agent_1",
  userId: "u_agent_1",
  name: "Priya Sharma",
  email: "priya@example.com",
};

function listResponse(overrides: Partial<TicketListResponse> = {}): TicketListResponse {
  return { tickets: [ticket], page: 1, pageSize: 20, total: 1, ...overrides };
}

function renderScreen() {
  return render(
    <NavigationProvider>
      <TicketInboxScreen />
    </NavigationProvider>
  );
}

function lastQuery() {
  return listTickets.mock.calls.at(-1)?.[0];
}

beforeEach(() => {
  vi.clearAllMocks();
  window.history.pushState({}, "", "/tickets");
  listTickets.mockResolvedValue(listResponse());
  listAgents.mockResolvedValue({ agents: [agent] });
});

describe("TicketInboxScreen", () => {
  it("fetches the first page with default sort on mount", async () => {
    renderScreen();
    await screen.findAllByText("RX-00001");
    expect(lastQuery()).toMatchObject({
      sortBy: "updatedAt",
      sortDir: "desc",
      page: 1,
      pageSize: 20,
    });
    expect(lastQuery()?.q).toBeUndefined();
    expect(lastQuery()?.status).toBeUndefined();
  });

  it("renders ticket rows with reference links using ticketId", async () => {
    renderScreen();
    const link = await screen.findByRole("link", { name: "RX-00001" });
    expect(link).toHaveAttribute("href", "/tickets/tick_1");
    expect(screen.getAllByText("Cannot log in").length).toBeGreaterThan(0);
    expect(screen.getByText("Ada Lovelace")).toBeInTheDocument();
    expect(screen.getAllByText("Priya Sharma").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Technical").length).toBeGreaterThan(0);
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("debounces search and commits q to the URL and API", async () => {
    renderScreen();
    await screen.findAllByText("RX-00001");

    fireEvent.change(screen.getByLabelText("Search tickets"), { target: { value: "ada" } });

    await waitFor(
      () => expect(lastQuery()).toMatchObject({ q: "ada", page: 1 }),
      { timeout: 2000 }
    );
    await waitFor(() => expect(window.location.search).toContain("q=ada"));
    expect(listTickets.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("applies status, priority and category filters via the API", async () => {
    renderScreen();
    await screen.findAllByText("RX-00001");

    fireEvent.change(screen.getByLabelText("Filter by status"), { target: { value: "RESOLVED" } });
    await waitFor(() => expect(lastQuery()).toMatchObject({ status: "RESOLVED", page: 1 }));

    fireEvent.change(screen.getByLabelText("Filter by priority"), { target: { value: "URGENT" } });
    await waitFor(() => expect(lastQuery()).toMatchObject({ status: "RESOLVED", priority: "URGENT" }));

    fireEvent.change(screen.getByLabelText("Filter by category"), { target: { value: "BILLING" } });
    await waitFor(() =>
      expect(lastQuery()).toMatchObject({ status: "RESOLVED", priority: "URGENT", category: "BILLING" })
    );
    expect(window.location.search).toContain("status=RESOLVED");
    expect(window.location.search).toContain("priority=URGENT");
    expect(window.location.search).toContain("category=BILLING");
  });

  it("supports the unassigned sentinel and agent membershipId filters", async () => {
    renderScreen();
    await screen.findAllByText("RX-00001");

    const assignee = screen.getByLabelText("Filter by assignee");
    await waitFor(() => expect(within(assignee).getByText("Priya Sharma")).toBeInTheDocument());

    fireEvent.change(assignee, { target: { value: "unassigned" } });
    await waitFor(() => expect(lastQuery()).toMatchObject({ assigneeId: "unassigned" }));

    fireEvent.change(assignee, { target: { value: "mem_agent_1" } });
    await waitFor(() => expect(lastQuery()).toMatchObject({ assigneeId: "mem_agent_1" }));
    expect(lastQuery()?.assigneeId).not.toBe(agent.userId);
  });

  it("maps date presets to the backend `from` param", async () => {
    renderScreen();
    await screen.findAllByText("RX-00001");

    fireEvent.change(screen.getByLabelText("Filter by date range"), { target: { value: "7" } });
    await waitFor(() => {
      const from = lastQuery()?.from;
      expect(from).toBeTruthy();
      const days = (Date.now() - new Date(from as string).getTime()) / 86400000;
      expect(days).toBeGreaterThan(6.9);
      expect(days).toBeLessThan(7.1);
    });
    expect(window.location.search).toContain("date=7");
    expect(lastQuery()?.to).toBeUndefined();
  });

  it("maps sort options and preserves the current page", async () => {
    listTickets.mockResolvedValue(listResponse({ total: 45 }));
    renderScreen();
    await screen.findAllByText("RX-00001");

    fireEvent.click(screen.getByRole("button", { name: "2" }));
    await waitFor(() => expect(lastQuery()).toMatchObject({ page: 2 }));
    expect(window.location.search).toContain("page=2");

    fireEvent.change(screen.getByLabelText("Sort tickets"), { target: { value: "created-desc" } });
    await waitFor(() =>
      expect(lastQuery()).toMatchObject({ sortBy: "createdAt", sortDir: "desc", page: 2 })
    );
  });

  it("resets to page 1 when a filter changes", async () => {
    listTickets.mockResolvedValue(listResponse({ total: 45 }));
    renderScreen();
    await screen.findAllByText("RX-00001");

    fireEvent.click(screen.getByRole("button", { name: "2" }));
    await waitFor(() => expect(lastQuery()).toMatchObject({ page: 2 }));

    fireEvent.change(screen.getByLabelText("Filter by status"), { target: { value: "OPEN" } });
    await waitFor(() => expect(lastQuery()).toMatchObject({ status: "OPEN", page: 1 }));
    expect(window.location.search).not.toContain("page=");
  });

  it("initializes committed state from the URL including customerId", async () => {
    window.history.pushState({}, "", "/tickets?status=RESOLVED&customerId=cust_9&page=2");
    renderScreen();
    await screen.findAllByText("RX-00001");
    expect(lastQuery()).toMatchObject({
      status: "RESOLVED",
      customerId: "cust_9",
      page: 2,
    });
    expect(screen.getByLabelText("Filter by status")).toHaveValue("RESOLVED");
  });

  it("restores filters on browser Back navigation", async () => {
    renderScreen();
    await screen.findAllByText("RX-00001");

    fireEvent.change(screen.getByLabelText("Filter by status"), { target: { value: "OPEN" } });
    await waitFor(() => expect(window.location.search).toContain("status=OPEN"));
    await waitFor(() => expect(lastQuery()).toMatchObject({ status: "OPEN" }));

    window.history.back();
    await waitFor(() => expect(window.location.search).toBe(""), { timeout: 2000 });
    await waitFor(() => expect(lastQuery()?.status).toBeUndefined());
    expect(screen.getByLabelText("Filter by status")).toHaveValue("");
  });

  it("shows loading, then error with retry on API failure", async () => {
    listTickets.mockRejectedValueOnce(new Error("boom"));
    renderScreen();
    expect(await screen.findByText("boom")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    await screen.findAllByText("RX-00001");
    expect(listTickets).toHaveBeenCalledTimes(2);
  });

  it("shows the empty-inbox state when there are no tickets and no filters", async () => {
    listTickets.mockResolvedValue(listResponse({ tickets: [], total: 0 }));
    renderScreen();
    expect(await screen.findByText("No tickets yet")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /Create ticket/ })[0]).toHaveAttribute("href", "/tickets/new");
  });

  it("shows no-match state with clear-all when filters are active", async () => {
    listTickets.mockResolvedValue(listResponse({ tickets: [], total: 0 }));
    window.history.pushState({}, "", "/tickets?status=OPEN");
    renderScreen();

    expect((await screen.findAllByText("No tickets match the current filters.")).length).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByRole("button", { name: "Clear all filters" })[0]);
    await waitFor(() => expect(window.location.search).toBe(""));
  });

  it("keeps the inbox usable when agent loading fails", async () => {
    listAgents.mockRejectedValue(new Error("agents down"));
    renderScreen();
    await screen.findAllByText("RX-00001");

    expect(await screen.findByText(/Couldn't load agents/)).toBeInTheDocument();
    const assignee = screen.getByLabelText("Filter by assignee");
    expect(within(assignee).getByText("Unassigned")).toBeInTheDocument();
    expect(within(assignee).queryByText("Priya Sharma")).not.toBeInTheDocument();
  });
});
