import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../services/api";
import { useStagedUploads, type UploadFn } from "./useStagedUploads";

function file(name = "a.png", size = 100): File {
  return new File([new Uint8Array(size)], name, { type: "image/png" });
}

const okUpload: UploadFn = vi.fn(async () => ({
  attachments: [
    {
      id: "att_1",
      filename: "a.png",
      mimeType: "image/png",
      sizeBytes: 100,
      scanStatus: "PENDING" as const,
      storageStatus: "QUARANTINED" as const,
      downloadAvailable: false,
      createdAt: "2026-12-01T10:00:00.000Z",
    },
  ],
  idempotency: { replayed: false },
}));

describe("useStagedUploads — v0.2 §8/OI-1..OI-3", () => {
  it("stages files with one idempotency key each", () => {
    const { result } = renderHook(() => useStagedUploads());
    act(() => result.current.stageFiles([file("a.png"), file("b.png")]));
    expect(result.current.items).toHaveLength(2);
    const keys = result.current.items.map((i) => i.idempotencyKey);
    expect(new Set(keys).size).toBe(2);
    expect(result.current.items.every((i) => i.status === "queued")).toBe(true);
  });

  it("uploads sequentially, one request per file, preserving keys", async () => {
    const upload = vi.fn(okUpload);
    const { result } = renderHook(() => useStagedUploads());
    act(() => result.current.stageFiles([file("a.png"), file("b.png")]));
    const keys = result.current.items.map((i) => i.idempotencyKey);

    await act(async () => {
      await result.current.uploadAll(upload);
    });

    expect(upload).toHaveBeenCalledTimes(2);
    expect(upload.mock.calls[0][1]).toBe(keys[0]);
    expect(upload.mock.calls[1][1]).toBe(keys[1]);
    expect(result.current.items.every((i) => i.status === "done")).toBe(true);
  });

  it("OI-3: retry after FAILED reuses the SAME idempotency key", async () => {
    let calls = 0;
    const flaky: UploadFn = vi.fn(async (_f, key) => {
      calls += 1;
      if (calls === 1) throw new ApiError(500, "X", "boom");
      return okUpload(_f, key);
    });
    const { result } = renderHook(() => useStagedUploads());
    act(() => result.current.stageFiles([file()]));
    const key = result.current.items[0].idempotencyKey;

    await act(async () => {
      await result.current.uploadAll(flaky);
    });
    expect(result.current.items[0].status).toBe("failed");

    await act(async () => {
      await result.current.retryItem(result.current.items[0].id, flaky);
    });
    expect(flaky).toHaveBeenLastCalledWith(expect.any(File), key);
    expect(result.current.items[0].status).toBe("done");
  });

  it("409 ATTACHMENT_UPLOAD_IN_PROGRESS backs off on the same key", async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const contended = vi.fn(async (_f: File, key: string) => {
        calls += 1;
        if (calls === 1) {
          const err = new ApiError(409, "ATTACHMENT_UPLOAD_IN_PROGRESS", "in progress");
          (err as ApiError & { retryAfterSeconds?: number }).retryAfterSeconds = 1;
          throw err;
        }
        return okUpload(_f, key);
      });
      const { result } = renderHook(() => useStagedUploads());
      act(() => result.current.stageFiles([file()]));
      const key = result.current.items[0].idempotencyKey;

      act(() => {
        void result.current.uploadAll(contended);
      });
      // Flush microtasks: first attempt rejects 409 → status "waiting".
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(result.current.items[0].status).toBe("waiting");

      // Advance past the Retry-After backoff → second attempt, same key.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1100);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(contended).toHaveBeenCalledTimes(2);
      expect(contended.mock.calls[0][1]).toBe(key);
      expect(contended.mock.calls[1][1]).toBe(key);
      expect(result.current.items[0].status).toBe("done");
    } finally {
      vi.useRealTimers();
    }
  });

  it("onlyIds scopes a batch — earlier failed items are not swept into a new reply", async () => {
    const upload = vi.fn(okUpload);
    const { result } = renderHook(() => useStagedUploads());
    act(() => result.current.stageFiles([file("old.png")]));
    const oldId = result.current.items[0].id;

    // First batch fails permanently.
    const failing: UploadFn = vi.fn(async () => {
      throw new ApiError(400, "ATTACHMENT_INVALID_FILE", "bad");
    });
    await act(async () => {
      await result.current.uploadAll(failing, new Set([oldId]));
    });
    expect(result.current.items[0].status).toBe("failed");

    // New reply stages a second file; only the new id uploads.
    act(() => result.current.stageFiles([file("new.png")]));
    const newId = result.current.items[1].id;
    upload.mockClear();
    await act(async () => {
      await result.current.uploadAll(upload, new Set([newId]));
    });
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0][0].name).toBe("new.png");
    expect(result.current.items[0].status).toBe("failed"); // untouched
    expect(result.current.items[1].status).toBe("done");
  });

  it("isUploading is false for queued items, true only in-flight (B-1)", async () => {
    const resolvers: Array<() => void> = [];
    const slow = vi.fn(
      (): ReturnType<UploadFn> =>
        new Promise((resolve) => {
          resolvers.push(() =>
            resolve({ attachments: [], idempotency: { replayed: false } })
          );
        })
    );
    const { result } = renderHook(() => useStagedUploads());
    act(() => result.current.stageFiles([file("a.png"), file("b.png")]));

    // Queued items must NOT count as uploading — picker stays enabled.
    expect(result.current.isUploading).toBe(false);
    expect(result.current.hasUnfinished).toBe(true);

    let pending: Promise<void> | null = null;
    act(() => {
      pending = result.current.uploadAll(slow);
    });
    await waitFor(() => expect(result.current.isUploading).toBe(true));

    // Sequential batch: resolve each in-flight attempt in turn.
    await act(async () => {
      resolvers.shift()?.();
      await Promise.resolve();
    });
    await waitFor(() => expect(resolvers.length).toBe(1));
    await act(async () => {
      resolvers.shift()?.();
      await pending;
    });
    await waitFor(() => expect(result.current.isUploading).toBe(false));
    expect(result.current.items.every((i) => i.status === "done")).toBe(true);
  });

  it("removeStaged drops queued/failed rows but never in-flight ones", async () => {
    const resolvers: Array<() => void> = [];
    const slow = vi.fn(
      (): ReturnType<UploadFn> =>
        new Promise((resolve) => {
          resolvers.push(() =>
            resolve({ attachments: [], idempotency: { replayed: false } })
          );
        })
    );
    const { result } = renderHook(() => useStagedUploads());
    act(() => result.current.stageFiles([file("a.png"), file("b.png")]));
    const [a, b] = result.current.items.map((i) => i.id);

    let pending: Promise<void> | null = null;
    act(() => {
      pending = result.current.uploadAll(slow);
    });
    await waitFor(() => expect(result.current.items[0].status).toBe("uploading"));

    act(() => result.current.removeStaged(a)); // in-flight → kept
    act(() => result.current.removeStaged(b)); // queued → removed
    expect(result.current.items.map((i) => i.id)).toEqual([a]);

    await act(async () => {
      resolvers.shift()?.(); // finish a → b's attempt begins (snapshot)
      await Promise.resolve();
    });
    await waitFor(() => expect(resolvers.length).toBe(1));
    await act(async () => {
      resolvers.shift()?.();
      await pending;
    });
  });
});
