import { afterAll, expect, test } from "bun:test";
import { forAccount, request, ApiError } from "../api";
import { postWorkbench } from "../local-workbench-api";
import { success, failure, page } from "./api-fixture";

const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(input) {
  const { pathname, searchParams } = new URL(input.url);
  const account = input.headers.get("X-Mothership-Account");
  if (input.headers.get("X-Mothership-Session-Refresh") !== "1") return failure(400, "BAD_REQUEST", "Missing refresh header");
  if (pathname === "/denied") return failure(409, "ACCOUNT_CHANGED", "Account changed");
  if (pathname === "/bytes") return new Response(new Uint8Array([0, 1, 255]), { headers: { "X-Observed-Account": account ?? "" } });
  if (pathname === "/api/auth/sign-out") return Response.json({ success: true });
  if (pathname === "/api/auth/sign-in/email") return Response.json({ message: "Invalid credentials", code: "INVALID_PASSWORD" }, { status: 401 });
  if (pathname === "/documents") return page([{ account, query: searchParams.get("query") }],
    { page: Number(searchParams.get("page")), pageSize: Number(searchParams.get("pageSize")), total: 21 });
  if (pathname === "/restart") return success({ account, key: input.headers.get("Idempotency-Key"), ...await input.json() }, { status: 202 });
  return success({ account, method: input.method,
    body: input.method === "POST" ? input.headers.get("content-type")?.startsWith("multipart/") ? Object.fromEntries(await input.formData()) : await input.json() : null });
} });
afterAll(() => server.stop(true));

test("requests remain bound to their account after another account creates its own API", async () => {
  const a = forAccount("account-a"), b = forAccount("account-b");
  expect(await a(server.url.href, "POST", { name: "draft-a" })).toEqual({ account: "account-a", method: "POST", body: { name: "draft-a" } });
  expect(await b(server.url.href)).toEqual({ account: "account-b", method: "GET", body: null });
  expect(await a(server.url.href)).toEqual({ account: "account-a", method: "GET", body: null });
  expect(await request(server.url.href)).toEqual({ account: null, method: "GET", body: null });
});

test("account mismatches retain status and code so the authentication boundary can synchronize", async () => {
  const error = await forAccount("old-account")(new URL("denied", server.url).href).catch(error => error);
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ status: 409, message: "Account changed", code: "ACCOUNT_CHANGED", requestId: expect.any(String) });
});

test("multipart and binary transfers keep the same immutable account binding as JSON", async () => {
  const api = forAccount("upload-owner");
  const form = new FormData(); form.set("paths", '["SKILL.md"]');
  expect(await api(server.url.href, "POST", form)).toEqual({ account: "upload-owner", method: "POST", body: { paths: '["SKILL.md"]' } });
  const binary = await api.raw(new URL("bytes", server.url).href);
  expect(binary.headers.get("X-Observed-Account")).toBe("upload-owner");
  expect([...new Uint8Array(await binary.arrayBuffer())]).toEqual([0, 1, 255]);
  await expect(api.raw(new URL("denied", server.url).href)).rejects.toMatchObject({ status: 409, code: "ACCOUNT_CHANGED" });
});

test("native Better Auth responses bypass ordinary JSON envelope handling", async () => {
  expect(await request(new URL("api/auth/sign-out", server.url).href, "POST")).toEqual({ success: true });
  await expect(request(new URL("api/auth/sign-in/email", server.url).href, "POST")).rejects.toMatchObject({
    status: 401, message: "Invalid credentials", code: "INVALID_PASSWORD",
  });
});

test("paged requests and idempotent workbench mutations keep their actor and operation metadata", async () => {
  const api = forAccount("owner");
  const result = await api.page(new URL("documents", server.url).href, { page: 2, filters: { query: "a & b" } });
  expect(result).toMatchObject({ data: [{ account: "owner", query: "a & b" }], pagination: { page: 2, pageSize: 20, total: 21 } });
  expect(await postWorkbench(api, new URL("restart", server.url).href, { requestId: "command" }, "retry", new AbortController().signal))
    .toEqual({ account: "owner", requestId: "command", key: "retry" });
});

test("submission receipts use the same account-bound multipart and JSON transport", async () => {
  const api = forAccount("batch-owner");
  const form = new FormData();
  form.set("name", "first");
  const first = await api.receipt(server.url.href, "POST", form);
  const next = await api.receipt(server.url.href, "POST", { name: "retry" });
  expect(first).toMatchObject({ requestId: expect.any(String), data: { account: "batch-owner", body: { name: "first" } } });
  expect(next).toMatchObject({ requestId: expect.any(String), data: { account: "batch-owner", body: { name: "retry" } } });
  expect(next.requestId).not.toBe(first.requestId);
  await expect(api.receipt(new URL("denied", server.url).href)).rejects.toMatchObject({ status: 409, code: "ACCOUNT_CHANGED" });
});
