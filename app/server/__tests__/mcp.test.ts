import { afterAll, expect, test } from "bun:test";
import { createMcpModule } from "@mothership/mcp";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const database = url ? openDatabase(url) : undefined;
afterAll(() => database?.client.end());

test.skipIf(!database)("MCP discovery and calls use server credentials and bind sessions to the issuing workspace", async () => {
  if (!database) return;
  const { db } = database;
  const { identity, cookie, scope, request } = await enterpriseFixture(db);
  let upstreamCalls = 0;
  const upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    expect(req.headers.get("Authorization")).toBe("Bearer service-credential");
    if (req.method === "DELETE") return new Response(null, { status: 204 });
    if (req.method === "GET") return new Response(null, { status: 405 });
    const message = await req.json();
    if (message.method === "initialize") return Response.json({ jsonrpc: "2.0", id: message.id, result: {
      protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" },
    } }, { headers: { "mcp-session-id": "private-upstream-session" } });
    expect(req.headers.get("mcp-session-id")).toBe("private-upstream-session");
    if (!("id" in message)) return new Response(null, { status: 202 });
    if (message.method === "tools/call") upstreamCalls++;
    return Response.json({ jsonrpc: "2.0", id: message.id, result: message.method === "tools/list"
      ? { tools: [{ name: "list_issues", inputSchema: { type: "object" } }] }
      : { content: [{ type: "text", text: "result" }] } });
  } });
  try {
    const mcp = createMcpModule({ db, identity,
      access: async (req) => ["Bearer device1", "Bearer device2"].includes(req.headers.get("Authorization") ?? "") ? scope : null,
      endpoints: new Map([["issues", { url: new URL("/mcp", upstream.url), bearer: "service-credential", organizations: new Set([scope.organizationId]) }]]),
    });
    const app = createApp(identity.plugin, mcp.plugin);
    const path = `/api/organizations/${scope.organizationId}/mcp`;
    const result = await request(app, path + "/probe", { cookie, body: { endpoint: "issues" } });
    expect(await result.json()).toEqual({ tools: ["list_issues"] });
    const response = await request(app, path, { cookie, body: {
      key: "issues", name: "Issues", audience: null, definition: { endpoint: "issues" },
    } });
    expect(response.status).toBe(200);
    const { id, versions } = await response.json() as { id: string; versions: { id: string }[] };
    const versionId = versions[0]!.id;
    const endpoint = "/api/runtime/mcp/" + versionId;
    const connect = await request(app, endpoint, { bearer: "device1", body: {
      jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" },
    } });
    expect(connect.status).toBe(200);
    const session = connect.headers.get("mcp-session-id");
    expect(session).toMatch(/^[a-f0-9-]{36}$/);
    await connect.json();
    const headers = { "mcp-session-id": session! };
    const body = { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_issues" } };
    expect((await request(app, endpoint, { body, headers, bearer: "device2" })).status).toBe(404);
    const call = await request(app, endpoint, { body, headers, bearer: "device1" });
    expect(await call.text()).toContain("result");
    expect((await request(app, path + "/" + id + "/versions/" + versionId, { cookie, method: "DELETE" })).status).toBe(200);
    expect((await request(app, endpoint, { body, headers, bearer: "device1" })).status).toBe(403);
    expect(upstreamCalls).toBe(1);
  } finally {
    await upstream.stop(true);
  }
});
