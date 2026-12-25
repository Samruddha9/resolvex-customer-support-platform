import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EmptyState, ErrorState, LoadingState } from "./Feedback";

describe("EmptyState", () => {
  it("renders title and message", () => {
    render(<EmptyState title="No customers yet" message="Customers you add will appear here." />);
    expect(screen.getByText("No customers yet")).toBeInTheDocument();
    expect(screen.getByText("Customers you add will appear here.")).toBeInTheDocument();
  });
});

describe("LoadingState", () => {
  it("exposes status semantics with its label", () => {
    render(<LoadingState label="Loading customers…" />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading customers…");
  });
});

describe("ErrorState", () => {
  it("exposes alert semantics and message", () => {
    render(<ErrorState message="We couldn't load customers. Please try again." />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We couldn't load customers. Please try again."
    );
  });

  it("invokes onRetry when the retry button is clicked", async () => {
    const onRetry = vi.fn();
    const user = userEvent.setup();
    render(<ErrorState message="Failed" onRetry={onRetry} />);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("omits the retry button when onRetry is not provided", () => {
    render(<ErrorState message="Failed" />);
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });
});
