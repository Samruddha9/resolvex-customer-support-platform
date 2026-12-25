import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { Badge, PriorityBadge, StatusBadge } from "./Badge";

describe("Badge", () => {
  it("renders its content", () => {
    render(<Badge tone="warning">Archived</Badge>);
    expect(screen.getByText("Archived")).toBeInTheDocument();
  });

  it("renders neutral content without a tone", () => {
    render(<Badge>Draft</Badge>);
    expect(screen.getByText("Draft")).toBeInTheDocument();
  });
});

describe("StatusBadge", () => {
  it.each([
    ["open", "Open"],
    ["in-progress", "In Progress"],
    ["waiting", "Waiting"],
    ["resolved", "Resolved"],
  ] as const)("maps status %s to label %s", (status, label) => {
    render(<StatusBadge status={status} />);
    expect(screen.getByText(label)).toBeInTheDocument();
  });
});

describe("PriorityBadge", () => {
  it.each([
    ["low", "Low"],
    ["medium", "Medium"],
    ["high", "High"],
    ["urgent", "Urgent"],
  ] as const)("maps priority %s to label %s", (priority, label) => {
    render(<PriorityBadge priority={priority} />);
    expect(screen.getByText(label)).toBeInTheDocument();
  });
});
