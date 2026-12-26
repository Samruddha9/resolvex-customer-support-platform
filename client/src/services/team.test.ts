import { afterEach, describe, expect, it, vi } from "vitest";
import { teamService } from "./team";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("teamService.listAgents", () => {
  it("requests GET /team/agents", async () => {
    const payload = {
      agents: [
        { membershipId: "m1", userId: "u1", name: "Ada", email: "ada@example.com" },
      ],
    };
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => payload,
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await teamService.listAgents();

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/team\/agents$/);
    expect(init.method).toBe("GET");
    expect(result).toEqual(payload);
  });
});
