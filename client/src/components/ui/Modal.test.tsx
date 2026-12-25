import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Modal } from "./Modal";

describe("Modal", () => {
  it("renders nothing when closed", () => {
    render(
      <Modal open={false} onClose={() => {}} title="Closed dialog">
        <p>Hidden content</p>
      </Modal>
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByText("Hidden content")).not.toBeInTheDocument();
  });

  it("exposes dialog semantics when open", () => {
    render(
      <Modal open onClose={() => {}} title="Archive customer">
        <p>Are you sure?</p>
      </Modal>
    );
    const dialog = screen.getByRole("dialog", { name: "Archive customer" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(screen.getByRole("heading", { name: "Archive customer" })).toBeInTheDocument();
    expect(screen.getByText("Are you sure?")).toBeInTheDocument();
  });

  it("calls onClose when Escape is pressed", async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(
      <Modal open onClose={onClose} title="Closable">
        <p>Body</p>
      </Modal>
    );
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("calls onClose when the overlay backdrop is clicked", async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    const { baseElement } = render(
      <Modal open onClose={onClose} title="Backdrop">
        <p>Body</p>
      </Modal>
    );
    // The backdrop is the aria-hidden overlay div behind the dialog panel.
    const overlay = baseElement.querySelector(".bg-primary-navy\\/50");
    expect(overlay).not.toBeNull();
    await user.click(overlay as Element);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does not call onClose when dialog content is clicked", async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(
      <Modal open onClose={onClose} title="Content click">
        <p>Inner content</p>
      </Modal>
    );
    await user.click(screen.getByText("Inner content"));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("calls onClose via the close button", async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(
      <Modal open onClose={onClose} title="With close">
        <p>Body</p>
      </Modal>
    );
    await user.click(screen.getByRole("button", { name: "Close dialog" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("Modal focus management", () => {
  it("moves focus to the first focusable element when opened", () => {
    render(
      <Modal open onClose={() => {}} title="Focused">
        <p>Body</p>
        <button>Action</button>
      </Modal>
    );
    // The header close button precedes content and footer in DOM order.
    expect(screen.getByRole("button", { name: "Close dialog" })).toHaveFocus();
  });

  it("does not move focus while closed", () => {
    render(
      <div>
        <button>Outside</button>
        <Modal open={false} onClose={() => {}} title="Closed">
          <p>Body</p>
        </Modal>
      </div>
    );
    const outside = screen.getByRole("button", { name: "Outside" });
    outside.focus();
    expect(outside).toHaveFocus();
  });

  it("wraps Tab from the last focusable element to the first", async () => {
    const user = userEvent.setup();
    render(
      <Modal
        open
        onClose={() => {}}
        title="Trap"
        footer={
          <>
            <button>Cancel</button>
            <button>Confirm</button>
          </>
        }
      >
        <p>Body</p>
      </Modal>
    );
    const first = screen.getByRole("button", { name: "Close dialog" });
    const last = screen.getByRole("button", { name: "Confirm" });
    last.focus();
    await user.tab();
    expect(first).toHaveFocus();
  });

  it("wraps Shift+Tab from the first focusable element to the last", async () => {
    const user = userEvent.setup();
    render(
      <Modal
        open
        onClose={() => {}}
        title="Trap"
        footer={
          <>
            <button>Cancel</button>
            <button>Confirm</button>
          </>
        }
      >
        <p>Body</p>
      </Modal>
    );
    const first = screen.getByRole("button", { name: "Close dialog" });
    const last = screen.getByRole("button", { name: "Confirm" });
    first.focus();
    await user.tab({ shift: true });
    expect(last).toHaveFocus();
  });

  it("skips disabled and hidden elements in the tab order", async () => {
    const user = userEvent.setup();
    render(
      <Modal open onClose={() => {}} title="Skip">
        <button disabled>Disabled action</button>
        <button hidden>Hidden action</button>
        <button>Visible action</button>
      </Modal>
    );
    const first = screen.getByRole("button", { name: "Close dialog" });
    const visible = screen.getByRole("button", { name: "Visible action" });
    first.focus();
    await user.tab();
    expect(visible).toHaveFocus();
  });

  it("restores focus to the trigger after the modal closes", () => {
    const { rerender } = render(
      <div>
        <button>Trigger</button>
        <Modal open={false} onClose={() => {}} title="Restore">
          <p>Body</p>
        </Modal>
      </div>
    );
    const trigger = screen.getByRole("button", { name: "Trigger" });
    trigger.focus();
    rerender(
      <div>
        <button>Trigger</button>
        <Modal open onClose={() => {}} title="Restore">
          <p>Body</p>
        </Modal>
      </div>
    );
    expect(screen.getByRole("button", { name: "Close dialog" })).toHaveFocus();
    rerender(
      <div>
        <button>Trigger</button>
        <Modal open={false} onClose={() => {}} title="Restore">
          <p>Body</p>
        </Modal>
      </div>
    );
    expect(trigger).toHaveFocus();
  });

  it("restores focus to the trigger when the modal unmounts", () => {
    function Harness({ showModal }: { showModal: boolean }) {
      return (
        <div>
          <button>Trigger</button>
          {showModal && (
            <Modal open onClose={() => {}} title="Unmount">
              <p>Body</p>
            </Modal>
          )}
        </div>
      );
    }
    const { rerender } = render(<Harness showModal={false} />);
    const trigger = screen.getByRole("button", { name: "Trigger" });
    trigger.focus();
    rerender(<Harness showModal={true} />);
    expect(screen.getByRole("button", { name: "Close dialog" })).toHaveFocus();
    rerender(<Harness showModal={false} />);
    expect(trigger).toHaveFocus();
  });
});
