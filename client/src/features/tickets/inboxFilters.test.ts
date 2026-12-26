import { describe, expect, it } from "vitest";
import {
  DEFAULT_INBOX_FILTERS,
  hasActiveInboxFilters,
  inboxFiltersToQuery,
  inboxFiltersToSearchString,
  parseInboxSearchParams,
  type InboxFilterState,
} from "./inboxFilters";

const NOW = new Date("2026-12-20T12:00:00.000Z");

function params(qs: string): URLSearchParams {
  return new URLSearchParams(qs);
}

describe("parseInboxSearchParams", () => {
  it("returns defaults for an empty query string", () => {
    expect(parseInboxSearchParams(params(""))).toEqual(DEFAULT_INBOX_FILTERS);
  });

  it("parses all supported params", () => {
    const state = parseInboxSearchParams(
      params("q=login&status=OPEN&priority=HIGH&category=BILLING&assignee=unassigned&date=30&sort=created-desc&page=3&customerId=cust_9")
    );
    expect(state).toEqual({
      q: "login",
      status: "OPEN",
      priority: "HIGH",
      category: "BILLING",
      assigneeId: "unassigned",
      dateRange: "30",
      sort: "created-desc",
      customerId: "cust_9",
      page: 3,
    });
  });

  it("falls back to defaults for invalid enum values", () => {
    const state = parseInboxSearchParams(params("status=bogus&priority=nope&category=x&sort=weird&date=99"));
    expect(state.status).toBe("");
    expect(state.priority).toBe("");
    expect(state.category).toBe("");
    expect(state.sort).toBe("updated-desc");
    expect(state.dateRange).toBe("");
  });

  it("rejects non-positive or non-integer page values", () => {
    expect(parseInboxSearchParams(params("page=0")).page).toBe(1);
    expect(parseInboxSearchParams(params("page=-2")).page).toBe(1);
    expect(parseInboxSearchParams(params("page=abc")).page).toBe(1);
    expect(parseInboxSearchParams(params("page=2.5")).page).toBe(1);
  });
});

describe("inboxFiltersToSearchString", () => {
  it("omits default values for clean URLs", () => {
    expect(inboxFiltersToSearchString(DEFAULT_INBOX_FILTERS)).toBe("");
  });

  it("serializes non-default state", () => {
    const state: InboxFilterState = {
      ...DEFAULT_INBOX_FILTERS,
      q: "refund",
      status: "WAITING",
      assigneeId: "mem_1",
      page: 2,
    };
    const qs = inboxFiltersToSearchString(state);
    const parsed = new URLSearchParams(qs);
    expect(parsed.get("q")).toBe("refund");
    expect(parsed.get("status")).toBe("WAITING");
    expect(parsed.get("assignee")).toBe("mem_1");
    expect(parsed.get("page")).toBe("2");
    expect(parsed.get("sort")).toBeNull();
    expect(parsed.get("date")).toBeNull();
  });

  it("round-trips through parseInboxSearchParams", () => {
    const state: InboxFilterState = {
      q: "rx-1",
      status: "RESOLVED",
      priority: "URGENT",
      category: "OTHER",
      assigneeId: "unassigned",
      dateRange: "7",
      sort: "priority-desc",
      customerId: "cust_1",
      page: 4,
    };
    expect(parseInboxSearchParams(new URLSearchParams(inboxFiltersToSearchString(state)))).toEqual(state);
  });
});

describe("inboxFiltersToQuery", () => {
  it("maps filters to backend params and omits empties", () => {
    const query = inboxFiltersToQuery(
      { ...DEFAULT_INBOX_FILTERS, status: "OPEN", assigneeId: "unassigned" },
      NOW
    );
    expect(query).toEqual({
      q: undefined,
      status: "OPEN",
      priority: undefined,
      category: undefined,
      customerId: undefined,
      assigneeId: "unassigned",
      from: undefined,
      sortBy: "updatedAt",
      sortDir: "desc",
      page: 1,
      pageSize: 20,
    });
  });

  it("computes `from` from date presets relative to now", () => {
    const seven = inboxFiltersToQuery({ ...DEFAULT_INBOX_FILTERS, dateRange: "7" }, NOW);
    const thirty = inboxFiltersToQuery({ ...DEFAULT_INBOX_FILTERS, dateRange: "30" }, NOW);
    expect(seven.from).toBe("2026-12-13T12:00:00.000Z");
    expect(thirty.from).toBe("2026-11-20T12:00:00.000Z");
    expect(inboxFiltersToQuery(DEFAULT_INBOX_FILTERS, NOW).from).toBeUndefined();
  });

  it("maps sort options to backend sortBy/sortDir pairs", () => {
    expect(inboxFiltersToQuery({ ...DEFAULT_INBOX_FILTERS, sort: "updated-asc" }, NOW)).toMatchObject({
      sortBy: "updatedAt",
      sortDir: "asc",
    });
    expect(inboxFiltersToQuery({ ...DEFAULT_INBOX_FILTERS, sort: "created-desc" }, NOW)).toMatchObject({
      sortBy: "createdAt",
      sortDir: "desc",
    });
    expect(inboxFiltersToQuery({ ...DEFAULT_INBOX_FILTERS, sort: "priority-desc" }, NOW)).toMatchObject({
      sortBy: "priority",
      sortDir: "desc",
    });
  });

  it("passes customerId through for deep-linking", () => {
    const query = inboxFiltersToQuery({ ...DEFAULT_INBOX_FILTERS, customerId: "cust_9" }, NOW);
    expect(query.customerId).toBe("cust_9");
  });
});

describe("hasActiveInboxFilters", () => {
  it("is false for defaults and true when any filter is set", () => {
    expect(hasActiveInboxFilters(DEFAULT_INBOX_FILTERS)).toBe(false);
    expect(hasActiveInboxFilters({ ...DEFAULT_INBOX_FILTERS, page: 3, sort: "created-desc" })).toBe(false);
    expect(hasActiveInboxFilters({ ...DEFAULT_INBOX_FILTERS, q: "x" })).toBe(true);
    expect(hasActiveInboxFilters({ ...DEFAULT_INBOX_FILTERS, assigneeId: "unassigned" })).toBe(true);
    expect(hasActiveInboxFilters({ ...DEFAULT_INBOX_FILTERS, customerId: "c" })).toBe(true);
  });
});
