import { describe, expect, it } from "vitest";
import {
  TICKET_CATEGORY_LABELS,
  TICKET_CATEGORY_OPTIONS,
  TICKET_PRIORITY_LABELS,
  TICKET_PRIORITY_OPTIONS,
  TICKET_STATUS_LABELS,
  TICKET_STATUS_OPTIONS,
  toUiPriority,
  toUiTicketStatus,
} from "./ticketDisplay";
import type {
  TicketCategory,
  TicketPriority,
  TicketStatus,
} from "../types/ticket";

describe("ticket enum display mappings", () => {
  it("covers every backend status with a non-empty label", () => {
    const statuses: TicketStatus[] = ["OPEN", "IN_PROGRESS", "WAITING", "RESOLVED"];
    for (const status of statuses) {
      expect(TICKET_STATUS_LABELS[status]).toBeTruthy();
      expect(TICKET_STATUS_OPTIONS).toContainEqual({
        value: status,
        label: TICKET_STATUS_LABELS[status],
      });
    }
  });

  it("covers every backend priority with a non-empty label", () => {
    const priorities: TicketPriority[] = ["LOW", "MEDIUM", "HIGH", "URGENT"];
    for (const priority of priorities) {
      expect(TICKET_PRIORITY_LABELS[priority]).toBeTruthy();
      expect(TICKET_PRIORITY_OPTIONS).toContainEqual({
        value: priority,
        label: TICKET_PRIORITY_LABELS[priority],
      });
    }
  });

  it("covers every backend category with a non-empty label", () => {
    const categories: TicketCategory[] = [
      "GENERAL",
      "TECHNICAL",
      "BILLING",
      "ACCOUNT",
      "OTHER",
    ];
    for (const category of categories) {
      expect(TICKET_CATEGORY_LABELS[category]).toBeTruthy();
      expect(TICKET_CATEGORY_OPTIONS).toContainEqual({
        value: category,
        label: TICKET_CATEGORY_LABELS[category],
      });
    }
  });

  it("maps backend statuses to kebab-case badge types", () => {
    expect(toUiTicketStatus("OPEN")).toBe("open");
    expect(toUiTicketStatus("IN_PROGRESS")).toBe("in-progress");
    expect(toUiTicketStatus("WAITING")).toBe("waiting");
    expect(toUiTicketStatus("RESOLVED")).toBe("resolved");
  });

  it("maps backend priorities to kebab-case badge types", () => {
    expect(toUiPriority("LOW")).toBe("low");
    expect(toUiPriority("MEDIUM")).toBe("medium");
    expect(toUiPriority("HIGH")).toBe("high");
    expect(toUiPriority("URGENT")).toBe("urgent");
  });
});
