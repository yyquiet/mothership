import { afterAll, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createMcpModule } from "@mothership/mcp";
import { createToolSandboxRuntime } from "@mothership/sandboxes";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";

const { MOTHERSHIP_TEST_DATABASE_URL: dbUrl, MOTHERSHIP_MCP_LIVE_CLUSTER_URL: clusterUrl,
  MOTHERSHIP_MCP_LIVE_CLUSTER_KEY: key, MOTHERSHIP_MCP_LIVE_IMAGE: runnerImage,
  MOTHERSHIP_MCP_LIVE_POOL: poolId = "tool-default" } = process.env;
const database = dbUrl && clusterUrl && key && runnerImage ? openDatabase(dbUrl) : undefined;
afterAll(() => database?.client.end());

const program = `
  const readline = require("node:readline");
  const os = require("node:os");
  readline.createInterface({ input: process.stdin }).on("line", line => {
    const message = JSON.parse(line);
    if (!("id" in message)) return;
    const result = message.method === "initialize" ?
      { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "stdio", version: "1" } } :
      message.method === "tools/list" ?
        { tools: [{ name: "echo", description: "Echo from an isolated tool sandbox", inputSchema: { type: "object",
          properties: { text: { type: "string" } }, required: ["text"] } }] } :
        { content: [{ type: "text", text: (process.env.FIXTURE_KEY ? "configured:" : "missing:") +
          os.hostname() + ":" + message.params.arguments.text }] };
    console.log(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
  });
`;

test.skipIf(!database)("uses live Cluster tool sandboxes for stdio and retries release with the original allocation ID", async () => {
  if (!database || !clusterUrl || !key || !runnerImage) return;
  const { db } = database;
  const { identity, cookie, scope, request } = await enterpriseFixture(db);
  const cluster = createToolSandboxRuntime({ url: new URL(clusterUrl), key, poolId, leaseSeconds: 180 });
  const allocations: string[] = [];
  const retryRemovals = new Set<string>();
  const mcp = createMcpModule({ db, identity, secret: "MCP live test local secret", runnerImage,
    access: async (request: Request) => request.headers.get("Authorization") === "Bearer fixture-workspace" ? scope : null,
    toolRuntime: {
      ...cluster,
      launch: async (input) => {
        allocations.push(input.id);
        if (allocations.length === 1) {
          await cluster.launch(input);
          throw new Error("simulated lost allocation acknowledgment");
        }
        return cluster.launch(input);
      },
      remove: async id => {
        if (allocations[0] === id && !retryRemovals.has(id)) { retryRemovals.add(id); return false; }
        return cluster.remove(id);
      },
    },
  });
  const app = createApp(identity.plugin, mcp.plugin);
  const secret = "tool-secret-fixture-" + crypto.randomUUID();
  const definition = { transport: "stdio", environment: "default", command: "node", args: ["-e", program], env: { FIXTURE_KEY: secret } };
  const clients: { client: Client; transport: StreamableHTTPClientTransport }[] = [];
  const connect = async (versionId: string) => {
    const client = new Client({ name: "fixture", version: "1" });
    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/v1/runtime/mcp/" + versionId), {
      requestInit: { headers: { Authorization: "Bearer fixture-workspace" } },
      fetch: (input, init) => app.handle(new Request(input, init)),
    });
    clients.push({ client, transport });
    await client.connect(transport);
    return client;
  };
  try {
    const created = await request(app, "/api/mcp", { cookie, body: { key: "stdio-" + crypto.randomUUID(), name: "Stdio sandbox", definition } });
    expect(created.status).toBe(201);
    const createdText = await created.text();
    expect(createdText).not.toContain(secret);
    expect(createdText).not.toContain(program);
    const entry = JSON.parse(createdText).data;
    const base = "/api/mcp/" + entry.id;
    const report = (await (await request(app, base + "/test", { cookie, body: { revision: entry.draft.revision } })).json()).data;
    expect(report).toMatchObject({ state: "passed", stages: { connection: "passed", initialize: "passed", discovery: "passed" } });
    expect(allocations).toHaveLength(1);
    expect(await cluster.get(allocations[0]!)).not.toBeNull();
    await mcp.reconcile();
    expect(await cluster.get(allocations[0]!)).toBeNull();
    const version = (await (await request(app, base + "/publish", { cookie, body: { revision: entry.revision } })).json()).data;
    const grant = (await (await request(app, base + "/organizations", { cookie, method: "PATCH",
      body: { organizationIds: [scope.organizationId], revision: entry.revision + 1 } })).json()).data;
    const first = await connect(version.id), second = await connect(version.id);
    expect(allocations).toHaveLength(3);
    expect((await first.listTools()).tools.map(({ name }) => name)).toEqual(["echo"]);
    const params = { name: "echo", arguments: { text: "literal arg; no shell" } };
    const firstCall = await first.callTool(params), secondCall = await second.callTool(params);
    expect(JSON.stringify(firstCall)).toContain("configured:");
    expect(JSON.stringify(firstCall)).toContain("literal arg; no shell");
    expect(firstCall).not.toEqual(secondCall);
    await clients[0]!.transport.terminateSession();
    expect(await cluster.get(allocations[1]!)).toBeNull();
    expect(await cluster.get(allocations[2]!)).not.toBeNull();
    expect((await request(app, base + "/organizations", { cookie, method: "PATCH",
      body: { organizationIds: [], revision: grant.revision } })).status).toBe(200);
    await mcp.reconcile();
    expect(await cluster.get(allocations[2]!)).toBeNull();

    const draft = (await (await request(app, base + "/draft", { cookie, method: "PUT", body: {
      name: "Stdio sandbox", revision: grant.revision + 1, definition: { ...definition, command: "/no-such-mcp-executable" },
    }})).json()).data;
    const failed = (await (await request(app, base + "/test", { cookie, body: { revision: draft.draft.revision } })).json()).data;
    expect(failed).toMatchObject({ state: "failed", stages: { connection: "failed", initialize: "pending", discovery: "pending" } });
    expect(allocations).toHaveLength(4);
    expect(await cluster.get(allocations[3]!)).toBeNull();
    expect((await request(app, base + "/publish", { cookie, body: { revision: draft.revision } })).status).toBe(409);
  } finally {
    await Promise.allSettled(clients.map(({ client }) => client.close()));
    await mcp.close();
    await Promise.allSettled(allocations.map(id => cluster.remove(id)));
  }
}, 180_000);
