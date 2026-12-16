import { expect, test } from "bun:test";
import { readWorkbenchReconnect, workbenchReconnectUrl, workbenchReturnPath } from "../contracts";

const context = { workspaceId: crypto.randomUUID(), organizationId: crypto.randomUUID(), userId: crypto.randomUUID() };

test("reconnection carries the original public identity and preserves the native session path", () => {
  const path = "/?workspace=test#session/123";
  const url = new URL(workbenchReconnectUrl("https://console.example.test", context, path));
  expect(url.origin + url.pathname).toBe("https://console.example.test/workbench");
  expect(readWorkbenchReconnect(url.search)).toEqual({ ...context, returnTo: path });
  expect(workbenchReconnectUrl("https://console.example.test", null, path)).toBe("https://console.example.test/workbench");
});

test.each(["https://evil.test/", "//evil.test/", "/\\evil.test/", "/_handoff#secret", "/_mothership/connection", "/api/v1/workbench/connection", "/api/v1/workbench", "/api%2Fv1%2Fworkbench/restart", "/__mothership/session", "/?token=secret", "/\n/evil.test"])("unsafe return destination %s remains at the workspace root", input => {
  expect(workbenchReturnPath(input)).toBe("/");
});

test("invalid or incomplete public reconnect targets cannot trigger an automatic handoff", () => {
  expect(readWorkbenchReconnect("?reconnect=oops&organization=oops&account=oops")).toBeNull();
  const url = new URL(workbenchReconnectUrl("https://console.example.test", context, "/"));
  url.searchParams.delete("account");
  expect(readWorkbenchReconnect(url.search)).toBeNull();
});

test.each(["/%", "/%zz", "/%5fhandoff", "/%5fmothership/connection"])("malformed or encoded reserved return destination %s is rejected", input => {
  expect(workbenchReturnPath(input)).toBe("/");
});

test.each(["/a/..//evil.test/", "/a/%2e%2e//evil.test/"])("normalization cannot turn %s into a cross-origin navigation", input => {
  expect(workbenchReturnPath(input)).toBe("/");
});

test("handoff context is limited to public UUIDs bound to the current workspace", async () => {
  const { readWorkbenchContext } = await import("../contracts");
  expect(readWorkbenchContext({ ...context, cookie: "private" }, context.workspaceId)).toEqual(context);
  expect(readWorkbenchContext(context, crypto.randomUUID())).toBeNull();
  expect(readWorkbenchContext({ ...context, userId: "invalid" }, context.workspaceId)).toBeNull();
});

test("local reconnect hints retain the original origin and reject a different hosting source", async () => {
  const { readWorkbenchContext } = await import("../contracts");
  const originId = crypto.randomUUID();
  const local = { ...context, originId };
  expect(readWorkbenchContext(local, "l-" + originId)).toEqual(local);
  expect(readWorkbenchContext(context, "l-" + originId)).toBeNull();
  expect(readWorkbenchContext(local, "l-" + crypto.randomUUID())).toBeNull();
  expect(readWorkbenchContext(local, context.workspaceId)).toBeNull();
  const url = new URL(workbenchReconnectUrl("https://console.example.test", local, "/"));
  expect(readWorkbenchReconnect(url.search)).toEqual({ ...local, returnTo: "/" });
  url.searchParams.set("origin", "invalid");
  expect(readWorkbenchReconnect(url.search)).toBeNull();
});

test.each(["local", "relay"] as const)("the %s handoff keeps its mode across DSH and console navigation", async mode => {
  const { readWorkbenchContext } = await import("../contracts");
  const target = { ...context, mode, originId: crypto.randomUUID() };
  const hint = readWorkbenchContext({ ...target, ticket: "ignored" }, "l-" + target.originId);
  expect(hint).toEqual(target);
  const url = new URL(workbenchReconnectUrl("https://console.example.test", hint, "/project#session"));
  expect(readWorkbenchReconnect(url.search)).toEqual({ ...target, returnTo: "/project#session" });
  url.searchParams.append("mode", "relay");
  expect(readWorkbenchReconnect(url.search)).toBeNull();
});

test("invalid modes and local mode without a bound device cannot trigger a relay handoff", async () => {
  const { readWorkbenchContext } = await import("../contracts");
  const url = new URL(workbenchReconnectUrl("https://console.example.test", context, "/"));
  for (const mode of ["local", "invalid", ""]) {
    expect(readWorkbenchContext({ ...context, mode }, context.workspaceId)).toBeNull();
    url.searchParams.set("mode", mode);
    expect(readWorkbenchReconnect(url.search)).toBeNull();
  }
});
