import type { BrowserApi } from "@mothership/ui";
import { publishAccountChange } from "./account-events";

/** Preserves an HTTP failure's status and optional upstream error code for UI feedback. */
export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) { super(message); }
}

const changesAccount = (path: string, method: string) => method !== "GET" && (path.startsWith("/api/account-sessions/") ||
  ["/api/auth/sign-in/email", "/api/auth/sign-out", "/api/auth/change-password"].includes(path));

async function rawRequest(path: string, init: RequestInit = {}, accountId?: string): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("X-Mothership-Session-Refresh", "1");
  if (accountId) headers.set("X-Mothership-Account", accountId);
  const method = (init.method ?? "GET").toUpperCase();
  const changing = changesAccount(path, method);
  async function send() {
    const response = await fetch(path, { ...init, method, headers, credentials: "same-origin" });
    if (!response.ok) {
      const body = await response.clone().json().catch(() => null);
      throw new ApiError(response.status, typeof body?.error === "string" ? body.error : typeof body?.message === "string" ? body.message : `请求失败 (${response.status})`,
        typeof body?.code === "string" ? body.code : undefined);
    }
    if (changing) publishAccountChange();
    return response;
  }
  // A late renewal response must settle its Set-Cookie before another tab changes identity.
  return typeof navigator !== "undefined" && navigator.locks
    ? navigator.locks.request("mothership-account-mutation", { mode: changing ? "exclusive" : "shared" }, send) : send();
}

async function jsonRequest<T>(path: string, method = "GET", data?: unknown, signal?: AbortSignal, accountId?: string): Promise<T> {
  const response = await rawRequest(path, { method, signal,
    ...(data === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }),
  }, accountId);
  return (response.status === 204 ? null : await response.json().catch(() => null)) as T;
}

/** Uses the control-plane session for public login and invitation requests. */
export const request: BrowserApi = Object.assign(jsonRequest, { raw: (path: string, init?: RequestInit) => rawRequest(path, init) });
export type RequestApi = BrowserApi;

/** Captures the actor for every JSON, multipart and binary request initiated by its mounted UI. */
export function forAccount(accountId: string): BrowserApi {
  return Object.assign(<T>(path: string, method = "GET", data?: unknown, signal?: AbortSignal) => jsonRequest<T>(path, method, data, signal, accountId),
    { raw: (path: string, init?: RequestInit) => rawRequest(path, init, accountId) });
}
