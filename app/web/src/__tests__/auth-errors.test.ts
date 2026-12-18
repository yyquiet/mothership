import { afterAll, afterEach, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { currentLanguage, errorMessage, selectLanguage } from "@mothership/ui/i18n";
import { ApiError, request } from "../api";
import { createAccountQueryClient } from "../account-query-client";

const initial = currentLanguage();
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(input) {
  const { status, body, type = "application/json", trace, redirect } = await input.json();
  const url = new URL(input.url);
  if (redirect && !url.searchParams.has("redirected")) {
    url.searchParams.set("redirected", "1");
    return Response.redirect(url, 307);
  }
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": type, ...(trace ? { "X-Request-Id": trace } : {}) } });
} });
afterAll(() => server.stop(true));
afterEach(() => selectLanguage(initial));

async function reject(status: number, body: object, path = "sign-in/email", type?: string, trace?: string, redirect = false) {
  const error = await request(new URL("/api/auth/" + path, server.url).href, "POST", { status, body, type, trace, redirect }).catch(error => error);
  if (!(error instanceof ApiError)) throw new Error("Expected the authentication API to reject with ApiError");
  expect(error.status).toBe(status);
  expect(error.message).not.toContain("private-marker");
  expect(JSON.stringify(error)).not.toContain("private-marker");
  return error;
}

test("platform authentication failures keep the matching response trace without exposing native diagnostics", async () => {
  const trace = crypto.randomUUID();
  const body = { error: "private-marker", code: "INTERNAL_ERROR", requestId: "private-marker" };
  for (const path of ["sign-in/email", "change-password", "sign-out", "get-session"]) {
    const error = await reject(500, body, path, undefined, trace);
    expect(error).toMatchObject({ code: "INTERNAL_ERROR", requestId: trace, message: "" });
  }
  for (const error of [
    await reject(500, body, "sign-in/email", undefined, "private-marker"),
    await reject(500, body, "sign-in/email", undefined, trace, true),
    await reject(500, { ...body, message: "private-marker" }, "sign-in/email", undefined, trace),
    await reject(500, { error: "server_error", code: "INTERNAL_ERROR" }, "oauth2/token", undefined, trace),
    await reject(409, body, "sign-in/email", undefined, trace),
  ]) expect(error.requestId).toBeUndefined();
});

test("native sign-in prechecks project only a positive limit and translate without replaying credentials", async () => {
  for (const limit of [5, 12]) {
    const error = await reject(409, { code: "ACCOUNT_SESSION_LIMIT", error: "private-marker",
      params: { limit, lng: "private-marker", count: 1, defaultValue: "private-marker" }, requestId: "private-marker" });
    expect(error.details).toEqual({ params: { limit } });
    expect(error.requestId).toBeUndefined();
    selectLanguage("zh-CN");
    expect(errorMessage(error)).toContain("最多保留 " + limit + " 个账号");
    selectLanguage("en-US");
    expect(errorMessage(error)).toContain(String(limit));
    expect(errorMessage(error)).toContain("Sign out");
  }
  for (const limit of [undefined, 0, -1, 1.1, "5", Number.MAX_SAFE_INTEGER + 1, { value: 5 }]) {
    const error = await reject(409, { code: "ACCOUNT_SESSION_LIMIT", error: "private-marker", params: { limit } });
    expect(error.details).toBeUndefined();
    expect(errorMessage(error)).not.toContain("{{");
  }
});

test("legacy bare login conflicts retain the five-account recovery advice without echoing the response", async () => {
  const body = { error: "private-marker" };
  const error = await reject(409, body);
  expect(error.code).toBe("ACCOUNT_SESSION_LIMIT");
  selectLanguage("zh-CN");
  expect(errorMessage(error)).toContain("最多保留 5 个账号");
  selectLanguage("en-US");
  expect(errorMessage(error)).toContain("5 accounts");
  expect(errorMessage(error)).toContain("Sign out");
  for (const other of [await reject(409, body, "change-password"), await reject(409, body, "oauth2/token"),
    await reject(409, { ...body, code: "UNKNOWN" }), await reject(409, { ...body, message: "private-marker" }),
    await reject(409, body, "sign-in/email", "text/plain"), await reject(500, body)]) {
    expect(other.code).not.toBe("ACCOUNT_SESSION_LIMIT");
  }
});

test("only the matching native endpoint, payload and status signal an account change", async () => {
  const changed = { code: "ACCOUNT_CHANGED", error: "private-marker" };
  const authentication = new QueryClient();
  const account = createAccountQueryClient(authentication);
  try {
    for (const [error, refresh] of [
      [await reject(409, { code: "ACCOUNT_BUSY", error: "private-marker" }), false],
      [await reject(409, { ...changed, message: "private-marker" }), false],
      [await reject(409, changed, "oauth2/token"), false],
      [await reject(409, changed, "sign-in/email", "text/plain"), false],
      [await reject(500, changed), false],
      [await reject(409, { error: "private-marker", code: "UNKNOWN_CODE" }), false],
      [await reject(409, changed), true],
      [await reject(409, changed, "change-password"), true],
      [await reject(409, changed, "sign-out"), true],
    ] as const) {
      authentication.setQueryData(["me"], { userId: "current" });
      const mutation = account.getMutationCache().build(account, { mutationFn: async () => { throw error; } });
      await expect(mutation.execute(undefined)).rejects.toBe(error);
      expect(authentication.getQueryState(["me"])!.isInvalidated).toBe(refresh);
      expect(authentication.getQueryData(["me"])).toEqual({ userId: "current" });
    }
  } finally { account.clear(); authentication.clear(); }
});

test("password feedback remains specific while unexpected provider messages are discarded", async () => {
  for (const code of ["INVALID_PASSWORD", "PASSWORD_TOO_SHORT", "PASSWORD_TOO_LONG", "CREDENTIAL_ACCOUNT_NOT_FOUND"]) {
    expect((await reject(400, { code, message: "private-marker" }, "change-password")).code).toBe(code);
  }
  expect((await reject(401, { code: "INVALID_EMAIL_OR_PASSWORD", message: "private-marker" })).message).toBe("Invalid credentials");
  expect((await reject(400, { code: "INVALID_EMAIL", message: "private-marker" })).code).toBe("ACCOUNT_EMAIL_INVALID");
  expect((await reject(401, { error: "private-marker", code: "UNAUTHENTICATED" })).code).toBe("UNAUTHENTICATED");
  expect((await reject(415, { code: "ACCOUNT_LOGIN_JSON_REQUIRED", error: "private-marker" })).code).toBe("ACCOUNT_LOGIN_JSON_REQUIRED");
  expect((await reject(429, { message: "private-marker" })).code).toBe("RATE_LIMITED");
  expect((await reject(409, { code: "ACCOUNT_BUSY", error: "private-marker" })).code).toBe("ACCOUNT_BUSY");
  expect((await reject(401, { message: "private-marker", code: "USER_NOT_FOUND" })).code).toBeUndefined();
});
