import { ApiError, pageQuery, readApiData, readApiPage, readApiRaw, type PageQuery } from "@mothership/api/client";
import type { BrowserApi } from "@mothership/ui";
import { publishAccountChange } from "./account-events";

export { ApiError };
export type RequestApi = BrowserApi;

const pathnameOf = (path: string) => new URL(path, "https://console.invalid").pathname;
const changesAccount = (path: string, method: string) => method !== "GET" && (path.startsWith("/api/account-sessions/") ||
  ["/api/auth/sign-in/email", "/api/auth/sign-out", "/api/auth/change-password"].includes(path));

/** Better Auth owns its own status, credentials and error format. */
async function checkAuth(response: Response) {
  if (response.ok) return response;
  const body = await response.json().catch(() => null);
  // Keep a missing server explanation empty so the UI can translate the fallback at render time.
  const message = [body?.message, body?.error].find(value => typeof value === "string" && value.trim());
  throw new ApiError(response.status, message ?? "", typeof body?.code === "string" ? body.code : undefined);
}

function browserApi(accountId?: string): BrowserApi {
  async function raw(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    headers.set("X-Mothership-Session-Refresh", "1");
    if (accountId) headers.set("X-Mothership-Account", accountId);
    const method = (init.method ?? "GET").toUpperCase();
    const pathname = pathnameOf(path);
    const changing = changesAccount(pathname, method);
    async function send() {
      const response = await fetch(path, { ...init, method, headers, credentials: "same-origin" });
      if (!response.ok) return pathname.startsWith("/api/auth/") ? checkAuth(response) : readApiRaw(response);
      if (changing) publishAccountChange();
      return response;
    }
    // A late renewal response must settle its Set-Cookie before another tab changes identity.
    return typeof navigator !== "undefined" && navigator.locks
      ? navigator.locks.request("mothership-account-mutation", { mode: changing ? "exclusive" : "shared", signal: init.signal ?? undefined }, send)
      : send();
  }

  async function json<T>(path: string, method = "GET", data?: unknown, signal?: AbortSignal, extraHeaders?: HeadersInit): Promise<T> {
    const headers = new Headers(extraHeaders);
    const body = data instanceof FormData ? data : JSON.stringify(data);
    if (typeof body === "string") headers.set("Content-Type", "application/json");
    const response = await raw(path, { method, signal, headers, body });
    if (pathnameOf(path).startsWith("/api/auth/")) {
      return response.status === 204 ? null as T : response.json();
    }
    return readApiData<T>(response);
  }

  async function page<T>(path: string, query: PageQuery, signal?: AbortSignal) {
    return readApiPage<T>(await raw(`${path}?${pageQuery(query)}`, { signal }));
  }
  return Object.assign(json, { raw, page });
}

/** Uses the control-plane session for public login and invitation requests. */
export const request = browserApi();

/** Captures the actor for every JSON, multipart and binary request initiated by its mounted UI. */
export function forAccount(accountId: string): BrowserApi {
  return browserApi(accountId);
}
