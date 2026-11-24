/** Preserves an HTTP failure's status and optional upstream error code for UI feedback. */
export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) { super(message); }
}

/** Uses the control plane session on the console origin. */
export async function request<T>(path: string, method = "GET", data?: unknown): Promise<T> {
  const response = await fetch(path, {
    method, credentials: "same-origin",
    ...(data === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }),
  });
  const body = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(response.status, typeof body?.error === "string" ? body.error : body?.message ?? `请求失败 (${response.status})`, body?.code);
  return body as T;
}
export type RequestApi = typeof request;
