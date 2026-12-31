import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { NavigationProvider } from "../../app/navigation";
import { ApiError } from "../../services/api";
import { portalService } from "../../services/portal";
import CustomerAccessScreen from "./CustomerAccessScreen";

vi.mock("../../services/portal", () => ({
  portalService: {
    exchangeSession: vi.fn(),
    getTicket: vi.fn(),
    listMessages: vi.fn(),
    createMessage: vi.fn(),
    logout: vi.fn(),
  },
}));

const exchangeSession = vi.mocked(portalService.exchangeSession);

function renderAt(url: string) {
  window.history.pushState({}, "", url);
  return render(
    <NavigationProvider>
      <CustomerAccessScreen />
    </NavigationProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  window.history.pushState({}, "", "/");
});

describe("CustomerAccessScreen", () => {
  it("exchanges the token and navigates to the ticket conversation", async () => {
    exchangeSession.mockResolvedValue({
      ticketId: "tick_42",
      sessionExpiresAt: "2026-12-10T00:00:00.000Z",
    });
    renderAt("/support/access?token=raw-token-123");

    await waitFor(() =>
      expect(exchangeSession).toHaveBeenCalledWith("raw-token-123")
    );
    await waitFor(() =>
      expect(window.location.pathname).toBe("/support/ticket/tick_42")
    );
  });

  it("shows an invalid-link error when the token is missing", async () => {
    renderAt("/support/access");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "missing its secure token"
    );
    expect(exchangeSession).not.toHaveBeenCalled();
  });

  it("shows a friendly error for an invalid or expired token", async () => {
    exchangeSession.mockRejectedValue(
      new ApiError(401, "CUSTOMER_ACCESS_LINK_INVALID", "Access link is invalid or expired.")
    );
    renderAt("/support/access?token=bad-token");

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /invalid or has expired/
    );
    expect(window.location.pathname).toBe("/support/access");
  });

  it("shows a generic error for unexpected failures", async () => {
    exchangeSession.mockRejectedValue(new Error("network down"));
    renderAt("/support/access?token=tok");
    expect(await screen.findByRole("alert")).toHaveTextContent("network down");
  });
});
