import { afterEach, describe, expect, it, vi } from "vitest";
import { ticketsService } from "./tickets";

function mockFetch(payload: unknown = {}) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => payload,
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function lastCall(fetchMock: ReturnType<typeof mockFetch>) {
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
  return { url, init };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ticketsService.listTickets", () => {
  it("requests /tickets with no query string when query is empty", async () => {
    const fetchMock = mockFetch({ tickets: [], page: 1, pageSize: 20, total: 0 });
    await ticketsService.listTickets();
    expect(lastCall(fetchMock).url).toMatch(/\/tickets$/);
  });

  it("serializes filters, sort and pagination into query params", async () => {
    const fetchMock = mockFetch({ tickets: [], page: 2, pageSize: 10, total: 0 });
    await ticketsService.listTickets({
      q: "login",
      status: "OPEN",
      priority: "HIGH",
      category: "TECHNICAL",
      customerId: "cust_1",
      assigneeId: "unassigned",
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-31T23:59:59.000Z",
      sortBy: "priority",
      sortDir: "asc",
      page: 2,
      pageSize: 10,
    });
    const { url } = lastCall(fetchMock);
    const params = new URLSearchParams(url.split("?")[1]);
    expect(params.get("q")).toBe("login");
    expect(params.get("status")).toBe("OPEN");
    expect(params.get("priority")).toBe("HIGH");
    expect(params.get("category")).toBe("TECHNICAL");
    expect(params.get("customerId")).toBe("cust_1");
    expect(params.get("assigneeId")).toBe("unassigned");
    expect(params.get("from")).toBe("2026-12-01T00:00:00.000Z");
    expect(params.get("to")).toBe("2026-12-31T23:59:59.000Z");
    expect(params.get("sortBy")).toBe("priority");
    expect(params.get("sortDir")).toBe("asc");
    expect(params.get("page")).toBe("2");
    expect(params.get("pageSize")).toBe("10");
  });

  it("omits undefined query params", async () => {
    const fetchMock = mockFetch({ tickets: [], page: 1, pageSize: 20, total: 0 });
    await ticketsService.listTickets({ status: "RESOLVED" });
    const { url } = lastCall(fetchMock);
    expect(url).toContain("status=RESOLVED");
    expect(url).not.toContain("priority=");
    expect(url).not.toContain("customerId=");
  });
});

describe("ticketsService mutations", () => {
  it("createTicket POSTs the body to /tickets", async () => {
    const fetchMock = mockFetch({ ticket: { ticketId: "t1" } });
    await ticketsService.createTicket({
      customerId: "cust_1",
      subject: "Cannot log in",
      description: "Details",
      priority: "HIGH",
      assigneeId: null,
    });
    const { url, init } = lastCall(fetchMock);
    expect(url).toMatch(/\/tickets$/);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      customerId: "cust_1",
      subject: "Cannot log in",
      description: "Details",
      priority: "HIGH",
      assigneeId: null,
    });
  });

  it("getTicket and updateTicket use the ticketId path segment", async () => {
    const fetchMock = mockFetch({ ticket: { ticketId: "t/1" } });
    await ticketsService.getTicket("t/1");
    await ticketsService.updateTicket("t/1", { subject: "New" });
    const getCall = fetchMock.mock.calls[0] as [string, RequestInit];
    const patchCall = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(getCall[0]).toMatch(/\/tickets\/t%2F1$/);
    expect(patchCall[0]).toMatch(/\/tickets\/t%2F1$/);
    expect(patchCall[1].method).toBe("PATCH");
  });

  it("status, priority and assignment hit dedicated endpoints", async () => {
    const fetchMock = mockFetch({ ticket: { ticketId: "t1" } });
    await ticketsService.updateTicketStatus("t1", { status: "RESOLVED" });
    await ticketsService.updateTicketPriority("t1", { priority: "URGENT" });
    await ticketsService.assignTicket("t1", { assigneeId: null });
    const urls = fetchMock.mock.calls.map((c) => (c as [string])[0]);
    const methods = fetchMock.mock.calls.map((c) => (c as [string, RequestInit])[1].method);
    expect(urls[0]).toMatch(/\/tickets\/t1\/status$/);
    expect(urls[1]).toMatch(/\/tickets\/t1\/priority$/);
    expect(urls[2]).toMatch(/\/tickets\/t1\/assignment$/);
    expect(methods).toEqual(["POST", "POST", "POST"]);
    expect(JSON.parse((fetchMock.mock.calls[2] as [string, RequestInit])[1].body as string)).toEqual({
      assigneeId: null,
    });
  });

  it("addTicketNote POSTs to the notes endpoint", async () => {
    const fetchMock = mockFetch({ note: { noteId: "n1" } });
    await ticketsService.addTicketNote("t1", { body: "Internal note" });
    const { url, init } = lastCall(fetchMock);
    expect(url).toMatch(/\/tickets\/t1\/notes$/);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ body: "Internal note" });
  });
});

describe("ticketsService.listCustomerTickets", () => {
  it("requests the customer tickets endpoint with query params", async () => {
    const fetchMock = mockFetch({ tickets: [], page: 1, pageSize: 20, total: 0 });
    await ticketsService.listCustomerTickets("cust_1", {
      status: "OPEN",
      page: 1,
      pageSize: 5,
    });
    const { url } = lastCall(fetchMock);
    expect(url).toMatch(/\/customers\/cust_1\/tickets\?/);
    const params = new URLSearchParams(url.split("?")[1]);
    expect(params.get("status")).toBe("OPEN");
    expect(params.get("page")).toBe("1");
    expect(params.get("pageSize")).toBe("5");
    expect(params.get("customerId")).toBeNull();
  });
});
