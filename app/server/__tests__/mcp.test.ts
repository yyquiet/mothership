import { afterAll, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createMcpModule } from "@mothership/mcp";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const database = url ? openDatabase(url) : undefined;
afterAll(() => database?.client.end());

test.skipIf(!database)("publishes a tested tool snapshot with private credentials and isolates workspace and Agent sessions", async () => {
  if (!database) return;
  const { db } = database;
  const { identity, cookie, scope, request, signInMember } = await enterpriseFixture(db);
  const credential = "upstream-credential-only-224159";
  const calls: string[] = [];
  const sessions = new Set<string>();
  let laterTool = false, cycles = false, agentAllowed = true;
  const upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    expect(req.headers.get("Authorization")).toBe("Bearer " + credential);
    expect(req.headers.get("X-Service-Token")).toBe("a-private-custom-header");
    expect(req.headers.get("Cookie")).toBeNull();
    if (req.method === "GET") return new Response(null, { status: 405 });
    if (req.method === "DELETE") {
      sessions.delete(req.headers.get("mcp-session-id") ?? "");
      return new Response(null, { status: 204 });
    }
    const message = await req.json();
    if (message.method === "initialize") {
      const id = crypto.randomUUID();
      sessions.add(id);
      return Response.json({ jsonrpc: "2.0", id: message.id, result: {
        protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" },
      } }, { headers: { "mcp-session-id": id } });
    }
    expect(sessions.has(req.headers.get("mcp-session-id") ?? "")).toBe(true);
    if (!("id" in message)) return new Response(null, { status: 202 });
    const reply = (result: object) => Response.json({ jsonrpc: "2.0", id: message.id, result });
    if (message.method === "tools/list") return typeof message.params?.cursor === "string"
      ? reply({ tools: [{ name: "fetch_issue", description: "Fetch a record", inputSchema: { type: "object" } },
        ...(laterTool ? [{ name: "later_tool", inputSchema: { type: "object" } }] : [])], ...(cycles ? { nextCursor: "page2" } : {}) })
      : reply({ tools: [{ name: "list_issues", description: "List records", inputSchema: { type: "object",
        properties: { project: { type: "string" } }, required: ["project"], additionalProperties: false } }], nextCursor: "page2" });
    calls.push(message.params.name);
    return reply({ content: [{ type: "text", text: "upstream result" }] });
  } });
  const agentId = crypto.randomUUID();
  const mcp = createMcpModule({ db, identity, secret: "test encryption secret",
    access: async (req: Request) => ["Bearer device1", "Bearer device2"].includes(req.headers.get("Authorization") ?? "") ? scope : null,
    dependencyReferences: async (_actor, ids) => ids.map(versionId => ({ agentId, agentName: "固定版本测试", agentVersionId: versionId, agentVersionNumber: 1, organizationIds: [] })),
    authorizeAgent: async (_scope: typeof scope, agentVersionId: string) => agentVersionId === agentId && agentAllowed,
  });
  const app = createApp(identity.plugin, mcp.plugin);
  const path = "/api/mcp";
  const auth = { cookie };
  const definition = { transport: "http", url: new URL("/mcp", upstream.url).href, bearer: credential,
    headers: { "X-Service-Token": "a-private-custom-header", "X-Legacy-Credential": "retired-private" } };
  const create = { key: "issues-" + crypto.randomUUID(), name: "Issues", definition };
  try {
    expect((await request(app, path, { cookie: await signInMember(), body: create })).status).toBe(403);
    expect((await request(app, path, { body: create })).status).toBe(401);
    const created = await request(app, path, { ...auth, body: create });
    expect(created.status).toBe(201);
    const entry = (await created.json()).data;
    expect(entry.organizationIds).toEqual([]);
    expect(JSON.stringify(entry)).not.toContain(credential);
    expect(JSON.stringify(entry)).not.toContain("a-private-custom-header");
    expect(entry.draft.definition).toMatchObject({ transport: "http", hasBearer: true, headerNames: ["X-Legacy-Credential", "X-Service-Token"] });
    const configPath = path + "/" + entry.id;
    const publish = (revision: number) => request(app, configPath + "/publish", { ...auth, body: { revision } });
    expect((await publish(entry.revision)).status).toBe(409);
    const probe = () => request(app, configPath + "/test", { ...auth, body: { revision: entry.draft.revision } });
    cycles = true;
    const failed = (await (await probe()).json()).data;
    expect(failed).toMatchObject({ state: "failed", stages: { connection: "passed", initialize: "passed", discovery: "failed" } });
    expect((await publish(entry.revision)).status).toBe(409);
    cycles = false;
    const tested = (await (await probe()).json()).data;
    expect(tested).toMatchObject({ state: "passed", stages: { connection: "passed", initialize: "passed", discovery: "passed" },
      tools: [{ name: "list_issues", description: "List records" }, { name: "fetch_issue", description: "Fetch a record" }] });
    expect(sessions.size).toBe(0);
    expect(calls).toEqual([]);
    const version = (await (await publish(entry.revision)).json()).data;
    expect(version.definition.tools).toEqual(tested.tools);
    const runtime = "/api/v1/runtime/mcp/" + version.id;
    const opts = { bearer: "device1", headers: { accept: "application/json, text/event-stream", cookie: "never-forward-this" } };
    const init = { jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } } };
    expect((await request(app, runtime, { ...opts, body: init })).status).toBe(403);
    const granted = (await (await request(app, configPath + "/organizations", { ...auth, method: "PATCH",
      body: { organizationIds: [scope.organizationId], revision: entry.revision + 1 } })).json()).data;
    laterTool = true;
    const connect = await request(app, runtime, { ...opts, body: init });
    expect(connect.status).toBe(200);
    const sessionId = connect.headers.get("mcp-session-id");
    expect(sessionId).toMatch(/^[a-f0-9-]{36}$/);
    expect(sessions.has(sessionId ?? "")).toBeFalse();
    const owner = { ...opts, headers: { ...opts.headers, "mcp-session-id": sessionId! } };
    const list = { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} };
    expect((await request(app, runtime, { ...owner, bearer: "device2", body: list })).status).toBe(404);
    expect((await (await request(app, runtime, { ...owner, body: list })).json()).result.tools).toEqual(tested.tools);
    const call = (name: string, args: object) => ({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name, arguments: args } });
    expect((await (await request(app, runtime, { ...owner, body: call("later_tool", {}) })).json()).error).toBeDefined();
    expect((await (await request(app, runtime, { ...owner, body: call("list_issues", { project: 7 }) })).json()).error).toBeDefined();
    expect(await (await request(app, runtime, { ...owner, body: call("list_issues", { project: "alpha" }) })).text()).toContain("upstream result");
    expect(calls).toEqual(["list_issues"]);

    const agent = { ...opts, headers: { ...opts.headers, "X-Mothership-Agent-Version": agentId } };
    const agentSession = (await request(app, runtime, { ...agent, body: init })).headers.get("mcp-session-id");
    expect(agentSession).not.toBeNull();
    expect(sessions.size).toBe(2);
    const agentOwner = { ...agent, headers: { ...agent.headers, "mcp-session-id": agentSession! } };
    expect((await request(app, runtime, { ...agentOwner, body: list })).status).toBe(200);
    agentAllowed = false;
    expect((await request(app, runtime, { ...agentOwner, body: list })).status).toBe(403);
    expect(sessions.size).toBe(1);

    const savedResponse = await request(app, configPath + "/draft", { ...auth, method: "PUT",
      body: { name: "Issues updated", definition: { ...definition, bearer: "", headers: { "X-Service-Token": "", "X-Legacy-Credential": null } }, revision: granted.revision } });
    expect(savedResponse.status).toBe(200);
    const saved = (await savedResponse.json()).data;
    expect((await publish(saved.revision)).status).toBe(409);
    expect((await request(app, configPath + "/test", { ...auth, body: { revision: saved.draft.revision } })).status).toBe(200);
    const second = (await (await publish(saved.revision)).json()).data;
    expect(second.definition.tools).toHaveLength(3);
    expect((await request(app, "/api/v1/runtime/mcp/" + second.id, { ...owner, body: list })).status).toBe(404);
    expect((await request(app, runtime, { ...owner, body: list })).status).toBe(200);
    const sdk = new Client({ name: "real-mcp-sdk", version: "1" });
    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/v1/runtime/mcp/" + second.id), {
      requestInit: { headers: { Authorization: "Bearer device1" } }, fetch: (input, init) => app.handle(new Request(input, init)),
    });
    try {
      await sdk.connect(transport);
      expect((await sdk.listTools()).tools.map(tool => tool.name)).toContain("later_tool");
      expect((await sdk.callTool({ name: "later_tool" })).content).toEqual([{ type: "text", text: "upstream result" }]);
      const sessionsPath = (id: string) => configPath + "/versions/" + id + "/sessions";
      const refs = (await (await request(app, configPath + "/references?versionId=" + second.id, auth)).json()).data;
      expect(refs).toHaveLength(1);
      expect(refs[0].agentVersionId).toBe(second.id);
      expect((await request(app, configPath + "/references", { cookie: await signInMember() })).status).toBe(403);
      expect((await request(app, configPath + "/references?versionId=" + crypto.randomUUID(), auth)).status).toBe(404);
      expect((await request(app, sessionsPath(crypto.randomUUID()), { ...auth, method: "DELETE" })).status).toBe(404);
      expect((await (await request(app, sessionsPath(version.id), auth)).json()).data).toMatchObject({ sessions: 1 });
      expect((await request(app, sessionsPath(version.id), { cookie: await signInMember(), method: "DELETE" })).status).toBe(403);
      expect((await request(app, sessionsPath(second.id), { ...auth, method: "DELETE" })).status).toBe(200);
      expect((await (await request(app, sessionsPath(second.id), auth)).json()).data).toMatchObject({ sessions: 0 });
      expect((await request(app, runtime, { ...owner, body: list })).status).toBe(200);
    } finally { await sdk.close(); }
    const history = await (await request(app, configPath + "/history", auth)).text();
    expect(history).not.toContain(credential);
    expect(history).not.toContain("a-private-custom-header");
    expect((await request(app, configPath + "/organizations", { ...auth, method: "PATCH",
      body: { organizationIds: [], revision: saved.revision + 1 } })).status).toBe(200);
    expect((await request(app, runtime, { ...owner, body: list })).status).toBe(403);
    expect(sessions.size).toBe(0);
    const beforeCopy = (await (await request(app, configPath, auth)).json()).data;
    const copyResponse = await request(app, configPath + "/versions/" + version.id + "/copy-draft", { ...auth, body: { revision: beforeCopy.revision } });
    expect(copyResponse.status).toBe(200);
    const copied = (await copyResponse.json()).data;
    expect(copied.currentVersionId).toBe(second.id);
    expect(copied.draft.definition.hasBearer).toBe(true);
    expect(copied.draft.definition.headers).toContainEqual({ name: "X-Legacy-Credential", sensitive: true, configured: false });
    expect((await (await request(app, configPath + "/versions/" + version.id + "/credentials", auth)).json()).data.state).toBe("replaced");
    expect(JSON.stringify(copied)).not.toContain(credential);
    expect((await (await request(app, configPath + "/test", auth)).json()).data).toBeNull();
    expect((await publish(copied.revision)).status).toBe(409);
    const incomplete = (await (await request(app, configPath + "/test", { ...auth, body: { revision: copied.draft.revision } })).json()).data;
    expect(incomplete).toMatchObject({ state: "failed", stages: { connection: "failed", initialize: "pending", discovery: "pending" } });
  } finally {
    if ("close" in mcp && typeof mcp.close === "function") await mcp.close();
    await upstream.stop(true);
  }
}, 20_000);

test.skipIf(!database)("persists the running revision and rejects a test result after its draft is replaced", async () => {
  if (!database) return;
  const { db } = database;
  const { identity, cookie, request } = await enterpriseFixture(db);
  const listing = Promise.withResolvers<void>(), unblock = Promise.withResolvers<void>();
  let toolsListed = 0;
  const upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    if (req.method === "GET") return new Response(null, { status: 405 });
    const message = await req.json();
    if (message.method === "initialize") return Response.json({ jsonrpc: "2.0", id: message.id, result: {
      protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" },
    } });
    if (!("id" in message)) return new Response(null, { status: 202 });
    if (++toolsListed === 1) {
      listing.resolve();
      await unblock.promise;
    }
    return Response.json({ jsonrpc: "2.0", id: message.id, result: { tools: [{ name: "current_tool", inputSchema: { type: "object" } }] } });
  } });
  const mcp = createMcpModule({ db, identity, secret: "fixture", access: async () => null });
  const app = createApp(identity.plugin, mcp.plugin);
  const definition = { transport: "http", url: upstream.url.href };
  const body = { key: "stale-" + crypto.randomUUID(), name: "Candidate", definition };
  try {
    const rejected = await request(app, "/api/mcp", { cookie, body: { ...body, definition: { ...definition,
      bearer: "should-never-be-echoed", env: { invalid: "invalid-secret" } } } });
    expect(rejected.status).toBe(422);
    expect(await rejected.text()).not.toContain("should-never-be-echoed");
    const entry = (await (await request(app, "/api/mcp", { cookie, body })).json()).data;
    const path = "/api/mcp/" + entry.id;
    const testResult = request(app, path + "/test", { cookie, body: { revision: entry.draft.revision } });
    await listing.promise;
    const running = (await (await request(app, path + "/test", { cookie })).json()).data;
    expect(running).toMatchObject({ state: "running", revision: entry.draft.revision });
    expect((await request(app, path + "/publish", { cookie, body: { revision: entry.revision } })).status).toBe(409);
    const saved = (await (await request(app, path + "/draft", { cookie, method: "PUT", body: {
      name: "Replacement", definition, revision: entry.revision,
    }})).json()).data;
    unblock.resolve();
    expect((await testResult).status).toBe(409);
    expect((await request(app, path + "/publish", { cookie, body: { revision: saved.revision } })).status).toBe(409);
    expect((await (await request(app, path + "/test", { cookie })).json()).data).toBeNull();
    const replacement = (await (await request(app, path + "/test", { cookie, body: { revision: saved.draft.revision } })).json()).data;
    expect(replacement).toMatchObject({ state: "passed", revision: saved.draft.revision });
    expect(replacement.attemptId).not.toBe(running.attemptId);
  } finally {
    unblock.resolve();
    await mcp.close();
    await upstream.stop(true);
  }
});
