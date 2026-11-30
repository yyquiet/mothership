/** Preserves an HTTP failure's status and optional upstream error code for UI feedback. */
export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) { super(message); }
}

/** Uses the control plane session on the console origin. */
export async function request<T>(path: string, method = "GET", data?: unknown, signal?: AbortSignal, accountId?: string): Promise<T> {
  const headers = new Headers();
  if (data !== undefined) headers.set("Content-Type", "application/json");
  if (accountId) headers.set("X-Mothership-Account", accountId);
  const response = await fetch(path, {
    method, signal, headers, credentials: "same-origin",
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
  const body = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(response.status, typeof body?.error === "string" ? body.error : typeof body?.message === "string" ? body.message : `请求失败 (${response.status})`, typeof body?.code === "string" ? body.code : undefined);
  if (method !== "GET" && (path.startsWith("/api/account-sessions/") ||
    ["/api/auth/sign-in/email", "/api/auth/sign-out", "/api/auth/change-password"].includes(path))) publishAccountChange();
  return body as T;
}
export type RequestApi = typeof request;
import { publishAccountChange } from "./account-events";


/** Captures the actor whose UI initiated a request, even if another tab subsequently changes its Cookie. */
export function forAccount(accountId: string): RequestApi {
  return <T>(path: string, method = "GET", data?: unknown, signal?: AbortSignal) => request<T>(path, method, data, signal, accountId);
}
