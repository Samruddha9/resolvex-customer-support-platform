const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? "";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string
  ) {
    super(message);
    this.name = "ApiError";
  }
}

interface ApiFetchOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  /** Extra request headers (e.g. Idempotency-Key); merged after defaults. */
  headers?: Record<string, string>;
}

/**
 * Typed fetch wrapper for the ResolveX API.
 * Sends cookies cross-origin (credentials: "include") and normalizes
 * the backend { error: { code, message } } envelope into ApiError.
 */
export async function apiFetch<T = unknown>(
  path: string,
  options: ApiFetchOptions = {}
): Promise<T> {
  const hasBody = options.body !== undefined;
  const headers: Record<string, string> = { ...options.headers };
  if (hasBody) headers["Content-Type"] = "application/json";
  const res = await fetch(`${API_BASE_URL}${path}`, {
    method: options.method ?? (hasBody ? "POST" : "GET"),
    credentials: "include",
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    body: hasBody ? JSON.stringify(options.body) : undefined,
  });

  if (res.status === 204) {
    return undefined as T;
  }

  const data: unknown = await res.json().catch(() => null);

  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(
      res.status,
      err?.code ?? "UNKNOWN_ERROR",
      err?.message ?? `Request failed with status ${res.status}`
    );
  }

  return data as T;
}
