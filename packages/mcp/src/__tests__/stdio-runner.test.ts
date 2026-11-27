import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { fileURLToPath } from "node:url";

test("stdio runner requires independent authentication and relays an actual child exchange", async () => {
  const runner = fileURLToPath(new URL("../../runner/mcp-runner.mjs", import.meta.url));
  expect(await Bun.file(runner).exists()).toBeTrue();
  const portProbe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = portProbe.port!;
  await portProbe.stop();
  const key = "fixture-runner-key";
  const child = `
    console.error("authentication failed token=private-from-stderr");
    process.stdin.on("end", () => { process.exitCode = 7; });
    const readline = require("node:readline");
    readline.createInterface({ input: process.stdin }).on("line", line => {
      const msg = JSON.parse(line);
      if (!("id" in msg)) return;
      const result = msg.method === "initialize" ?
        { protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } } :
        msg.method === "tools/list" ? { tools: [{ name: "echo", inputSchema: { type: "object" } }] } :
        { content: [{ type: "text", text: process.env.FIXTURE_VALUE + ":" + msg.params.arguments.value }] };
      console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
    });
  `;
  const config = Buffer.from(JSON.stringify({ command: "node", args: ["-e", child], env: { FIXTURE_VALUE: "isolated" } })).toString("base64");
  const subprocess = Bun.spawn(["node", runner], {
    env: { ...process.env, MOTHERSHIP_MCP_CONFIG: config, MOTHERSHIP_MCP_RUNNER_KEY: key, MOTHERSHIP_MCP_PORT: String(port) },
    stderr: "ignore", stdout: "ignore",
  });
  const url = new URL("http://127.0.0.1:" + port + "/mcp");
  const health = new URL("/health", url);
  const headers = { "X-Mothership-Runner-Key": key };
  const client = new Client({ name: "fixture-client", version: "1" });
  const transport = new StreamableHTTPClientTransport(url, { requestInit: { headers } });
  try {
    let ready = false;
    for (let attempt = 0; attempt < 50; attempt++) {
      const response = await fetch(health, { headers }).catch(() => null);
      if (response?.status === 204) { ready = true; break; }
      await Bun.sleep(50);
    }
    expect(ready).toBeTrue();
    expect((await fetch(health, { headers: { Authorization: "Bearer " + key } })).status).toBe(401);
    await client.connect(transport);
    const report = await fetch(new URL("/diagnostics", url), { headers });
    expect(report.status).toBe(200);
    expect(await report.json()).toMatchObject({ exitCode: null, stderr: ["认证失败"] });
    expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(["echo"]);
    expect((await client.callTool({ name: "echo", arguments: { value: "literal; no shell" } })).content)
      .toEqual([{ type: "text", text: "isolated:literal; no shell" }]);
    await transport.terminateSession();
    expect((await fetch(health, { headers })).status).toBe(424);
    let exitCode: number | null = null;
    for (let attempt = 0; attempt < 50 && exitCode === null; attempt++) {
      exitCode = (await (await fetch(new URL("/diagnostics", url), { headers })).json()).exitCode;
      if (exitCode === null) await Bun.sleep(20);
    }
    expect(exitCode).toBe(7);
  } finally {
    await client.close();
    subprocess.kill();
    await subprocess.exited;
  }
});
