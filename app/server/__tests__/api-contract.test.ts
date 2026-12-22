import { expect, spyOn, test } from "bun:test";
import { Elysia, t } from "elysia";
import { createApp } from "../app";
import { requestIdFor } from "@mothership/api/server";

test("宿主分派时分配的跟踪标识用于成功、失败和流式响应，不采信调用方标识", async () => {
  const issued: string[] = [];
  const service = createApp(new Elysia()
    .get("/api/users/:id", ({ request, params, status }) => {
      issued.push(requestIdFor(request));
      return params.id === "missing" ? status(404, { error: "不存在" }) : { name: "示例" };
    })
    .post("/api/v1/extensions/:id/operations/:key/stream", ({ request }) => {
      issued.push(requestIdFor(request));
      return new Response("event: done\ndata: {}\n\n", { headers: { "Content-Type": "text/event-stream" } });
    }));
  for (const path of ["/api/users/one", "/api/users/missing", "/api/v1/extensions/example/operations/ask/stream"]) {
    const response = await service.handle(new Request("http://localhost" + path, {
      method: path.endsWith("stream") ? "POST" : "GET", headers: { "X-Request-Id": "external" },
    }));
    const id = issued[issued.length - 1];
    expect(response.headers.get("X-Request-Id")).toBe(id);
    expect(id).not.toBe("external");
    if (!path.endsWith("stream")) expect((await response.json()).requestId).toBe(id);
  }
  expect(new Set(issued).size).toBe(3);
});

const app = createApp(new Elysia()
  .get("/api/users", () => [{ id: "user" }])
  .post("/api/users", ({ body }) => body, { body: t.Object({ name: t.String() }) })
  .get("/api/knowledge/:id/documents", () => ({ items: ["file"], page: 1, pageSize: 20, total: 1 }))
  .get("/api/me", () => Response.json({ id: "user" }, { headers: [["set-cookie", "a=1"], ["set-cookie", "b=2"]] }))
  .delete("/api/users/:id", () => new Response(null, { status: 204 }))
  .get("/api/account-sessions", ({ status }) => status(409, { error: "Changed", code: "ACCOUNT_CHANGED" }))
  .get("/api/invitations", () => { throw new Error("private diagnostic"); })
  .get("/api/v1/runtime/skills/:id/file", () => Response.json({ raw: true }))
  .post("/api/v1/runtime/models/:id/chat/completions", () => new Response("data: token\n\n", { headers: { "Content-Type": "text/event-stream" } }))
  .get("/api/auth/get-session", () => Response.json({ token: "native" })));

const call = (path: string, init?: RequestInit) => app.handle(new Request("http://localhost" + path, init));

test("JSON responses correlate per request and preserve cookies", async () => {
  const first = await call("/api/users");
  const id = first.headers.get("X-Request-Id");
  expect(id).toBeTruthy();
  expect(await first.json()).toEqual({ data: [{ id: "user" }], requestId: id });
  const next = await call("/api/me");
  expect(next.headers.getSetCookie()).toEqual(["a=1", "b=2"]);
  expect((await next.json()).requestId).not.toBe(id);
  const empty = await call("/api/users/1", { method: "DELETE" });
  expect(empty.status).toBe(200);
  expect(await empty.json()).toMatchObject({ data: null });
});

test("created and paged responses match their OpenAPI contract", async () => {
  const created = await call("/api/users", { method: "POST", headers: { "content-type": "application/json" }, body: '{"name":"AA"}' });
  expect(created.status).toBe(201);
  expect(await created.json()).toMatchObject({ data: { name: "AA" } });
  const page = await call("/api/knowledge/123/documents");
  expect(await page.json()).toMatchObject({ data: ["file"], pagination: { page: 1, pageSize: 20, total: 1 } });
  const { paths } = await (await call("/openapi/json")).json();
  const responses = paths["/api/users"].post.responses;
  expect(responses[201].content["application/json"].schema.required).toContain("requestId");
  expect(responses[422].content["application/json"].schema.required).toContain("error");
});

test("服务依赖错误的公开参数符合 OpenAPI，拒绝未知字段、非法服务名和超长值", async () => {
  const path = "/api/console-extensions/service-bindings";
  const params = { reason: "INPUT", contract: "notice.send", services: "notice, backup", method: "send_2",
    declared: ">=1.0.0 <2.0.0", current: "1.1.0-rc.1" };
  const service = createApp(new Elysia().put(path, ({ status }) => status(409, {
    code: "EXTENSION_SERVICE_REQUIRED", error: "Incompatible service", params: { ...params, token: "private" },
  })));
  const result = await service.handle(new Request("http://localhost" + path, { method: "PUT" }));
  const actual = (await result.json()).error.details.params;
  expect(actual).toEqual(params);
  const { paths } = await (await service.handle(new Request("http://localhost/openapi/json"))).json();
  const schema = paths[path].put.responses[409].content["application/json"].schema.properties.error.properties.details.properties.params;
  expect(schema.additionalProperties).toBe(false);
  expect(schema.properties.token).toBeUndefined();
  for (const [name, value] of Object.entries(actual)) {
    const field = schema.properties[name];
    expect(field.type).toBe("string");
    expect(value).toMatch(new RegExp(field.pattern, "u"));
  }
  for (const [key, maxLength, invalid] of [
    ["contract", 128, "notice"], ["services", 4096, "notice, https://private"], ["method", 64, "send/key"],
    ["declared", 128, "{{secret}}"], ["current", 64, "^1.0"],
  ] as const) {
    const field = schema.properties[key];
    expect(field.maxLength).toBe(maxLength);
    expect(invalid).not.toMatch(new RegExp(field.pattern, "u"));
  }
  expect("notice → backup → notice").toMatch(new RegExp(schema.properties.services.pattern, "u"));
});

test.each([
  ["/api/account-sessions", 409, "ACCOUNT_CHANGED", undefined],
  ["/api/invitations", 500, "INTERNAL_ERROR", undefined],
  ["/api/missing", 404, "NOT_FOUND", undefined],
  ["/api/users", 422, "VALIDATION_FAILED", '{"name":42,"secret":"private diagnostic"}'],
  ["/api/users", 400, "INVALID_REQUEST", "{"],
])("safe error %s %i", async (path, status, code, body?: string) => {
  const response = await call(path, body ? { method: "POST", body, headers: { "content-type": "application/json" } } : {});
  expect(response.status).toBe(status);
  const result = await response.json();
  expect(result.error).toMatchObject({ code, message: expect.any(String) });
  expect(result.requestId).toBe(response.headers.get("X-Request-Id"));
  expect(JSON.stringify(result)).not.toContain("private diagnostic");
});

test("native protocols and JSON files preserve raw bodies", async () => {
  expect(await (await call("/api/auth/get-session")).json()).toEqual({ token: "native" });
  expect(await (await call("/api/v1/runtime/skills/id/file")).json()).toEqual({ raw: true });
  expect(await (await call("/api/v1/runtime/models/id/chat/completions", { method: "POST" })).text()).toBe("data: token\n\n");
});

test("network requests use the same contract as in-process routes", async () => {
  const server = createApp(new Elysia().get("/api/me", () => "signed in")).listen({ hostname: "127.0.0.1", port: 0 });
  try {
    const result = await fetch(new URL("/api/me", server.server!.url));
    expect(await result.json()).toEqual({ data: "signed in", requestId: result.headers.get("X-Request-Id") });
  } finally { await server.stop(true); }
});

test("method mismatch returns Allow for known resources and preserves real 404s", async () => {
  for (const [path, allowed] of [["/api/users", "GET, POST"], ["/api/users/123", "DELETE"]] as const) {
    const response = await call(path, { method: "PUT" });
    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe(allowed);
    expect((await response.json()).error.code).toBe("METHOD_NOT_ALLOWED");
  }
  expect((await call("/api/unknown", { method: "PUT" })).status).toBe(404);
});

test("malformed JSON emitted by a handler stays inside the sanitized error boundary", async () => {
  const server = createApp(new Elysia().get("/api/users", () => new Response("private diagnostic", {
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  })));
  const result = await server.handle(new Request("http://localhost/api/users"));
  expect(result.status).toBe(500);
  expect(result.headers.get("Cache-Control")).toBe("no-store");
  expect(await result.json()).toEqual({ requestId: result.headers.get("X-Request-Id"),
    error: { code: "INTERNAL_ERROR", message: "服务内部错误" } });
});

test("document writes and gateway model creation use their documented status", async () => {
  const root = "/api/knowledge/:id/documents";
  const models = "/api/model-gateway/models";
  const server = createApp(new Elysia()
    .post(root + "/files", () => ({ status: "processing" }))
    .post(root + "/text", () => ({ status: "ready" }))
    .post(models, () => ({ id: "model" })));
  const send = (path: string, method: string) => server.handle(new Request("http://localhost" + path, { method }));
  const { paths } = await (await send("/openapi/json", "GET")).json();
  for (const [path, status] of [[root + "/files", 202], [root + "/text", 201], [models, 201]] as const) {
    const result = await send(path.replace(/:\w+/g, "123"), "POST");
    expect(result.status).toBe(status);
    expect((await result.json()).data).toBeTruthy();
    expect(paths[path.replace(/:(\w+)/g, "{$1}")].post.responses[status]).toBeTruthy();
  }
});

test("early failures log the registered route and trace ID without recording input", async () => {
  const previous = process.env.MOTHERSHIP_API_LOG;
  using log = spyOn(console, "info").mockImplementation(() => {});
  process.env.MOTHERSHIP_API_LOG = "1";
  try {
    const api = createApp(new Elysia().post("/api/users/:id", ({ body }) => body, {
      body: t.Object({ name: t.String() }),
    }));
    for (const [method, status] of [["POST", 400], ["PUT", 405]] as const) {
      const response = await api.handle(new Request("http://localhost/api/users/private-id?query=private-query", {
        method, headers: { "Content-Type": "application/json" }, body: '{"name":"private-body"',
      }));
      expect(response.status).toBe(status);
      const result = await response.json();
      const line = String(log.mock.calls.at(-1)?.[0]);
      expect(line).not.toContain("private-");
      expect(JSON.parse(line)).toMatchObject({
        requestId: result.requestId, route: "/api/users/:id", method, status, code: result.error.code,
      });
    }
  } finally {
    if (previous === undefined) delete process.env.MOTHERSHIP_API_LOG;
    else process.env.MOTHERSHIP_API_LOG = previous;
  }
});
