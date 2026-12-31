import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NavigationProvider } from "../../app/navigation";
import { ApiError } from "../../services/api";
import { publicService } from "../../services/public";
import TicketSubmitScreen from "./TicketSubmitScreen";

vi.mock("../../services/public", () => ({
  publicService: {
    submitTicket: vi.fn(),
  },
}));

const submitTicket = vi.mocked(publicService.submitTicket);

const CREATED = {
  ticket: {
    reference: "RX-00420",
    subject: "Cannot log in",
    category: "TECHNICAL" as const,
    status: "OPEN" as const,
    createdAt: "2026-12-31T00:00:00.000Z",
    updatedAt: "2026-12-31T00:00:00.000Z",
  },
  access: {
    url: "http://localhost:5173/support/access?token=raw-secret-token",
    expiresAt: "2027-01-30T00:00:00.000Z",
  },
};

function renderScreen(slug = "acme-support") {
  return render(
    <NavigationProvider>
      <TicketSubmitScreen params={{ businessSlug: slug }} />
    </NavigationProvider>
  );
}

async function fillValidForm(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("Full name"), "Sarah Johnson");
  await user.type(screen.getByLabelText("Email address"), "sarah@example.com");
  await user.type(screen.getByLabelText("Subject"), "Cannot log in");
  await user.type(
    screen.getByLabelText("Issue description"),
    "The login page loops forever."
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  window.history.pushState({}, "", "/");
});

describe("TicketSubmitScreen", () => {
  it("renders the form with branding derived from the business slug", () => {
    renderScreen("acme-support");
    expect(
      screen.getByRole("heading", { name: "Submit a support request" })
    ).toBeInTheDocument();
    expect(screen.getAllByText("Acme Support").length).toBeGreaterThan(0);
    expect(screen.getByLabelText("Full name")).toBeInTheDocument();
    expect(screen.getByLabelText("Email address")).toBeInTheDocument();
    expect(screen.getByLabelText("Subject")).toBeInTheDocument();
    expect(screen.getByLabelText("Issue description")).toBeInTheDocument();
  });

  it("shows client-side validation errors and never calls the API", async () => {
    const user = userEvent.setup();
    renderScreen();
    await user.click(screen.getByRole("button", { name: "Submit request" }));

    expect(await screen.findByText("Name is required.")).toBeInTheDocument();
    expect(screen.getByText("Email address is required.")).toBeInTheDocument();
    expect(screen.getByText("Subject is required.")).toBeInTheDocument();
    expect(screen.getByText("Description is required.")).toBeInTheDocument();
    expect(submitTicket).not.toHaveBeenCalled();
  });

  it("submits the real payload and shows the one-time access URL", async () => {
    submitTicket.mockResolvedValue(CREATED);
    const user = userEvent.setup();
    renderScreen("acme-support");
    await fillValidForm(user);
    await user.selectOptions(screen.getByLabelText(/Category/), "TECHNICAL");
    await user.click(screen.getByRole("button", { name: "Submit request" }));

    await waitFor(() => expect(submitTicket).toHaveBeenCalledTimes(1));
    const [slug, input, key] = submitTicket.mock.calls[0];
    expect(slug).toBe("acme-support");
    expect(input).toEqual({
      name: "Sarah Johnson",
      email: "sarah@example.com",
      subject: "Cannot log in",
      description: "The login page loops forever.",
      category: "TECHNICAL",
    });
    expect(key).toMatch(/^[A-Za-z0-9_-]{16,128}$/);

    expect(
      await screen.findByText(/Request received — Reference RX-00420/)
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Copy tracking link" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Open secure link" })
    ).toBeInTheDocument();
    // The form is replaced — no second submission is possible.
    expect(screen.queryByLabelText("Full name")).not.toBeInTheDocument();
  });

  it("navigates through the secure access exchange when opening the link", async () => {
    submitTicket.mockResolvedValue(CREATED);
    const user = userEvent.setup();
    renderScreen();
    await fillValidForm(user);
    await user.click(screen.getByRole("button", { name: "Submit request" }));

    await user.click(
      await screen.findByRole("button", { name: "Open secure link" })
    );
    await waitFor(() =>
      expect(window.location.pathname).toBe("/support/access")
    );
    expect(window.location.search).toBe("?token=raw-secret-token");
  });

  it("reuses the same idempotency key for an identical retry", async () => {
    submitTicket
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce(CREATED);
    const user = userEvent.setup();
    renderScreen();
    await fillValidForm(user);

    await user.click(screen.getByRole("button", { name: "Submit request" }));
    expect(
      await screen.findByText(/couldn't reach the support portal/i)
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Submit request" }));

    await waitFor(() => expect(submitTicket).toHaveBeenCalledTimes(2));
    expect(submitTicket.mock.calls[0][2]).toBe(submitTicket.mock.calls[1][2]);
    expect(
      await screen.findByText(/Request received — Reference RX-00420/)
    ).toBeInTheDocument();
  });

  it("reuses the original key when the user reverts to an earlier payload", async () => {
    // A → uncertain failure → edit to B → B fails → revert to A → submit.
    // (A fully successful B would unmount the form, so B must also end in
    // an uncertain failure for a third submit to be reachable.)
    submitTicket
      .mockRejectedValueOnce(new Error("network down")) // A attempt 1
      .mockRejectedValueOnce(new Error("network down")) // B attempt
      .mockResolvedValueOnce(CREATED); // reverted A attempt 2
    const user = userEvent.setup();
    renderScreen();
    await fillValidForm(user);
    const subjectA = "Cannot log in";

    // Submit A (payload signature S_A) — response lost.
    await user.click(screen.getByRole("button", { name: "Submit request" }));
    await screen.findByText(/couldn't reach the support portal/i);

    // Edit to payload B and submit — also fails.
    await user.type(screen.getByLabelText("Subject"), " — updated");
    await user.click(screen.getByRole("button", { name: "Submit request" }));
    await screen.findByText(/couldn't reach the support portal/i);

    // Revert to the exact original payload A and submit again.
    const subjectField = screen.getByLabelText("Subject");
    await user.clear(subjectField);
    await user.type(subjectField, subjectA);
    await user.click(screen.getByRole("button", { name: "Submit request" }));

    await waitFor(() => expect(submitTicket).toHaveBeenCalledTimes(3));
    const keyA1 = submitTicket.mock.calls[0][2];
    const keyB = submitTicket.mock.calls[1][2];
    const keyA2 = submitTicket.mock.calls[2][2];
    // Reverted A reuses its ORIGINAL key; B has its own distinct key.
    expect(keyA2).toBe(keyA1);
    expect(keyB).not.toBe(keyA1);
    // Payloads: calls 0 and 2 are identical A, call 1 is B.
    expect(submitTicket.mock.calls[0][1]).toEqual(submitTicket.mock.calls[2][1]);
    expect(submitTicket.mock.calls[1][1]).not.toEqual(submitTicket.mock.calls[0][1]);
    expect(
      await screen.findByText(/Request received — Reference RX-00420/)
    ).toBeInTheDocument();
  });

  it("mints a new idempotency key when the payload changes", async () => {
    submitTicket
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce(CREATED);
    const user = userEvent.setup();
    renderScreen();
    await fillValidForm(user);

    await user.click(screen.getByRole("button", { name: "Submit request" }));
    await screen.findByText(/couldn't reach the support portal/i);

    await user.type(screen.getByLabelText("Subject"), " — updated");
    await user.click(screen.getByRole("button", { name: "Submit request" }));

    await waitFor(() => expect(submitTicket).toHaveBeenCalledTimes(2));
    expect(submitTicket.mock.calls[0][2]).not.toBe(submitTicket.mock.calls[1][2]);
  });

  it("shows the server error message on API failure", async () => {
    submitTicket.mockRejectedValue(
      new ApiError(400, "VALIDATION_ERROR", "Enter a valid email address.")
    );
    const user = userEvent.setup();
    renderScreen();
    await fillValidForm(user);
    await user.click(screen.getByRole("button", { name: "Submit request" }));

    expect(
      await screen.findByText("Enter a valid email address.")
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Full name")).toBeInTheDocument();
  });

  it("shows a friendly rate-limit message on 429", async () => {
    submitTicket.mockRejectedValue(
      new ApiError(429, "RATE_LIMITED", "Too many requests.")
    );
    const user = userEvent.setup();
    renderScreen();
    await fillValidForm(user);
    await user.click(screen.getByRole("button", { name: "Submit request" }));

    expect(
      await screen.findByText(/Too many submissions from this network/)
    ).toBeInTheDocument();
  });

  it("handles the idempotent 200 duplicate response without an access URL", async () => {
    submitTicket.mockResolvedValue({
      duplicate: true,
      message: "This submission has already been processed.",
    });
    const user = userEvent.setup();
    renderScreen();
    await fillValidForm(user);
    await user.click(screen.getByRole("button", { name: "Submit request" }));

    expect(
      await screen.findByText("Request already received")
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Copy tracking link" })
    ).not.toBeInTheDocument();
  });
});
