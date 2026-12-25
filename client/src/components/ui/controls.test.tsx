import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { Input, Select, Textarea } from "./controls";

describe("Input", () => {
  it("renders and accepts typed text", async () => {
    const user = userEvent.setup();
    render(<Input aria-label="Customer name" />);
    const input = screen.getByLabelText("Customer name");
    await user.type(input, "Ada");
    expect(input).toHaveValue("Ada");
  });

  it("forwards id and accessibility attributes", () => {
    render(
      <Input
        id="create-email"
        aria-invalid={true}
        aria-describedby="create-email-error"
      />
    );
    const input = document.getElementById("create-email");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAttribute("aria-describedby", "create-email-error");
  });

  it("supports disabled state", () => {
    render(<Input aria-label="Locked" disabled />);
    expect(screen.getByLabelText("Locked")).toBeDisabled();
  });

  it("forwards refs to the underlying input element", () => {
    const ref = createRef<HTMLInputElement>();
    render(<Input ref={ref} aria-label="Ref target" />);
    expect(ref.current).toBeInstanceOf(HTMLInputElement);
  });
});

describe("Textarea", () => {
  it("renders multiline content and forwards attributes", () => {
    const ref = createRef<HTMLTextAreaElement>();
    render(
      <Textarea
        ref={ref}
        id="create-notes"
        aria-label="Internal notes"
        maxLength={2000}
      />
    );
    const area = screen.getByLabelText("Internal notes");
    expect(area.tagName).toBe("TEXTAREA");
    expect(area).toHaveAttribute("maxLength", "2000");
    expect(ref.current).toBeInstanceOf(HTMLTextAreaElement);
  });
});

describe("Select", () => {
  it("renders options and forwards attributes", () => {
    const ref = createRef<HTMLSelectElement>();
    render(
      <Select ref={ref} aria-label="Priority" defaultValue="high">
        <option value="low">Low</option>
        <option value="high">High</option>
      </Select>
    );
    const select = screen.getByLabelText("Priority");
    expect(select.tagName).toBe("SELECT");
    expect(select).toHaveValue("high");
    expect(screen.getByRole("option", { name: "Low" })).toBeInTheDocument();
    expect(ref.current).toBeInstanceOf(HTMLSelectElement);
  });
});
