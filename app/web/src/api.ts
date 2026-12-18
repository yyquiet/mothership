import { ApiError, pageQuery, readApiReceipt, readApiPage, readApiRaw, type PageQuery } from "@mothership/api/client";
import type { BrowserApi } from "@mothership/ui";
import { publishAccountChange } from "./account-events";

export { ApiError };
export type RequestApi = BrowserApi;

const pathnameOf = (path: string) => new URL(path, "https://console.invalid").pathname;
const nativeRequestId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const changesAccount = (path: string, method: string) => method !== "GET" && (path.startsWith("/api/account-sessions/") ||
  ["/api/auth/sign-in/email", "/api/auth/sign-out", "/api/auth/change-password"].includes(path));

/** Better Auth owns its own status, credentials and error format. */
async function checkAuth(response: Response) {
  if (response.ok) return response;
  const json = /^application\/json(?:;|$)/i.test(response.headers.get("Content-Type") ?? "");
  const body = json ? await response.json().catch(() => null) : null;
  const { status } = response;
  const code: unknown = body?.code;
  // Platform prechecks use { error, code, params? }. Better Auth and OIDC own
  // their native payloads and must not be able to signal a console account change.
  const path = pathnameOf(response.url);
  const login = path === "/api/auth/sign-in/email";
  const sessionMutation = login || path === "/api/auth/change-password" || path === "/api/auth/sign-out";
  const sameOrigin = typeof location === "undefined" || (!!response.url && new URL(response.url).origin === location.origin);
  if (sameOrigin && !response.redirected && typeof body?.error === "string" && !("message" in body)) {
    if (status === 500 && code === "INTERNAL_ERROR" && (sessionMutation || path === "/api/auth/get-session")) {
      const trace = response.headers.get("X-Request-Id");
      throw new ApiError(status, "", code, trace && nativeRequestId.test(trace) ? trace : undefined);
    }
    if (sessionMutation) {
      if (status === 409 && code === "ACCOUNT_CHANGED") throw new ApiError(status, "", code);
      if (status === 401 && code === "UNAUTHENTICATED") throw new ApiError(status, "", code);
    }
    if (login && status === 409 && code === "ACCOUNT_BUSY") throw new ApiError(status, "", code);
    // Before structured limits the five-account guard was the only bare { error } login conflict.
    if (login && status === 409 && Object.keys(body).length === 1 && body.error.trim())
      throw new ApiError(status, "", "ACCOUNT_SESSION_LIMIT", undefined, { params: { limit: 5 } });
    if (login && status === 415 && code === "ACCOUNT_LOGIN_JSON_REQUIRED") throw new ApiError(status, "", code);
    if (login && status === 409 && code === "ACCOUNT_SESSION_LIMIT") {
      const limit = body.params?.limit;
      if (Number.isSafeInteger(limit) && limit > 0) throw new ApiError(status, "", code, undefined, { params: { limit } });
    }
  }
  if (login && status === 400 && code === "INVALID_EMAIL") throw new ApiError(status, "", "ACCOUNT_EMAIL_INVALID");
  if (login && status === 401 && (code === "INVALID_PASSWORD" || code === "INVALID_EMAIL_OR_PASSWORD"))
    throw new ApiError(status, "Invalid credentials", code);
  if (path === "/api/auth/change-password" && status === 400 &&
      (code === "INVALID_PASSWORD" || code === "PASSWORD_TOO_SHORT" || code === "PASSWORD_TOO_LONG" || code === "CREDENTIAL_ACCOUNT_NOT_FOUND"))
    throw new ApiError(status, "", code);
  // Native error descriptions can contain values from the request. Translate only known states.
  const fallback = status === 403 ? "PERMISSION_DENIED" : status === 429 ? "RATE_LIMITED"
    : status === 400 ? "INVALID_REQUEST" : status === 422 ? "VALIDATION_FAILED" : undefined;
  throw new ApiError(status, "", fallback);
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

  function sendBody(path: string, method = "GET", data?: unknown, signal?: AbortSignal, extraHeaders?: HeadersInit) {
    const headers = new Headers(extraHeaders);
    const body = data instanceof FormData ? data : JSON.stringify(data);
    if (typeof body === "string") headers.set("Content-Type", "application/json");
    return raw(path, { method, signal, headers, body });
  }

  async function receipt<T>(...args: Parameters<typeof sendBody>) {
    return readApiReceipt<T>(await sendBody(...args));
  }

  async function json<T>(path: string, ...args: [method?: string, data?: unknown, signal?: AbortSignal, headers?: HeadersInit]): Promise<T> {
    const response = await sendBody(path, ...args);
    if (pathnameOf(path).startsWith("/api/auth/")) {
      return response.status === 204 ? null as T : response.json();
    }
    return (await readApiReceipt<T>(response)).data;
  }

  async function page<T>(path: string, query: PageQuery, signal?: AbortSignal) {
    return readApiPage<T>(await raw(`${path}?${pageQuery(query)}`, { signal }));
  }
  return Object.assign(json, { raw, page, receipt });
}

/** Uses the control-plane session for public login and invitation requests. */
export const request = browserApi();

/** Captures the actor for every JSON, multipart and binary request initiated by its mounted UI. */
export function forAccount(accountId: string): BrowserApi {
  return browserApi(accountId);
}
