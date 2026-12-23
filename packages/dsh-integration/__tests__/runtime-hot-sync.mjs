import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";

const empty = { format: 1, defaultModel: null, models: [], directSkillIds: [], skills: [], mcp: [], agents: [] };
const [model, skill, mcp, agent, blockedAgent, reservedMcp] = Array.from({ length: 6 }, () => crypto.randomUUID());
const modelKey = "example";
const workspaceToken = "probe-token";
const virtualKeys = ["sk-probe-first", "sk-probe-rotated"];
let manifest = empty;
let failRead = false;
let failMcp = true;
let manifestReads = 0;
let imageProbe = false;
const retryProbe = process.argv.includes("--retry");
let outageStarted;
const hasImage = body => body.messages.some(message => Array.isArray(message.content) && message.content.some(part => part.type === "image_url"));
const imagePath = "/data/workspace/mothership-image-capability-probe.png";
const seen = { model: [], authorization: [], mcp: [] };

const upstream = createServer(async (req, res) => {
  if (outageStarted && Date.now() - outageStarted < 32_000) return res.writeHead(503).end();
  const json = (value) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(value));
  const isModelRequest = req.url === "/api/v1/runtime/models/" + model + "/chat/completions";
  const credentials = isModelRequest ? [workspaceToken, ...virtualKeys] : [workspaceToken];
  if (!credentials.some((token) => req.headers.authorization === "Bearer " + token)) return res.writeHead(401).end();
  if (req.url === "/api/v1/runtime/manifest") {
    manifestReads++;
    return failRead ? res.writeHead(503).end() : json({ data: manifest, requestId: crypto.randomUUID() });
  }
  if (req.method === "GET") return res.writeHead(405).end();
  if (req.method === "DELETE") return res.writeHead(204).end();
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks));
  if (isModelRequest) {
    seen.model.push(body);
    seen.authorization.push(req.headers.authorization);
    const tool = body.tools?.find((entry) => entry.function.name.endsWith(imageProbe ? "read_image" : "__probe_status"))?.function;
    const call = tool && !body.messages.some((entry) => entry.role === "tool");
    const delta = call ? { tool_calls: [{ index: 0, id: "call_probe", type: "function",
      function: { name: tool.name, arguments: JSON.stringify(imageProbe ? { file_path: imagePath } : {}) } }] } : { content: "Probe complete" };
    const response = { id: "chatcmpl-probe", model: body.model, created: 1,
      object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: call ? "tool_calls" : "stop" }] };
    if (retryProbe && !outageStarted && body.messages.some(row => row.role === "tool")) {
      response.choices[0] = { index: 0, delta: { content: "Interrupted" }, finish_reason: null };
      res.writeHead(200, { "Content-Type": "text/event-stream" }).write("data: " + JSON.stringify(response) + "\n\n");
      await sleep(200);
      outageStarted = Date.now();
      res.destroy();
      return;
    }
    return res.writeHead(200, { "Content-Type": "text/event-stream" }).end("data: " + JSON.stringify(response) + "\n\ndata: [DONE]\n\n");
  }
  if (req.url === "/api/v1/runtime/mcp/" + reservedMcp && failMcp) return res.writeHead(503).end();
  if (req.url === "/api/v1/runtime/mcp/" + mcp || req.url === "/api/v1/runtime/mcp/" + reservedMcp) {
    seen.mcp.push(body.method);
    if (body.id === undefined) return res.writeHead(202).end();
    const result = body.method === "initialize"
      ? { protocolVersion: body.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "probe", version: "1" } }
      : body.method === "tools/list"
        ? { tools: [{ name: "probe_status", description: "Read probe status", inputSchema: { type: "object" } }] }
        : { content: [{ type: "text", text: "Test tool result" }] };
    return json({ jsonrpc: "2.0", id: body.id, result });
  }
  res.writeHead(404).end();
});

const address = Object.values(networkInterfaces()).flat().find((entry) => entry.family === "IPv4" && !entry.internal).address;
const key = "p".repeat(43);
await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
const child = spawn("node", ["/opt/mothership/relay.mjs"], {
  stdio: ["ignore", "ignore", "inherit"],
  env: { ...process.env, MOTHERSHIP_RELAY_KEY: key, MOTHERSHIP_RESOURCE_TOKEN: workspaceToken,
    MOTHERSHIP_RESOURCE_ORIGIN: "http://127.0.0.1:" + upstream.address().port, MOTHERSHIP_SYNC_INTERVAL_MS: "1000" },
});
const relay = "http://" + address + ":3080";
async function until(read, matches, message, timeout = 25_000) {
  const end = Date.now() + timeout;
  let value;
  do {
    value = await read();
    if (matches(value)) return value;
    await sleep(180);
  } while (Date.now() < end);
  assert.fail(message + ": " + JSON.stringify(value));
}
const relayHeaders = { "x-mothership-relay-key": key };
const local = (path, init = {}) => fetch(relay + path, {
  ...init, headers: { ...relayHeaders, ...init.headers }, signal: AbortSignal.timeout(8000),
});
try {
  await until(async () => {
    try { return (await local("/__mothership/ready")).status; }
    catch { return null; }
  }, (value) => value === 204, "DSH readiness");
  const dshPid = () => readFile("/proc/" + child.pid + "/task/" + child.pid + "/children", "utf8");
  const pid = (await dshPid()).trim();
  assert.match(pid, /^\d+$/);
  const { cookie } = await (await local("/__mothership/session", { method: "POST" })).json();
  const rpcResult = async (method, args = {}) => {
    const response = await local("/api/" + method, { method: "POST",
      headers: { "x-mothership-dsh-cookie": cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ type: "client-request", rpcId: crypto.randomUUID(), method, payload: { args } }),
    });
    assert.equal(response.status, 200, method);
    return (await response.json()).result;
  };
  async function rpc(method, args) {
    const result = await rpcResult(method, args);
    assert(result.ok, method + ": " + JSON.stringify(result.error));
    return result.value;
  }
  const presets = async () => (await rpc("agentPresets/list")).presets;
  const catalog = () => rpc("session/modelCatalog");
  const diagnostic = async () => (await local("/__mothership/diagnostic")).json();
  const presetId = "enterprise-" + agent;
  const modelId = "enterprise-" + model;
  const blockedId = "enterprise-" + blockedAgent;
  const { groups: initialGroups, default: initialDefault } = await catalog();
  assert.equal(initialGroups.some((item) => item.id === modelId), false);
  assert.equal((await presets()).some((item) => item.id === presetId), false);
  const entry = (id, key) => ({ id, key, name: key, number: 1 });
  const remote = entry(mcp, "hot-mcp");
  const blocked = entry(reservedMcp, "blocked-mcp");
  const profile = (id, key, remotes) => ({ ...entry(id, key), current: true,
    definition: { model, skills: [skill], mcp: remotes.map((item) => item.id),
      description: "Probe", instructions: "HOT_SYNC_PERSONA" }, mcp: remotes });
  manifest = {
    ...empty, defaultModel: model, models: [{ ...entry(model, modelKey), contextWindow: 64000 }],
    skills: [{ ...entry(skill, "hot-probe"), definition: {
      description: "HOT_SYNC_SKILL", instructions: "Read the small artifact", files: [{ path: "notes/info.txt", text: "probe" }],
    } }],
    directSkillIds: [skill], mcp: [remote, blocked], agents: [profile(agent, "hot-agent", [remote]), profile(blockedAgent, "blocked-agent", [blocked])],
  };
  const published = manifest;
  await until(catalog, ({ groups }) => groups.some((item) => item.id === modelId && item.models.some((row) => row.id === modelKey)), "hot-added model");
  await until(presets, (rows) => rows.some((item) => item.id === presetId && !item.broken), "hot-added Agent");
  assert.equal((await presets()).some((item) => item.id === blockedId), false);
  await until(catalog, ({ default: selected }) => selected?.provider === modelId, "first model becomes the native default");
  failMcp = false;
  await until(presets, (rows) => rows.some((item) => item.id === blockedId && !item.broken), "dependency retries without restart");
  await until(diagnostic, ({ sync }) => sync === "current", "diagnostic only reports an applied snapshot");
  const create = (id) => ({ request: { cwd: "/data/workspace", agentPreset: id } });
  const { sessionId } = await rpc("session/create", create(presetId));
  const prompt = (id, text = "Run the hot resource probe") => rpc("session/prompt", { request: { sessionId: id, requestId: crypto.randomUUID(), mode: "queue",
    content: [{ type: "text", text }] } });
  await prompt(sessionId);
  await until(() => seen.model, (calls) => calls.some((call) => call.messages.some((row) => row.role === "tool")), "inference after MCP call");
  const request = JSON.stringify(seen.model[0]);
  assert(request.includes("HOT_SYNC_PERSONA"));
  assert(request.includes("enterprise-hot-probe-v1"));
  assert(seen.mcp.includes("tools/call"));
  assert.deepEqual(new Set(seen.authorization), new Set(["Bearer " + workspaceToken]));

  if (retryProbe) {
    const events = await until(async () => {
      const page = await rpc("session/events", { request: { address: { kind: "session", sessionId } } });
      return page.records.map(row => row.event);
    }, rows => rows.some(row => row.type === "turn/end"), "turn after model interruption", 65_000);
    const retries = events.filter(row => row.type === "llm/retry");
    console.log("Model retry codes", retries.map(row => row.data.failure.code));
    assert(retries.length > 5);
    assert(events.some(row => JSON.stringify(row.data).includes("Probe complete")));
    assert.equal(events.filter(row => row.type === "turn/start").length, 1);
    assert.equal(seen.mcp.filter(method => method === "tools/call").length, 1);
    assert(seen.model.at(-1).messages.some(row => row.role === "tool"));
    console.log("PASS: one prompt and one MCP call, recovered after", Date.now() - outageStarted, "ms");
  }

  for (const [version, credential] of virtualKeys.entries()) {
    const reads = manifestReads;
    const firstCall = seen.model.length;
    manifest = { ...manifest, models: [{ ...manifest.models[0], credential }] };
    await until(() => manifestReads, (count) => count >= reads + 2, "poll completed the credential sync");
    await until(diagnostic, ({ sync }) => sync === "current", "credential snapshot applied");
    const { groups, default: selected } = await catalog();
    assert.deepEqual(selected, { provider: modelId, model: modelKey });
    assert.deepEqual(groups.filter((item) => item.id !== modelId), initialGroups);
    const text = "Continue the running session after credential sync " + version;
    await prompt(sessionId, text);
    const callIndex = await until(() => seen.model.findIndex((call, index) => index >= firstCall && call.messages.some((row) =>
      row.role === "user" && JSON.stringify(row.content).includes(text))), (index) => index >= 0, "model requested after credential sync");
    assert.equal(seen.authorization[callIndex], "Bearer " + credential);
  }

  async function imageCapability(enabled) {
    const reads = manifestReads;
    manifest = { ...manifest, models: [{ ...manifest.models[0], supportsImages: enabled }] };
    await until(() => manifestReads, count => count >= reads + 2, "poll completed the image capability update");
    await until(diagnostic, ({ sync }) => sync === "current", "image capability snapshot applied");
  }
  await imageCapability(true);
  await writeFile(imagePath, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
  imageProbe = true;
  const imageSession = await rpc("session/create", create(presetId));
  await prompt(imageSession.sessionId, "Read the image capability probe with read_image.");
  const imageRequest = await until(() => seen.model.find(hasImage), Boolean, "read_image reaches the upstream model");
  const imagePart = imageRequest.messages.flatMap(message => Array.isArray(message.content) ? message.content : []).find(part => part.type === "image_url");
  assert.match(imagePart.image_url.url, /^data:image\/(png|jpeg|webp);base64,/);
  await imageCapability(false);
  const beforeDenied = seen.model.length;
  const textSession = await rpc("session/create", create(presetId));
  await prompt(textSession.sessionId, "Read the image after image input was disabled.");
  const deniedRequest = await until(() => seen.model.slice(beforeDenied).find(call => call.messages.some(message => message.role === "tool")),
    Boolean, "read_image reports the withdrawn capability");
  assert.match(JSON.stringify(deniedRequest.messages), /does not declare image input/);
  assert.equal(seen.model.slice(beforeDenied).some(hasImage), false);
  imageProbe = false;

  const nextAgent = crypto.randomUUID();
  const nextPreset = "enterprise-" + nextAgent;
  const oldAgent = { ...manifest.agents[0], current: false };
  manifest = { ...manifest, mcp: [], agents: [oldAgent, {
    ...profile(nextAgent, "hot-agent", []), number: 2,
    definition: { model, description: "Probe v2", instructions: "HOT_SYNC_PERSONA_V2" },
  }] };
  await until(presets, (rows) => rows.some((item) => item.id === nextPreset && !item.broken) &&
    rows.some((item) => item.id === presetId && item.name.includes("历史版本") && !item.broken), "new and scoped historical presets");
  manifest = { ...manifest, directSkillIds: [skill], mcp: [remote], agents: [manifest.agents[1]] };
  await until(presets, (rows) => rows.some((item) => item.id === nextPreset) &&
    !rows.some((item) => item.id === presetId), "withdraw historical Agent and Skill");
  await until(diagnostic, ({ sync }) => sync === "current", "apply release");
  const nextSession = await rpc("session/create", create(nextPreset));
  await prompt(nextSession.sessionId);
  const nextRequest = await until(() => seen.model.find((call) => JSON.stringify(call.messages).includes("HOT_SYNC_PERSONA_V2")),
    Boolean, "new Agent uses the new composition");
  assert(!JSON.stringify(nextRequest.messages).includes("enterprise-hot-probe-v1"));
  assert(!nextRequest.tools?.some((entry) => entry.function.name.endsWith("__probe_status")), "an Agent cannot see the ordinary MCP directory");
  assert(!JSON.stringify(nextRequest.messages).includes("HOT_SYNC_SKILL"), "an Agent cannot see the ordinary Skill directory");

  const before = manifestReads;
  failRead = true;
  await until(diagnostic, ({ sync }) => sync === "unknown", "unavailable manifest is not treated as revocation");
  await until(() => manifestReads, (reads) => reads > before + 1, "background retry");
  assert((await presets()).some((item) => item.id === nextPreset));
  failRead = false;
  manifest = empty;
  await until(diagnostic, ({ sync }) => sync === "current", "revocations applied");
  assert.equal((await catalog()).groups.some((item) => item.id === modelId), false);
  assert.deepEqual((await catalog()).default, initialDefault);
  assert.equal((await presets()).some((item) => item.id === presetId), false);
  assert.equal((await rpcResult("session/create", create(nextPreset))).ok, false);
  manifest = published;
  await until(catalog, ({ groups }) => groups.some((item) => item.id === modelId), "original model restored");
  await until(presets, (rows) => rows.some((item) => item.id === presetId && !item.broken), "original Agent restored with its dependencies");
  await rpc("session/create", create(presetId));
  assert.equal(seen.model.length >= 2, true);
  assert.equal(child.exitCode, null);
  assert.equal((await dshPid()).trim(), pid, "DSH process was never replaced");
  console.log("PASS: hot-add, withdrawal and restore, dependency recovery, image input and capability updates, inference, and same DSH cookie throughout");
} finally {
  child.kill("SIGTERM");
  upstream.closeAllConnections();
  upstream.close();
}
