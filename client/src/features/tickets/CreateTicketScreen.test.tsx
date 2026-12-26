import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NavigationProvider } from "../../app/navigation";
import { ApiError } from "../../services/api";
import { customersService } from "../../services/customers";
import { teamService } from "../../services/team";
import { ticketsService } from "../../services/tickets";
import type { CustomerDetail, CustomerListItem } from "../../types/customer";
import type { TeamAgent } from "../../types/team";
import CreateTicketScreen from "./CreateTicketScreen";

vi.mock("../../services/tickets", () => ({
  ticketsService: { createTicket: vi.fn() },
}));
vi.mock("../../services/customers", () => ({
  customersService: { listCustomers: vi.fn(), getCustomerById: vi.fn() },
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

const listCustomers = vi.mocked(customersService.listCustomers);
const getCustomerById = vi.mocked(customersService.getCustomerById);
const listAgents = vi.mocked(teamService.listAgents);
const createTicket = vi.mocked(ticketsService.createTicket);

const customer: CustomerListItem = {
  customerId: "cust_1",
  name: "Ada Lovelace",
  email: "ada@example.com",
  phone: null,
  company: null,
  status: "ACTIVE",
  archivedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const customerDetail: CustomerDetail = {
  ...customer,
  ticketStats: { total: 0, open: 0, inProgress: 0, waiting: 0, resolved: 0 },
  lastTicketInteractionAt: null,
};

const agent: TeamAgent = {
  membershipId: "mem_agent_1",
  userId: "u_agent_1",
  name: "Priya Sharma",
  email: "priya@example.com",
};

function renderScreen() {
  return render(
    <NavigationProvider>
      <CreateTicketScreen />
    </NavigationProvider>
  );
}

async function selectCustomer(name = "Ada Lovelace") {
  const input = await screen.findByRole("combobox", { name: /Customer/ });
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: name } });
  const option = await screen.findByRole("option", { name: new RegExp(name) });
  fireEvent.click(option);
}

async function fillRequiredFields() {
  fireEvent.change(screen.getByLabelText(/Ticket subject/), {
    target: { value: "Cannot log in" },
  });
  fireEvent.change(screen.getByLabelText(/^Description/), {
    target: { value: "Password reset loop" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  window.history.pushState({}, "", "/tickets/new");
  listCustomers.mockResolvedValue({ customers: [customer], page: 1, pageSize: 20, total: 1 });
  getCustomerById.mockResolvedValue({ customer: customerDetail });
  listAgents.mockResolvedValue({ agents: [agent] });
  createTicket.mockResolvedValue({
    ticket: { ticketId: "t1", reference: "RX-00001" },
  } as never);
});

describe("CreateTicketScreen", () => {
  it("renders the form and loads active agents", async () => {
    renderScreen();
    expect(await screen.findByRole("combobox", { name: /Customer/ })).toBeInTheDocument();
    const assignee = await screen.findByLabelText(/Assign agent/);
    await waitFor(() => {
      expect(within(assignee).getByText("Priya Sharma")).toBeInTheDocument();
    });
    expect(assignee).toHaveValue("");
  });

  it("searches and selects a customer via the dropdown", async () => {
    renderScreen();
    const input = await screen.findByRole("combobox", { name: /Customer/ });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "ada" } });

    await waitFor(() => {
      expect(listCustomers).toHaveBeenCalledWith(
        expect.objectContaining({ q: "ada", pageSize: 20 })
      );
    });

    const option = await screen.findByRole("option", { name: /Ada Lovelace/ });
    expect(option).toHaveTextContent("ada@example.com");
    fireEvent.click(option);

    expect(await screen.findByText("Ada Lovelace")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear selected customer" })).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: /Customer/ })).not.toBeInTheDocument();
  });

  it("prefills an active customer from ?customerId=", async () => {
    window.history.pushState({}, "", "/tickets/new?customerId=cust_1");
    renderScreen();
    expect(await screen.findByText("Ada Lovelace")).toBeInTheDocument();
    expect(getCustomerById).toHaveBeenCalledWith("cust_1");
  });

  it("shows a notice and does not preselect an archived customer", async () => {
    getCustomerById.mockResolvedValue({
      customer: { ...customerDetail, status: "ARCHIVED" },
    });
    window.history.pushState({}, "", "/tickets/new?customerId=cust_archived");
    renderScreen();
    expect(await screen.findByText(/archived/i)).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /Customer/ })).toBeInTheDocument();
  });

  it("blocks submission and shows errors when required fields are empty", async () => {
    renderScreen();
    fireEvent.click(await screen.findByRole("button", { name: /Create ticket/ }));

    expect(await screen.findByText("Select a customer.")).toBeInTheDocument();
    expect(screen.getByText("Subject is required.")).toBeInTheDocument();
    expect(screen.getByText("Description is required.")).toBeInTheDocument();
    expect(createTicket).not.toHaveBeenCalled();
  });

  it("submits the correct payload with membershipId assignment and no priority", async () => {
    renderScreen();
    await selectCustomer();
    await fillRequiredFields();

    const assignee = await screen.findByLabelText(/Assign agent/);
    await waitFor(() => expect(within(assignee).getByText("Priya Sharma")).toBeInTheDocument());
    fireEvent.change(assignee, { target: { value: "mem_agent_1" } });

    const category = screen.getByLabelText("Category");
    fireEvent.change(category, { target: { value: "TECHNICAL" } });

    fireEvent.click(screen.getByRole("button", { name: /Create ticket/ }));

    await waitFor(() => expect(createTicket).toHaveBeenCalledTimes(1));
    const payload = createTicket.mock.calls[0][0];
    expect(payload).toEqual({
      customerId: "cust_1",
      subject: "Cannot log in",
      description: "Password reset loop",
      category: "TECHNICAL",
      assigneeId: "mem_agent_1",
    });
    expect(payload.assigneeId).not.toBe(agent.userId);
    expect(payload).not.toHaveProperty("priority");
    expect(payload).not.toHaveProperty("status");
  });

  it("creates an unassigned ticket when no agent is selected", async () => {
    renderScreen();
    await selectCustomer();
    await fillRequiredFields();
    fireEvent.click(screen.getByRole("button", { name: /Create ticket/ }));

    await waitFor(() => expect(createTicket).toHaveBeenCalledTimes(1));
    const payload = createTicket.mock.calls[0][0];
    expect(payload.customerId).toBe("cust_1");
    expect(payload).not.toHaveProperty("assigneeId");
    expect(payload).not.toHaveProperty("category");
  });

  it("prevents duplicate submissions while pending", async () => {
    createTicket.mockReturnValue(new Promise(() => {}) as never);
    renderScreen();
    await selectCustomer();
    await fillRequiredFields();

    const submit = screen.getByRole("button", { name: /Create ticket/ });
    fireEvent.click(submit);
    await waitFor(() => expect(submit).toBeDisabled());

    fireEvent.submit(submit.closest("form") as HTMLFormElement);
    expect(createTicket).toHaveBeenCalledTimes(1);
  });

  it("shows customer-specific feedback and clears selection on CUSTOMER_ARCHIVED", async () => {
    createTicket.mockRejectedValue(
      new ApiError(409, "CUSTOMER_ARCHIVED", "Archived customers cannot receive new tickets.")
    );
    renderScreen();
    await selectCustomer();
    await fillRequiredFields();
    fireEvent.click(screen.getByRole("button", { name: /Create ticket/ }));

    expect(
      await screen.findByText("This customer is archived and can't receive new tickets.")
    ).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /Customer/ })).toBeInTheDocument();
    expect(screen.queryByText("Clear selected customer")).not.toBeInTheDocument();
  });

  it("shows assignment feedback on ASSIGNEE_NOT_FOUND", async () => {
    createTicket.mockRejectedValue(
      new ApiError(404, "ASSIGNEE_NOT_FOUND", "An active agent with this ID was not found in this workspace.")
    );
    renderScreen();
    await selectCustomer();
    await fillRequiredFields();

    const assignee = await screen.findByLabelText(/Assign agent/);
    await waitFor(() => expect(within(assignee).getByText("Priya Sharma")).toBeInTheDocument());
    fireEvent.change(assignee, { target: { value: "mem_agent_1" } });

    fireEvent.click(screen.getByRole("button", { name: /Create ticket/ }));
    expect(await screen.findByText(/no longer available/i)).toBeInTheDocument();
  });

  it("falls back to unassigned creation when agent loading fails", async () => {
    listAgents.mockRejectedValue(new Error("network"));
    renderScreen();
    await selectCustomer();
    await fillRequiredFields();

    expect(await screen.findByText(/Couldn't load agents/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Create ticket/ }));
    await waitFor(() => expect(createTicket).toHaveBeenCalledTimes(1));
    expect(createTicket.mock.calls[0][0]).not.toHaveProperty("assigneeId");
  });

  it("shows success feedback and navigates to /tickets", async () => {
    renderScreen();
    await selectCustomer();
    await fillRequiredFields();
    fireEvent.click(screen.getByRole("button", { name: /Create ticket/ }));

    expect(await screen.findByText("Ticket created")).toBeInTheDocument();
    await waitFor(() => expect(window.location.pathname).toBe("/tickets"), {
      timeout: 3000,
    });
  });

  it("does not navigate when unmounted before the success redirect fires", async () => {
    const { unmount } = renderScreen();
    await selectCustomer();
    await fillRequiredFields();
    fireEvent.click(screen.getByRole("button", { name: /Create ticket/ }));
    expect(await screen.findByText("Ticket created")).toBeInTheDocument();

    unmount();
    await new Promise((resolve) => setTimeout(resolve, 1700));
    expect(window.location.pathname).toBe("/tickets/new");
  });

  it("marks required fields and associates errors via aria-describedby", async () => {
    renderScreen();
    const subject = await screen.findByLabelText(/Ticket subject/);
    const description = screen.getByLabelText(/^Description/);
    expect(subject).toHaveAttribute("aria-required", "true");
    expect(description).toHaveAttribute("aria-required", "true");

    fireEvent.click(screen.getByRole("button", { name: /Create ticket/ }));
    expect(await screen.findByText("Subject is required.")).toBeInTheDocument();

    expect(subject).toHaveAttribute("aria-describedby", "ticket-subject-error");
    expect(description).toHaveAttribute("aria-describedby", "ticket-description-error");
    expect(screen.getByLabelText(/Customer/)).toHaveAttribute("aria-required", "true");
  });

  it("shows a not-found message only for a genuine 404 prefill failure", async () => {
    getCustomerById.mockRejectedValue(new ApiError(404, "CUSTOMER_NOT_FOUND", "missing"));
    window.history.pushState({}, "", "/tickets/new?customerId=missing");
    renderScreen();
    expect(await screen.findByText("The linked customer could not be found.")).toBeInTheDocument();
  });

  it("shows a retrieval error for non-404 prefill failures", async () => {
    getCustomerById.mockRejectedValue(new Error("network down"));
    window.history.pushState({}, "", "/tickets/new?customerId=cust_1");
    renderScreen();
    expect(
      await screen.findByText("The linked customer could not be loaded. Check your connection and try again.")
    ).toBeInTheDocument();
    expect(screen.queryByText("The linked customer could not be found.")).not.toBeInTheDocument();
  });
});
