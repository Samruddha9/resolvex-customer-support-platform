import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import {
  attachmentsService,
  downloadAttachment,
  newIdempotencyKey,
  uploadAttachment,
} from "./attachments";

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

afterEach(() => {
  fetchMock.mockReset();
});

describe("attachmentsService", () => {
  it("listStaff hits the staff metadata endpoint", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { attachments: [] }));
    await attachmentsService.listStaff("tick_1");
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/tickets/tick_1/attachments"),
      expect.objectContaining({ credentials: "include" })
    );
  });

  it("listPortal hits the portal metadata endpoint", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { attachments: [] }));
    await attachmentsService.listPortal("tick_1");
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/portal/tickets/tick_1/attachments"),
      expect.anything()
    );
  });

  it("deleteStaff issues DELETE on the attachment resource", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { deleted: true }));
    await attachmentsService.deleteStaff("tick_1", "att_9");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain("/tickets/tick_1/attachments/att_9");
    expect(init.method).toBe("DELETE");
  });
});

describe("uploadAttachment — 6D.4 transport", () => {
  it("sends multipart with field 'files' and Idempotency-Key header", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(201, {
        attachments: [
          {
            id: "att_1",
            filename: "a.png",
            mimeType: "image/png",
            sizeBytes: 3,
            scanStatus: "PENDING",
            storageStatus: "QUARANTINED",
            downloadAvailable: false,
            createdAt: "2026-12-01T10:00:00.000Z",
          },
        ],
        parent: { type: "MESSAGE", id: "msg_1", ticketId: "tick_1" },
        idempotency: { replayed: false },
      })
    );
    const f = new File([new Uint8Array(3)], "a.png", { type: "image/png" });
    const res = await uploadAttachment("/tickets/t1/messages/m1/attachments", f, "key-1234567890abcdef");

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain("/tickets/t1/messages/m1/attachments");
    expect(init.method).toBe("POST");
    expect(init.headers["Idempotency-Key"]).toBe("key-1234567890abcdef");
    expect(init.body).toBeInstanceOf(FormData);
    const parts = [...(init.body as FormData).keys()];
    expect(parts).toEqual(["files"]);
    expect(res.attachments[0].id).toBe("att_1");
    expect(res.idempotency.replayed).toBe(false);
  });

  it("rejects malformed idempotency keys client-side (never sent)", async () => {
    await expect(
      uploadAttachment("/x", new File([new Uint8Array(1)], "a"), "short")
    ).rejects.toMatchObject({ code: "ATTACHMENT_IDEMPOTENCY_KEY_INVALID" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("normalizes error envelope and surfaces Retry-After seconds", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        409,
        { error: { code: "ATTACHMENT_UPLOAD_IN_PROGRESS", message: "in progress" } },
        { "Retry-After": "7" }
      )
    );
    const err = await uploadAttachment(
      "/x",
      new File([new Uint8Array(1)], "a"),
      "key-1234567890abcdef"
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(409);
    expect((err as ApiError).code).toBe("ATTACHMENT_UPLOAD_IN_PROGRESS");
    expect((err as ApiError & { retryAfterSeconds?: number }).retryAfterSeconds).toBe(7);
  });
});

describe("downloadAttachment — 6D.6 §11", () => {
  it("fetches blob and triggers download with the DTO filename", async () => {
    // jsdom's Response lacks a working blob(); stub the minimal surface used.
    fetchMock.mockResolvedValue({
      ok: true,
      blob: async () => new Blob([new Uint8Array([1, 2, 3])]),
    } as unknown as Response);
    const createObjectURL = vi.fn(() => "blob:mock");
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, "revokeObjectURL", { value: revokeObjectURL, configurable: true });

    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const appendSpy = vi.spyOn(document.body, "appendChild");
    await downloadAttachment("/tickets/t1/attachments", "att_1", "report final.pdf");

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/tickets/t1/attachments/att_1/download"),
      expect.objectContaining({ credentials: "include" })
    );
    expect(click).toHaveBeenCalled();
    const anchor = appendSpy.mock.calls[0][0] as HTMLAnchorElement;
    expect(anchor.download).toBe("report final.pdf");
    click.mockRestore();
    appendSpy.mockRestore();
    // @ts-expect-error cleanup of test-only statics
    delete URL.createObjectURL;
    // @ts-expect-error cleanup of test-only statics
    delete URL.revokeObjectURL;
  });

  it("maps JSON error envelopes to ApiError", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(410, { error: { code: "ATTACHMENT_UNAVAILABLE", message: "gone" } })
    );
    await expect(
      downloadAttachment("/x", "att_1", "f.txt")
    ).rejects.toMatchObject({ status: 410, code: "ATTACHMENT_UNAVAILABLE" });
  });
});

describe("newIdempotencyKey", () => {
  it("produces a server-valid key (16–128 [A-Za-z0-9_-])", () => {
    const key = newIdempotencyKey();
    expect(/^[A-Za-z0-9_-]{16,128}$/.test(key)).toBe(true);
  });
});
