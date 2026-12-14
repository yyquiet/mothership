import { expect, test } from "bun:test";
import { ApiError, ApiProtocolError, pageQuery, readApiData, readApiPage, readApiRaw } from "../client";

const requestId = "trace-1";
const response = (body: unknown, status = 200) => Response.json(body, { status, headers: { "X-Request-Id": requestId } });

test("unwraps receipts without replacing their operation ID with the transport ID", async () => {
  for (const [data, status] of [[null, 200], [[], 200], [{ id: "new" }, 201], [{ requestId: "operation" }, 202]] as const) {
    expect(await readApiData(response({ requestId, data }, status))).toEqual(data);
  }
});

test("preserves typed failures including pre-download errors, leaving successful bytes unread", async () => {
  const bytes = new Response(new Uint8Array([0, 255]));
  expect(await readApiRaw(bytes)).toBe(bytes);
  expect(bytes.bodyUsed).toBe(false);
  const error = { code: "ACCOUNT_CHANGED", message: "请重新登录", details: { field: "account" } };
  for (const read of [readApiRaw, readApiData, readApiPage]) {
    const failure = await read(response({ requestId, error }, 409)).catch(error => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject({ status: 409, requestId, ...error });
  }
});

test("rejects ambiguous, untracked or malformed JSON instead of returning null", async () => {
  const error = { code: "NOT_FOUND", message: "未找到" };
  for (const invalid of [
    response({ data: [] }), response({ requestId: "different", data: [] }), response({ requestId }),
    response({ requestId, error, data: null }), response({ requestId, error, data: null }, 404),
    response({ requestId, error: "旧格式错误" }, 404), response({ requestId, error: { code: "old-code", message: "旧错误码" } }, 404),
    response({ requestId, error: { code: "NOT_FOUND", message: "" } }, 404),
    new Response(null, { status: 204 }), new Response("<html>gateway</html>", { status: 502 }),
    new Response("invalid", { headers: { "Content-Type": "application/json" } }),
  ]) await expect(readApiData(invalid)).rejects.toBeInstanceOf(ApiProtocolError);
});

test("encodes filters and pagination, retaining totals even past the last page", async () => {
  expect(Object.fromEntries(pageQuery({ page: 1, filters: { query: "a&b 文档" } }))).toEqual({ page: "1", pageSize: "20", query: "a&b 文档" });
  const page = { data: [], requestId, pagination: { page: 4, pageSize: 100, total: 35 } };
  expect(await readApiPage(response(page))).toEqual(page);
  await expect(readApiData(response(page))).rejects.toBeInstanceOf(ApiProtocolError);
  await expect(readApiPage(response({ data: [], requestId }))).rejects.toBeInstanceOf(ApiProtocolError);
  await expect(readApiPage(response({ ...page, data: {} }))).rejects.toBeInstanceOf(ApiProtocolError);
  for (const invalid of [{ page: 0 }, { page: 1.5 }, { pageSize: 0 }, { pageSize: 101 }, { total: -1 }, { total: "3" }]) {
    const pagination = { ...page.pagination, ...invalid };
    await expect(readApiPage(response({ ...page, pagination }))).rejects.toBeInstanceOf(ApiProtocolError);
  }
});

test("browser operation IDs use random bytes even when HTTP disables randomUUID", async () => {
  const { newRequestId } = await import("../client");
  const original = Object.getOwnPropertyDescriptor(crypto, "randomUUID");
  try {
    Object.defineProperty(crypto, "randomUUID", { configurable: true, value: undefined });
    const first = newRequestId();
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(newRequestId()).not.toBe(first);
  } finally {
    if (original) Object.defineProperty(crypto, "randomUUID", original);
    else Reflect.deleteProperty(crypto, "randomUUID");
  }
});
