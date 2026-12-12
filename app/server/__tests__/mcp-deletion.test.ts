import { afterAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createMcpModule } from "@mothership/mcp";
import { mcpConfig } from "../../../packages/mcp/db/schema";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";

const database = process.env.MOTHERSHIP_TEST_DATABASE_URL ? openDatabase(process.env.MOTHERSHIP_TEST_DATABASE_URL) : undefined;
afterAll(() => database?.client.end());

test.skipIf(!database)("MCP deletion clears candidate and published secrets and closes established sessions", async () => {
  const { identity, cookie, scope, request } = await enterpriseFixture(database!.db);
  const sessions = new Set<string>();
  const upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    if (req.method === "DELETE") { sessions.delete(req.headers.get("mcp-session-id")!); return new Response(null, { status: 204 }); }
    if (req.method === "GET") return new Response(null, { status: 405 });
    const body = await req.json();
    if (body.method === "initialize") {
      const id = crypto.randomUUID(); sessions.add(id);
      return Response.json({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: body.params.protocolVersion,
        capabilities: { tools: {} }, serverInfo: { name: "deletion", version: "1" } } }, { headers: { "mcp-session-id": id } });
    }
    if (!("id" in body)) return new Response(null, { status: 202 });
    return Response.json({ jsonrpc: "2.0", id: body.id, result: { tools: [] } });
  } });
  const mcp = createMcpModule({ db: database!.db, identity, access: async () => scope, secret: "deletion-test-secret" });
  const app = createApp(identity.plugin, mcp.plugin);
  const send = (path: string, body?: unknown, method?: string) => request(app, path, { cookie, body, method });
  try {
    const definition = { transport: "http", url: new URL("/mcp", upstream.url).href, bearer: "private-delete-test" };
    const entry = (await (await send("/api/mcp", { key: "remove-" + crypto.randomUUID(), name: "Remove MCP", definition })).json()).data;
    expect((await send(`/api/mcp/${entry.id}/test`, { revision: entry.revision })).status).toBe(200);
    const version = (await (await send(`/api/mcp/${entry.id}/publish`, { revision: entry.revision })).json()).data;
    expect(version.id).toBeString();
    let current = (await (await send(`/api/mcp/${entry.id}`)).json()).data;
    current = (await (await send(`/api/mcp/${entry.id}/organizations`, { revision: current.revision, organizationIds: [scope.organizationId] }, "PATCH")).json()).data;
    current = (await (await send(`/api/mcp/${entry.id}/draft`, { revision: current.revision, name: "Updated", definition }, "PUT")).json()).data;
    const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } } };
    const opened = await request(app, `/api/v1/runtime/mcp/${version.id}`, { bearer: "device", body: init, headers: { accept: "application/json, text/event-stream" } });
    expect(opened.status).toBe(200);
    await opened.text();
    expect(sessions.size).toBe(1);
    expect((await database!.db.select().from(mcpConfig).where(eq(mcpConfig.resourceId, entry.id))).length).toBe(2);
    expect((await send(`/api/mcp/${entry.id}`, { revision: current.revision }, "DELETE")).status).toBe(200);
    expect(await database!.db.select().from(mcpConfig).where(eq(mcpConfig.resourceId, entry.id))).toEqual([]);
    expect(sessions.size).toBe(0);
    expect((await request(app, `/api/v1/runtime/mcp/${version.id}`, { bearer: "device", body: init })).status).toBe(403);
    expect((await send(`/api/mcp/${entry.id}`, { revision: current.revision }, "DELETE")).status).toBe(200);
  } finally { await mcp.close(); upstream.stop(true); }
});

test.skipIf(!database)("MCP deletion cancels an in-flight connection test and cannot resurrect its secret or result", async () => {
  const { identity, cookie, request } = await enterpriseFixture(database!.db);
  let arrived!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { arrived = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const body = await req.json();
    arrived();
    await blocked;
    return Response.json({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-03-26",
      capabilities: { tools: {} }, serverInfo: { name: "blocked", version: "1" } } });
  } });
  const mcp = createMcpModule({ db: database!.db, identity, access: async () => null, secret: "deletion-test-secret" });
  const app = createApp(identity.plugin, mcp.plugin);
  try {
    const entry = (await (await request(app, "/api/mcp", { cookie, body: { key: "pending-" + crypto.randomUUID(), name: "Pending",
      definition: { transport: "http", url: upstream.url.href, bearer: "in-flight-secret" } } })).json()).data;
    const testing = request(app, `/api/mcp/${entry.id}/test`, { cookie, body: { revision: entry.revision } });
    await started;
    const deleted = await request(app, `/api/mcp/${entry.id}`, { cookie, method: "DELETE", body: { revision: entry.revision } });
    expect(deleted.status).toBe(200);
    expect((await testing).status).toBe(404);
    expect(await database!.db.select().from(mcpConfig).where(eq(mcpConfig.resourceId, entry.id))).toEqual([]);
  } finally { release(); await mcp.close(); upstream.stop(true); }
});
