import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { CustomerListItem } from "../../types/customer";
import { TicketCustomerPicker, type TicketCustomerPickerProps } from "./TicketCustomerPicker";

const customerA: CustomerListItem = {
  customerId: "cust_a",
  name: "Ada Lovelace",
  email: "ada@example.com",
  phone: null,
  company: null,
  status: "ACTIVE",
  archivedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const customerB: CustomerListItem = {
  ...customerA,
  customerId: "cust_b",
  name: "Grace Hopper",
  email: "grace@example.com",
};

function renderPicker(overrides: Partial<TicketCustomerPickerProps> = {}) {
  const props: TicketCustomerPickerProps = {
    id: "ticket-customer",
    labelledBy: "customer-label",
    query: "",
    onQueryChange: vi.fn(),
    customers: [customerA, customerB],
    loading: false,
    error: null,
    onRetry: vi.fn(),
    selected: null,
    onSelect: vi.fn(),
    onClear: vi.fn(),
    required: true,
    ...overrides,
  };
  const utils = render(
    <>
      <span id="customer-label">Customer</span>
      <TicketCustomerPicker {...props} />
    </>
  );
  return { props, ...utils };
}

/** Stateful harness so selection/clear round-trips like the real form. */
function StatefulPicker() {
  const [selected, setSelected] = useState<CustomerListItem | null>(null);
  const [query, setQuery] = useState("");
  return (
    <>
      <span id="customer-label">Customer</span>
      <TicketCustomerPicker
        id="ticket-customer"
        labelledBy="customer-label"
        required
        query={query}
        onQueryChange={setQuery}
        customers={[customerA, customerB]}
        loading={false}
        error={null}
        onRetry={vi.fn()}
        selected={selected}
        onSelect={setSelected}
        onClear={() => setSelected(null)}
      />
    </>
  );
}

describe("TicketCustomerPicker", () => {
  it("exposes combobox semantics and opens the listbox on focus", () => {
    renderPicker();
    const input = screen.getByRole("combobox", { name: "Customer" });
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(input).toHaveAttribute("aria-required", "true");
    expect(input).toHaveAttribute("aria-controls", "ticket-customer-listbox");

    fireEvent.focus(input);
    expect(input).toHaveAttribute("aria-expanded", "true");
    const listbox = screen.getByRole("listbox", { name: "Matching customers" });
    expect(listbox).toHaveAttribute("id", "ticket-customer-listbox");
    expect(screen.getAllByRole("option")).toHaveLength(2);
  });

  it("supports ArrowDown/ArrowUp option navigation with roving tabindex", () => {
    renderPicker();
    const input = screen.getByRole("combobox");
    fireEvent.focus(input);

    const options = screen.getAllByRole("option");
    expect(options[0]).toHaveAttribute("aria-selected", "true");
    expect(options[0]).toHaveAttribute("tabindex", "0");
    expect(options[1]).toHaveAttribute("tabindex", "-1");

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(options[0]).toHaveFocus();

    fireEvent.keyDown(options[0], { key: "ArrowDown" });
    expect(options[1]).toHaveFocus();
    expect(options[1]).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(options[1], { key: "ArrowUp" });
    expect(options[0]).toHaveFocus();
  });

  it("selects the active option with Enter and calls onSelect", () => {
    const { props } = renderPicker();
    const input = screen.getByRole("combobox");
    fireEvent.focus(input);

    fireEvent.keyDown(input, { key: "ArrowDown" });
    const options = screen.getAllByRole("option");
    fireEvent.keyDown(options[0], { key: "ArrowDown" });
    expect(options[1]).toHaveFocus();
    fireEvent.keyDown(options[1], { key: "Enter" });

    expect(props.onSelect).toHaveBeenCalledWith(customerB);
  });

  it("closes on Escape from the input and keeps focus", () => {
    renderPicker();
    const input = screen.getByRole("combobox");
    fireEvent.focus(input);
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute("aria-expanded", "false");
  });

  it("Escape on an option closes the list and returns focus to the input", () => {
    renderPicker();
    const input = screen.getByRole("combobox");
    fireEvent.focus(input);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    const option = screen.getAllByRole("option")[0];
    expect(option).toHaveFocus();

    fireEvent.keyDown(option, { key: "Escape" });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(input).toHaveFocus();
  });

  it("still supports mouse selection", () => {
    const { props } = renderPicker();
    fireEvent.focus(screen.getByRole("combobox"));
    fireEvent.click(screen.getAllByRole("option")[1]);
    expect(props.onSelect).toHaveBeenCalledWith(customerB);
  });

  it("shows loading, empty and error states inside the listbox", () => {
    const { rerender } = renderPicker({ loading: true, customers: [] });
    fireEvent.focus(screen.getByRole("combobox"));
    expect(screen.getByText("Searching customers…")).toBeInTheDocument();

    rerender(
      <>
        <span id="customer-label">Customer</span>
        <TicketCustomerPicker
          id="ticket-customer"
          labelledBy="customer-label"
          query=""
          onQueryChange={vi.fn()}
          customers={[]}
          loading={false}
          error={null}
          onRetry={vi.fn()}
          selected={null}
          onSelect={vi.fn()}
          onClear={vi.fn()}
        />
      </>
    );
    expect(screen.getByText("No customers found.")).toBeInTheDocument();
  });

  it("shows the error message and Retry triggers onRetry", () => {
    const onRetry = vi.fn();
    renderPicker({ loading: false, error: "Search failed", customers: [], onRetry });
    fireEvent.focus(screen.getByRole("combobox"));
    expect(screen.getByText("Search failed")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("moves focus to Change after selection and back to the input after clearing", () => {
    render(<StatefulPicker />);
    const input = screen.getByRole("combobox", { name: "Customer" });
    fireEvent.focus(input);
    fireEvent.click(screen.getAllByRole("option")[0]);

    expect(screen.getByText("Ada Lovelace")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Change" })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "Clear selected customer" }));
    expect(screen.getByRole("combobox", { name: "Customer" })).toHaveFocus();
  });

  it("returns to the search view via Change with the listbox open", () => {
    render(<StatefulPicker />);
    fireEvent.focus(screen.getByRole("combobox", { name: "Customer" }));
    fireEvent.click(screen.getAllByRole("option")[0]);
    expect(screen.getByRole("button", { name: "Change" })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    const input = screen.getByRole("combobox", { name: "Customer" });
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByRole("option")).toHaveLength(2);
  });

  it("names the selected summary group via aria-labelledby", () => {
    renderPicker({ selected: customerA });
    expect(screen.getByRole("group", { name: "Customer" })).toBeInTheDocument();
    expect(screen.getByText("Ada Lovelace")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Change" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear selected customer" })).toBeInTheDocument();
  });
});
