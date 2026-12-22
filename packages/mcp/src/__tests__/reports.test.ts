import { expect, test } from "bun:test";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpError } from "@modelcontextprotocol/sdk/types.js";
import { discoverTools } from "../adapters/streamable-http";
import { McpOperationError, mcpLimits, testMessages } from "../errors";
import { createMcpRoutes } from "../routes/mcp";
import { timely } from "../services/reports";
import { createMcpService } from "../services/mcp";
import { mcpSecrets } from "../services/secrets";
import type { McpTestReport } from "../../contracts";

const config = { transport: "http" as const, url: "https://fixture.invalid", headers: {}, bearer: "test-secret" };
const tool = { name: "example", inputSchema: { type: "object" } };
const discover = (listTools: () => Promise<unknown>) =>
  discoverTools({ listTools } as unknown as Client, config, new AbortController().signal);

test("discovery validates content, size, count, cursors and pages independently", async () => {
  for (const [tools, code] of [
    [[tool, tool], "MCP_TEST_TOOL_DUPLICATE"],
    [[{ ...tool, description: config.bearer }], "MCP_TEST_TOOL_SENSITIVE"],
    [[{ ...tool, inputSchema: { type: "not-a-type" } }], "MCP_TEST_TOOL_SCHEMA_INVALID"],
  ] as const) await expect(discover(async () => ({ tools }))).rejects.toMatchObject({ code, stage: "discovery" });

  await expect(discover(async () => ({ tools: [{ ...tool, description: "a".repeat(mcpLimits.toolBytes) }] })))
    .rejects.toMatchObject({ code: "MCP_TEST_SIZE_LIMIT", params: { maxBytes: 1048576 } });
  const tooMany = Array.from({ length: mcpLimits.tools + 1 }, (_, i) => ({ ...tool, name: String(i) }));
  await expect(discover(async () => ({ tools: tooMany })))
    .rejects.toMatchObject({ code: "MCP_TEST_TOOL_LIMIT", params: { limit: 1000 } });
  await expect(discover(async () => ({ tools: [], nextCursor: "repeat" }))).rejects.toMatchObject({ code: "MCP_TEST_CURSOR_INVALID" });
  let pages = 0;
  await expect(discover(async () => ({ tools: [], nextCursor: String(++pages) })))
    .rejects.toMatchObject({ code: "MCP_TEST_PAGE_LIMIT", params: { limit: 100 } });
  expect(pages).toBe(mcpLimits.pages);
});

test("only transport HTTP signals classify upstream auth and rate limits", async () => {
  for (const status of [401, 403, 429]) {
    await expect(discover(async () => { throw new StreamableHTTPError(status, "secret"); })).rejects.toMatchObject({
      stage: "discovery", code: status === 429 ? "MCP_TEST_RATE_LIMITED" : "MCP_TEST_AUTH_FAILED", params: { upstreamStatus: status },
    });
    await expect(discover(async () => { throw new McpError(status, "secret"); }))
      .rejects.toMatchObject({ code: "MCP_TEST_DISCOVERY_FAILED", message: testMessages.MCP_TEST_DISCOVERY_FAILED });
  }
  await expect(discover(async () => { throw new DOMException("secret", "TimeoutError"); })).rejects.toMatchObject({ code: "MCP_TEST_TIMEOUT" });
});

const base = { attemptId: crypto.randomUUID(), revision: 7, updatedAt: new Date(0).toISOString(), retries: 3,
  stages: { connection: "passed", initialize: "pending", discovery: "pending" } } as const;

test("interrupted and historical reports preserve identity and filter untrusted diagnostics", () => {
  const running = { ...base, state: "running" } as const;
  expect(timely(running)).toMatchObject({ state: "failed", code: "MCP_TEST_INTERRUPTED", stages: { initialize: "failed" },
    retries: 3, attemptId: base.attemptId });
  expect(running.stages.initialize).toBe("pending");
  const legacy = { ...base, state: "failed", message: testMessages.MCP_TEST_AUTH_FAILED } as const;
  expect(timely(legacy)).toEqual(legacy);
  const unsafe = { ...legacy, message: "test-secret", code: "MCP_TEST_AUTH_FAILED",
    process: { exitCode: 7, stderr: ["认证失败", "test-secret"] }, details: { params: { upstreamStatus: 401, lng: "test-secret" } }, trace: "test-secret" };
  const clean = timely(unsafe);
  expect(clean).toMatchObject({ message: legacy.message, process: { exitCode: 7, stderr: ["认证失败", "进程产生错误输出"] },
    details: { params: { upstreamStatus: 401 } } });
  expect(JSON.stringify(clean)).not.toContain("test-secret");
  expect(timely({ ...unsafe, details: { params: { upstreamStatus: 429 } } })).not.toHaveProperty("details");
  expect(timely({ ...unsafe, code: "ACCOUNT_CHANGED" })).not.toHaveProperty("code");
});

const actor = { userId: "test", email: "admin@example.test", platformAdmin: false,
  permissions: { "mcp.read": "all", "mcp.test": "all", "mcp.write": "all", "mcp.publish": "all" } } as const;

test("one malformed JSONB row cannot break diagnostics or expose untrusted metadata", async () => {
  const legacy = { ...base, state: "failed", message: testMessages.MCP_TEST_AUTH_FAILED, stages: undefined };
  const passed = { ...base, state: "passed", stages: { connection: "passed", initialize: "passed", discovery: "passed" }, tools: [tool] };
  const rows = [legacy, { state: "failed" }, { ...passed, stages: null }, { ...passed, tools: [null] }, passed]
    .map((diagnostic, index) => ({ id: String(index), diagnostic }));
  const service = createMcpService({ secret: "fixture" } as never, {
    diagnostics: async () => rows, get: async () => ({ tested: legacy }),
  } as never, {} as never);
  service.store.list = (async () => rows.map(({ id }) => ({ currentVersionId: id,
    versions: [{ id, definition: { configId: id, connection: {}, tools: [] } }] }))) as never;
  service.store.get = (async () => ({ draft: { definition: { configId: "0" } } })) as never;
  const summary = await service.currentDiagnostics(actor);
  expect(summary.map(item => item.state)).toEqual(["failed", null, null, null, "passed"]);
  expect(await service.candidateStatus(actor, "resource")).toMatchObject({
    message: legacy.message, attemptId: base.attemptId, stages: { connection: "pending" },
  });
  const bad = { ...legacy, stages: { connection: "private" }, retries: "private" };
  expect(JSON.stringify(timely(bad as never))).not.toContain("private");
  expect(timely({ ...bad, attemptId: "private" } as never)).toBeNull();
});

test("candidate and published diagnostics use attempt guards, retain retry counts and redact unreadable configuration", async () => {
  const secret = "test", id = crypto.randomUUID(), configId = crypto.randomUUID(), versionId = crypto.randomUUID();
  const definition = { configId, connection: {}, tools: [] };
  const store = { id, resourceId: id, draftRevision: 7, ciphertext: "corrupt", tested: null, diagnostic: null } as {
    id: string; resourceId: string; draftRevision: number; ciphertext: string; tested: McpTestReport | null; diagnostic: McpTestReport | null;
  };
  const repo = { get: async () => store, report: async (_: string, field: "tested" | "diagnostic", report: McpTestReport, replacing?: string) => {
    if (replacing && replacing !== store[field]?.attemptId) return false;
    store[field] = report;
    return true;
  } };
  const service = createMcpService({ secret, runnerImage: "test" } as never, repo as never, {} as never);
  service.store.get = (async () => ({ id, draft: { revision: 7, definition }, versions: [{ id: versionId, definition }] })) as never;
  const candidate = await service.test(actor, id, 7);
  expect(candidate).toMatchObject({ code: "MCP_TEST_CONFIG_UNREADABLE", state: "failed", retries: 0 });
  expect(store.tested).toEqual(candidate);
  store.ciphertext = mcpSecrets(secret).seal(configId, { ...config, auth: "bearer", bearer: undefined });
  const retry = await service.test(actor, id, 7);
  expect(retry).toMatchObject({ code: "MCP_TEST_CREDENTIALS_MISSING", retries: 1 });
  expect(retry.attemptId).not.toBe(candidate.attemptId);
  expect(await service.diagnose(actor, id, versionId)).toMatchObject({ code: "MCP_TEST_CREDENTIALS_MISSING", retries: 0 });
  expect(store.tested).toEqual(retry);
  await expect(service.test(actor, id, 6)).rejects.toMatchObject({ code: "MCP_TEST_CHANGED", status: 409 });
});

test("configuration limits are numeric route parameters and never echo the write-only body", async () => {
  const app = createMcpRoutes({ actor: async () => actor } as never, { store: {} } as never, {} as never);
  for (const [definition, status, code, params] of [
    [{ transport: "http", url: "secret".repeat(90000) }, 413, "MCP_CONFIG_TOO_LARGE", { maxBytes: 524288 }],
    [{ transport: "http", headers: Object.fromEntries(Array.from({ length: 51 }, (_, i) => ["X-" + i, "secret"])) },
      422, "MCP_FIELD_LIMIT", { limit: 50 }],
  ] as const) {
    const response = await app.handle(new Request("http://localhost/api/mcp", { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Service", key: "service", definition }) }));
    expect(response.status).toBe(status);
    const value = await response.json();
    expect(value).toMatchObject({ code, params });
    expect(JSON.stringify(value)).not.toContain("secret");
  }
});

test("shared publication and MCP-owned routes preserve independent failure codes", async () => {
  const id = crypto.randomUUID();
  const store = { publishDraft: async () => { throw new McpOperationError(409, "MCP_TEST_REQUIRED"); } };
  const app = createMcpRoutes({ actor: async () => actor } as never, { store } as never, {} as never);
  const response = await app.handle(new Request(`http://localhost/api/mcp/${id}/publish`, { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: 1 }) }));
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ code: "MCP_TEST_REQUIRED" });
});

test("upstream HTTP 401 stays in a completed MCP test report and survives status reads without the response body", async () => {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("private-response", { status: 401 }) });
  try {
    const id = crypto.randomUUID(), configId = crypto.randomUUID();
    const ciphertext = mcpSecrets("fixture").seal(configId, { ...config, url: server.url.href });
    let tested: McpTestReport | null = null;
    const repo = { get: async () => ({ id: configId, resourceId: id, ciphertext, tested }),
      report: async (_id: string, _field: string, report: McpTestReport) => { tested = report; return true; } };
    const service = createMcpService({ secret: "fixture", runnerImage: "test" } as never, repo as never, {} as never);
    service.store.get = (async () => ({ id, draft: { revision: 7, definition: { configId } }, versions: [] })) as never;
    const route = (current: unknown) => createMcpRoutes({ actor: async () => current } as never, service, {} as never);
    const submit = () => new Request(`http://localhost/api/mcp/${id}/test`, { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: 7 }) });
    expect((await route(null).handle(submit())).status).toBe(401);
    const app = route(actor);
    const response = await app.handle(submit());
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result).toMatchObject({ state: "failed", code: "MCP_TEST_AUTH_FAILED", details: { params: { upstreamStatus: 401 } },
      stages: { connection: "passed", initialize: "failed", discovery: "pending" } });
    expect(JSON.stringify(result)).not.toMatch(/private-response|test-secret/);
    expect(await (await app.handle(new Request(submit().url))).json()).toEqual(result);
  } finally { await server.stop(true); }
});

test("MCP native transport errors retain their existing body without console envelope fields", async () => {
  const runtime = { request: async () => { throw new Error("private-upstream-body"); } };
  const app = createMcpRoutes({} as never, { store: {} } as never, runtime as never);
  const response = await app.handle(new Request(`http://localhost/api/v1/runtime/mcp/${crypto.randomUUID()}`));
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: "MCP operation unavailable" });
});

test("historical passed snapshots must meet discovery constraints before they can be published", () => {
  const passed = { ...base, state: "passed", stages: { connection: "passed", initialize: "passed", discovery: "passed" } } as const;
  const valid = { ...tool, inputSchema: { type: "object", properties: { x: { type: "string" } } } } as const;
  const invalid = { ...tool, inputSchema: { type: "object", properties: { x: { type: "not-a-type" } } } } as const;
  for (const tools of [[invalid], [valid, valid], [{ ...valid, description: "x".repeat(mcpLimits.toolBytes) }],
    Array.from({ length: mcpLimits.tools + 1 }, (_, i) => ({ ...valid, name: String(i) }))]) {
    expect(timely({ ...passed, tools })).toBeNull();
  }
  for (const tools of [[], [valid]]) expect(timely({ ...passed, tools })).toEqual({ ...passed, tools });
});
