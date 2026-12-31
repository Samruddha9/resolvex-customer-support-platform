import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NavigationProvider } from "../../app/navigation";
import { ApiError } from "../../services/api";
import { customersService } from "../../services/customers";
import { ticketsService } from "../../services/tickets";
import type { CustomerDetail, CustomerListItem, CustomerTicketHistoryResponse } from "../../types/customer";
import type { TicketListItem } from "../../types/ticket";
import CustomerManagementScreen from "./CustomerManagementScreen";

vi.mock("../../services/customers", () => ({
  customersService: {
    listCustomers: vi.fn(),
    getCustomerById: vi.fn(),
    createCustomer: vi.fn(),
    updateCustomer: vi.fn(),
    archiveCustomer: vi.fn(),
    restoreCustomer: vi.fn(),
  },
}));
vi.mock("../../services/tickets", () => ({
  ticketsService: { listCustomerTickets: vi.fn() },
}));

let mockRole: "OWNER" | "AGENT" = "OWNER";
vi.mock("../../app/providers/AuthProvider", () => ({
  useAuth: () => ({
    status: "authed",
    user: { id: "u_self", email: "agent@example.com", name: "Test Agent" },
    business: { id: "b1", name: "Test Biz", slug: "test-biz" },
    membership: { id: "mem_self", role: mockRole },
    login: vi.fn(),
    register: vi.fn(),
    acceptInvitation: vi.fn(),
    logout: vi.fn(),
    retry: vi.fn(),
  }),
}));

const listCustomers = vi.mocked(customersService.listCustomers);
const getCustomerById = vi.mocked(customersService.getCustomerById);
const listCustomerTickets = vi.mocked(ticketsService.listCustomerTickets);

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

const customer2: CustomerListItem = {
  ...customer,
  customerId: "cust_2",
  name: "Grace Hopper",
  email: "grace@example.com",
};

function detailOf(c: CustomerListItem, overrides: Partial<CustomerDetail> = {}): CustomerDetail {
  return {
    ...c,
    notes: null,
    ticketStats: { total: 7, open: 3, inProgress: 1, waiting: 1, resolved: 2 },
    lastTicketInteractionAt: "2026-12-20T09:30:00.000Z",
    ...overrides,
  };
}

function ticketRow(i: number, overrides: Partial<TicketListItem> = {}): TicketListItem {
  return {
    ticketId: `tick_${i}`,
    reference: `RX-0000${i}`,
    subject: `Ticket subject ${i}`,
    category: "TECHNICAL",
    status: "OPEN",
    priority: "HIGH",
    customer: { customerId: "cust_1", name: "Ada Lovelace", email: "ada@example.com" },
    assignee: null,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-20T09:30:00.000Z",
    ...overrides,
  };
}

function historyResponse(tickets: TicketListItem[], overrides: Partial<CustomerTicketHistoryResponse> = {}): CustomerTicketHistoryResponse {
  return { tickets, page: 1, pageSize: 5, total: tickets.length, ...overrides };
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

function renderScreen() {
  return render(
    <NavigationProvider>
      <CustomerManagementScreen />
    </NavigationProvider>
  );
}

function statCard(label: string): HTMLElement {
  // Stat labels can collide with ticket-status badges (e.g. "Open").
  // Disambiguate structurally: a stat card's label element has a sibling
  // <p> value inside the same card container; badge text does not.
  const el = screen
    .getAllByText(label)
    .find((n) => n.parentElement?.querySelector(":scope > p") != null);
  if (!el) throw new Error(`stat card not found for ${label}`);
  const card = el.parentElement;
  if (!card) throw new Error(`stat card not found for ${label}`);
  return card as HTMLElement;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRole = "OWNER";
  window.history.pushState({}, "", "/customers");
  listCustomers.mockResolvedValue({ customers: [customer], page: 1, pageSize: 20, total: 1 });
  getCustomerById.mockResolvedValue({ customer: detailOf(customer) });
  listCustomerTickets.mockResolvedValue(historyResponse([ticketRow(1)]));
});

describe("CustomerManagementScreen — ticket statistics", () => {
  it("renders real ticketStats values in the detail panel", async () => {
    renderScreen();
    await screen.findByText("Total tickets");

    expect(within(statCard("Total tickets")).getByText("7")).toBeInTheDocument();
    expect(within(statCard("Open")).getByText("3")).toBeInTheDocument();
    expect(within(statCard("Resolved")).getByText("2")).toBeInTheDocument();
  });

  it("keeps the customer list Tickets/Last interaction columns as —", async () => {
    renderScreen();
    const rowButton = await screen.findByRole("button", { name: "Select customer Ada Lovelace" });
    const row = rowButton.closest("tr") as HTMLElement;
    // Email cell has a real value; Tickets and Last interaction stay "—".
    expect(within(row).getAllByText("—")).toHaveLength(2);
  });
});

describe("CustomerManagementScreen — ticket history", () => {
  it("renders real history rows with RX references linking by ticketId", async () => {
    listCustomerTickets.mockResolvedValue(
      historyResponse([
        ticketRow(1, { status: "RESOLVED", priority: "LOW" }),
        ticketRow(2, { category: null }),
      ])
    );
    renderScreen();
    await screen.findByText("Total tickets");

    const link = await screen.findByRole("link", { name: "RX-00001" });
    expect(link).toHaveAttribute("href", "/tickets/tick_1");
    expect(screen.getByText("Ticket subject 1")).toBeInTheDocument();
    expect(screen.getByText("Ticket subject 2")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "RX-00002" })).toHaveAttribute("href", "/tickets/tick_2");
    expect(listCustomerTickets).toHaveBeenCalledWith("cust_1", { page: 1, pageSize: 5 });
  });

  it("shows an empty state when the customer has no tickets", async () => {
    listCustomerTickets.mockResolvedValue(historyResponse([], { total: 0 }));
    renderScreen();
    await screen.findByText("Total tickets");

    expect(await screen.findByText("No tickets yet for this customer.")).toBeInTheDocument();
  });

  it("paginates at five per page with correct page params", async () => {
    const tickets = Array.from({ length: 12 }, (_, i) => ticketRow(i + 1));
    listCustomerTickets.mockImplementation((_id, query) =>
      Promise.resolve(
        historyResponse(tickets.slice(((query?.page ?? 1) - 1) * 5, (query?.page ?? 1) * 5), {
          page: query?.page ?? 1,
          total: 12,
        })
      )
    );
    renderScreen();
    await screen.findByText("Total tickets");
    await screen.findByText("Ticket subject 1");

    expect(screen.getByText("Showing 1–5 of 12")).toBeInTheDocument();
    expect(screen.queryByText("Ticket subject 6")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(listCustomerTickets).toHaveBeenLastCalledWith("cust_1", { page: 2, pageSize: 5 })
    );
    await screen.findByText("Ticket subject 6");
    expect(screen.getByText("Showing 6–10 of 12")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    await waitFor(() =>
      expect(listCustomerTickets).toHaveBeenLastCalledWith("cust_1", { page: 1, pageSize: 5 })
    );
  });

  it("resets history pagination when switching customers", async () => {
    const tickets = Array.from({ length: 12 }, (_, i) => ticketRow(i + 1));
    listCustomers.mockResolvedValue({ customers: [customer, customer2], page: 1, pageSize: 20, total: 2 });
    getCustomerById.mockImplementation((id) =>
      Promise.resolve({ customer: detailOf(id === "cust_2" ? customer2 : customer) })
    );
    listCustomerTickets.mockImplementation((id, query) =>
      Promise.resolve(
        historyResponse(id === "cust_2" ? [ticketRow(20)] : tickets.slice(0, 5), {
          page: query?.page ?? 1,
          total: id === "cust_2" ? 1 : 12,
        })
      )
    );
    renderScreen();
    await screen.findByText("Total tickets");
    await screen.findByText("Ticket subject 1");

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(listCustomerTickets).toHaveBeenLastCalledWith("cust_1", { page: 2, pageSize: 5 })
    );

    fireEvent.click(screen.getByRole("button", { name: "Select customer Grace Hopper" }));
    await screen.findByText("Grace Hopper");
    await screen.findByText("Ticket subject 20");

    // cust_2 history fetched at page 1 despite cust_1 being on page 2.
    const cust2Calls = listCustomerTickets.mock.calls.filter((c) => c[0] === "cust_2");
    expect(cust2Calls.every((c) => c[1]?.page === 1)).toBe(true);
  });

  it("shows an independent error state with retry for history failures", async () => {
    listCustomerTickets.mockRejectedValueOnce(new Error("history down"));
    renderScreen();
    await screen.findByText("Total tickets");

    expect(await screen.findByText("history down")).toBeInTheDocument();
    // Detail panel remains intact.
    expect(within(statCard("Total tickets")).getByText("7")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    await screen.findByText("Ticket subject 1");
    expect(listCustomerTickets).toHaveBeenCalledTimes(2);
  });

  it("does not render a stale history response after switching customers", async () => {
    const slow = deferred<CustomerTicketHistoryResponse>();
    listCustomers.mockResolvedValue({ customers: [customer, customer2], page: 1, pageSize: 20, total: 2 });
    getCustomerById.mockImplementation((id) =>
      Promise.resolve({ customer: detailOf(id === "cust_2" ? customer2 : customer) })
    );
    listCustomerTickets.mockImplementation((id) =>
      id === "cust_1"
        ? slow.promise
        : Promise.resolve(historyResponse([ticketRow(20, { subject: "Grace ticket" })]))
    );
    renderScreen();
    await screen.findByText("Total tickets");

    // Switch before cust_1's history resolves.
    fireEvent.click(screen.getByRole("button", { name: "Select customer Grace Hopper" }));
    await screen.findByText("Grace ticket");

    // Late cust_1 response must not overwrite cust_2's history.
    slow.resolve(historyResponse([ticketRow(99, { subject: "STALE TICKET" })]));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText("STALE TICKET")).not.toBeInTheDocument();
    expect(screen.getByText("Grace ticket")).toBeInTheDocument();
  });
});

describe("CustomerManagementScreen — new ticket link", () => {
  it("links to create-ticket with the customerId prefill", async () => {
    renderScreen();
    await screen.findByText("Total tickets");
    expect(screen.getByRole("link", { name: "New ticket" })).toHaveAttribute(
      "href",
      "/tickets/new?customerId=cust_1"
    );
  });
});

describe("CustomerManagementScreen — roles", () => {
  it("shows stats and history for AGENT users", async () => {
    mockRole = "AGENT";
    renderScreen();
    await screen.findByText("Total tickets");

    expect(within(statCard("Total tickets")).getByText("7")).toBeInTheDocument();
    expect(await screen.findByText("Ticket subject 1")).toBeInTheDocument();
    expect(screen.queryByText("Internal notes")).not.toBeInTheDocument();
  });

  it("shows an ApiError message for history 404s", async () => {
    listCustomerTickets.mockRejectedValue(
      new ApiError(404, "CUSTOMER_NOT_FOUND", "Customer not found.")
    );
    renderScreen();
    await screen.findByText("Total tickets");
    expect(await screen.findByText("Customer not found.")).toBeInTheDocument();
  });
});
