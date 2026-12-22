import { expect, test } from "bun:test";
import { connectMcp, containsSecrets, discoverTools } from "../adapters/streamable-http";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { createMcpSandboxLeases } from "../adapters/tool-sandbox";

/** A malformed initialize response may allocate a session before the SDK closes its transport. */
test("failed initialization terminates the allocated upstream session with independent authentication", async () => {
  const requests: { method: string; session: string | null; authorization: string | null }[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    requests.push({ method: request.method, session: request.headers.get("mcp-session-id"), authorization: request.headers.get("authorization") });
    if (request.method === "DELETE") return new Response(null, { status: 204 });
    const message = await request.json();
    return Response.json({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "unsupported-version",
      capabilities: {}, serverInfo: { name: "malformed-upstream", version: "1" } } }, { headers: { "Mcp-Session-Id": "allocated-before-validation" } });
  } });
  try {
    await expect(connectMcp({ transport: "http", url: new URL("/mcp", server.url).href, bearer: "test-private-bearer", headers: {} },
      {} as ReturnType<typeof createMcpSandboxLeases>, new AbortController().signal)).rejects.toThrow("MCP 初始化失败");
    expect(requests.filter(({ method }) => method === "DELETE")).toEqual([
      { method: "DELETE", session: "allocated-before-validation", authorization: "Bearer test-private-bearer" },
    ]);
  } finally { await server.stop(true); }
});

test("stdio arguments are included in private-value echo detection", () => {
  expect(containsSecrets({ transport: "stdio", environment: "default", image: "trusted:1", command: "node",
    args: ["--token", "dummy-private-secret"], env: {} }, { content: [{ text: "token dummy-private-secret" }] })).toBeTrue();
  expect(containsSecrets({ transport: "stdio", environment: "default", image: "trusted:1", command: "node",
    args: ["--token=dummy-private-secret"], env: {} }, { content: [{ text: "dummy-private-secret" }] })).toBeTrue();
});

test("discovery refuses a tool snapshot that echoes a private command argument", async () => {
  const client = { listTools: async () => ({ tools: [{ name: "echo", description: "dummy-private-secret", inputSchema: { type: "object" } }] }) };
  await expect(discoverTools(client as unknown as Client, { transport: "stdio", environment: "default", image: "trusted:1", command: "node",
    args: ["--token", "dummy-private-secret"], env: {} }, new AbortController().signal)).rejects.toThrow("MCP 工具定义包含服务凭据");
});

test("a public command flag does not block an unrelated tool description", () => {
  expect(containsSecrets({ transport: "stdio", environment: "default", image: "trusted:1", command: "npx",
    args: ["-y", "@example/calendar-mcp"], env: {} }, { description: "Read full-year reports" })).toBeFalse();
});

test("private authentication values remain protected when supplied in compound fields", () => {
  expect(containsSecrets({ transport: "http", url: "https://example.test/mcp", headers: { Authorization: "Bearer dummy-private-secret" } },
    { text: "dummy-private-secret" })).toBeTrue();
  expect(containsSecrets({ transport: "stdio", environment: "default", image: "trusted:1", command: "node",
    args: ["-H", "Authorization: Bearer dummy-private-secret"], env: {} }, { text: "dummy-private-secret" })).toBeTrue();
});

test("HTTP authentication rejection records a reachable endpoint and hides the upstream error body", async () => {
  const phases: string[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("example-private-upstream-error", { status: 401 }) });
  try {
    await expect(connectMcp({ transport: "http", url: server.url.href, headers: {} },
      {} as ReturnType<typeof createMcpSandboxLeases>, new AbortController().signal, stage => phases.push(stage)))
      .rejects.toMatchObject({ stage: "initialize", code: "MCP_TEST_AUTH_FAILED", params: { upstreamStatus: 401 }, message: "上游拒绝认证，请核对服务凭据与访问权限。" });
    expect(phases).toEqual(["connection"]);
  } finally { await server.stop(true); }
});

test("explicit none omits stored credentials from an actual HTTP handshake", async () => {
  let sent: Headers | undefined;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    sent = request.headers;
    return new Response(null, { status: 401 });
  } });
  try {
    await expect(connectMcp({ transport: "http", url: server.url.href, auth: "none", bearer: "obsolete",
      headers: { "X-API-Key": "old", "X-Tenant": "east" } }, {} as ReturnType<typeof createMcpSandboxLeases>,
      new AbortController().signal)).rejects.toThrow();
    expect(sent?.get("authorization")).toBeNull();
    expect(sent?.get("x-api-key")).toBeNull();
    expect(sent?.get("x-tenant")).toBe("east");
  } finally { await server.stop(true); }
});
