import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const container = process.argv.includes("--container");
const manifest = JSON.parse(await readFile("manifest.json"));
assert.equal(manifest.description, "合同助手");
const names = ["@mothership/dsh-appearance", "@local/z-contract", "@local/a-terms"];
assert.deepEqual(manifest.plugins.map(p => p.name), names);
const turns = [], methods = [];
const plan = [
  { name: "skill", args: { name: "contract-review" } },
  { name: "mcp__terms__lookup", args: { clause: "payment" } },
];
const upstream = createServer(async (req, res) => {
  if (req.method !== "POST") return res.writeHead(405).end();
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks));
  if (req.url === "/mcp") {
    methods.push(body.method);
    if (body.id === undefined) return res.writeHead(202).end();
    const result = {
      initialize: { protocolVersion: body.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "terms", version: "1" } },
      "tools/list": { tools: [{ name: "lookup", description: "Look up terms", inputSchema: {
        type: "object", properties: { clause: { type: "string" } }, required: ["clause"],
      } }] },
      "tools/call": { content: [{ type: "text", text: body.params?.arguments?.clause === "payment" ? "PAYMENT_DUE_30" : "not found" }] },
    }[body.method];
    const reply = result ? { result } : { error: { code: -32601, message: "Unsupported method" } };
    return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: body.id, ...reply }));
  }
  if (req.url !== "/v1/chat/completions") return res.writeHead(404).end();
  const contract = body.tools?.length && JSON.stringify(body.messages).includes("CONTRACT_PROBE");
  if (contract) turns.push(body);
  const step = contract && plan[turns.length - 1];
  const delta = step ? { tool_calls: [{ index: 0, id: "call_" + turns.length, type: "function",
    function: { name: step.name, arguments: JSON.stringify(step.args) } }] } : { content: "Contract check complete." };
  const event = { id: "chatcmpl-contract", model: body.model, created: 1, object: "chat.completion.chunk",
    choices: [{ index: 0, delta, finish_reason: step ? "tool_calls" : "stop" }] };
  res.writeHead(200, { "content-type": "text/event-stream" }).end("data: " + JSON.stringify(event) + "\n\ndata: [DONE]\n\n");
});

upstream.listen(31989, "127.0.0.1");
await once(upstream, "listening");
let child;
async function until(read, message) {
  const end = Date.now() + 60000;
  do {
    assert.equal(child.exitCode, null, "DSH stopped");
    const value = await read();
    if (value) return value;
    await sleep(200);
  } while (Date.now() < end);
  assert.fail(message + "; model turns " + turns.length + ", MCP " + methods.join(","));
}
try {
  execFileSync("./install.sh", { stdio: "inherit" });
  // Only write to a fresh test installation. No model credential is sent to the packager.
  await writeFile("data/home/.credentials.yaml", "version: 1\nrefs:\n  CONTRACT_FIXTURE: dummy\n", { flag: "wx", mode: 0o600 });
  await writeFile("data/home/cordis.patch.yml", JSON.stringify([
    { id: "llm-pi-ai", config: { providers: { fixture: {
      api: "openai-completions", apiKeyEnv: "CONTRACT_FIXTURE", baseURL: "http://127.0.0.1:31989/v1", models: [{ id: "contract" }],
    } } } },
    { id: "agent-default-model", config: { provider: "fixture", model: "contract" } },
  ]), { flag: "wx" });
  execFileSync("./install.sh", { stdio: "inherit" });
  const profile = "data/home/profiles/web";
  const pkg = JSON.parse(await readFile(profile + "/package.json"));
  assert.deepEqual(pkg.dsh.profile.bundles.slice(-3), names);
  const template = profile + "/node_modules/@local/z-contract/skills/contract-review/templates/terms.md";
  assert.equal(await readFile(template, "utf8"), "PAYMENT_TEMPLATE");
  child = container ? spawn("node", ["deploy.mjs", "container"], { stdio: "inherit" })
    : spawn("./start.sh", { stdio: "inherit" });
  const url = await until(() => readFile("data/launch.url", "utf8").catch(() => null), "Web not ready");
  assert.equal((await stat("data/launch.url")).mode & 0o777, 0o600);
  const launch = new URL(url);
  if (container) {
    launch.hostname = Object.values(networkInterfaces()).flat().find(ip => ip.family === "IPv4" && !ip.internal).address;
    launch.port = "3080";
  }
  const origin = launch.origin;
  const auth = await fetch(launch, { redirect: "manual" });
  assert.equal(auth.status, 303);
  const cookie = auth.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
  const html = await (await fetch(origin, { headers: { cookie } })).text();
  for (const text of ["NET_30", "Contract Desk", "@local/z-contract", "@mothership/dsh-appearance"]) assert(html.includes(text), text);
  assert(!html.includes("@mothership/dsh-workbench") && !html.includes("@mothership/dsh-app-export"));
  async function rpc(method, request) {
    const res = await fetch(origin + "/api/" + method, { method: "POST", headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify({ type: "client-request", rpcId: crypto.randomUUID(), method, payload: { args: { request } } }) });
    assert.equal(res.status, 200, method);
    const { result } = await res.json();
    assert(result.ok, method + " " + result.error?.code);
    return result.value;
  }
  const { sessionId } = await rpc("session/create", { cwd: resolve("data/workspace"), agentPreset: "contract" });
  const { skills } = await rpc("skills/list", { sessionId });
  assert(skills.some(skill => skill.name === "contract-review"));
  await rpc("session/prompt", { sessionId, requestId: crypto.randomUUID(), mode: "queue", content: [{ type: "text", text: "CONTRACT_PROBE" }] });
  await until(() => turns.length >= 3, "Missing model round trip");
  assert(JSON.stringify(turns[0].messages.filter(m => m.role === "system")).includes("CONTRACT_REVIEWER"));
  for (const { name } of plan) assert(turns[0].tools.some(tool => tool.function.name === name), name);
  assert(JSON.stringify(turns[1].messages).includes("CONTRACT_SKILL_BODY"));
  assert(JSON.stringify(turns[2].messages).includes("PAYMENT_DUE_30"));
  for (const method of ["initialize", "tools/list", "tools/call"]) assert(methods.includes(method));
  console.log("PASS: native Web, ordered patch, contract preset, packaged skill and local MCP tool with simulated model.");
  if (process.argv.includes("--hold")) await sleep(120000);
} finally {
  child?.kill("SIGTERM");
  upstream.closeAllConnections();
  upstream.close();
}
