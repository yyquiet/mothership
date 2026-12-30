import assert from "node:assert/strict";
import { createExportProbe } from "./runtime-export-probe.mjs";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const token = "fixture-workspace-bearer";
const relayKey = "s".repeat(43);
const [modelId, secondaryModelId, skillV1, skillV2, mcpA, mcpB, agentV1, agentV2, knowledgeA, knowledgeB] =
  Array.from({ length: 10 }, () => crypto.randomUUID());
const serverName = (id) => "ent_" + id.replaceAll("-", "").slice(0, 27);
const row = (id, key, number = 1) => ({ id, key, name: key, number });
const sha = (data) => createHash("sha256").update(data).digest("hex");
const artifacts = new Map();

function bundle(id, revision) {
  const path = "SKILL.md";
  const bytes = Buffer.from("---\nname: scoped-guide\ndescription: Guide revision " + revision +
    "\n---\n\nEnter the guide. GUIDE_BODY_" + revision + "\n");
  artifacts.set(id, bytes);
  const files = [{ path, size: bytes.length, sha256: sha(bytes) }];
  return { ...row(id, "scoped-guide", revision),
    definition: { format: 1, name: "scoped-guide", description: "Guide revision " + revision,
      totalBytes: bytes.length, files, digest: sha(JSON.stringify(files)) } };
}
const remoteA = row(mcpA, "alpha");
const remoteB = row(mcpB, "beta");
const libraryA = { ...row(knowledgeA, "library-alpha"), kind: "knowledge" };
const libraryB = { ...row(knowledgeB, "library-beta"), kind: "knowledge" };
const preset = (id, revision, skill, remote, current) => ({
  ...row(id, "Scoped Agent", revision), current, mcp: [remote, revision === 1 ? libraryA : libraryB],
  definition: { description: "Scope test", instructions: "ENTERPRISE_PERSONA_" + revision, skills: [skill], mcp: [remote.id], knowledge: [revision === 1 ? knowledgeA : knowledgeB] },
});
let manifest = {
  format: 1, defaultModel: modelId,
  models: [{ ...row(modelId, "default"), contextWindow: 64000 }, { ...row(secondaryModelId, "alternate"), contextWindow: 64000 }],
  skills: [bundle(skillV1, 1), bundle(skillV2, 2)],
  pluginSubmission: true, directSkillIds: [skillV2], mcp: [remoteA, remoteB, libraryA, libraryB],
  agents: [preset(agentV2, 2, skillV2, remoteB, true), preset(agentV1, 1, skillV1, remoteA, false)],
};

const invocations = [];
const completions = new Map();
const scenarios = new Map();
const browser = process.argv.includes("--submission-browser") ? (await import("./submission-browser-fixture.mjs")).submissionBrowserFixture() : null;
const resourceUri = (key) => "resource://" + key + "/info";
const exportProbe = createExportProbe();
const upstream = createServer(async (req, res) => {
  const url = new URL(req.url, "http://fixture");
  const json = (value) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(value));
  const identifier = url.pathname.split("/")[5];
  const personal = url.pathname === "/personal";
  if (browser && url.pathname.startsWith("/api/v1/runtime/plugins/")) return browser.runtime(req,res,token);
  if (!personal && req.headers.authorization !== "Bearer " + token) return res.writeHead(401).end();
  if (url.pathname.startsWith("/api/v1/runtime/app-exports/")) return exportProbe.request(req,res);
  if (url.pathname === "/api/v1/runtime/manifest") return json({ data: manifest, requestId: crypto.randomUUID() });
  if (url.pathname.startsWith("/api/v1/runtime/skills/")) {
    if (!artifacts.has(identifier) || url.searchParams.get("path") !== "SKILL.md") return res.writeHead(404).end();
    return res.writeHead(200, { "Content-Type": "application/octet-stream" }).end(artifacts.get(identifier));
  }
  if (req.method === "GET") return res.writeHead(405).end();
  if (req.method === "DELETE") return res.writeHead(204).end();
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks));
  if (url.pathname.startsWith("/api/v1/runtime/models/")) {
    const label = body.tools?.length && body.messages
      .filter(({ role }) => role === "user")
      .map(({ content }) => (JSON.stringify(content) ?? "").match(/SCOPED_PROBE_[a-z_]+/)?.[0])
      .findLast(Boolean);
    const plan = scenarios.get(label) ?? [];
    const turns = completions.get(label) ?? [];
    turns.push(body);
    if (label) completions.set(label, turns);
    const action = plan[turns.length - 1];
    const tool = action && body.tools?.find(({ function: { name } }) => name === action.name)?.function;
    const delta = tool ? { tool_calls: [{ index: 0, id: "probe_" + turns.length, type: "function",
      function: { name: tool.name, arguments: JSON.stringify(action.args ?? {}) } }] } : { content: "Probe complete" };
    const event = { id: "chatcmpl-probe", model: body.model, created: 1, object: "chat.completion.chunk",
      choices: [{ index: 0, delta, finish_reason: tool ? "tool_calls" : "stop" }] };
    return res.writeHead(200, { "Content-Type": "text/event-stream" }).end("data: " + JSON.stringify(event) + "\n\ndata: [DONE]\n\n");
  }
  const key = identifier === mcpA ? "alpha" : identifier === mcpB ? "beta"
    : identifier === knowledgeA ? "library_alpha" : identifier === knowledgeB ? "library_beta" : personal ? "personal" : undefined;
  if (!key) return res.writeHead(404).end();
  const isKnowledge = identifier === knowledgeA || identifier === knowledgeB;
  if (isKnowledge && !url.pathname.startsWith("/api/v1/runtime/knowledge/")) return res.writeHead(404).end();
  const agent = req.headers["x-mothership-agent-version"];
  if (agent && !manifest.agents.some((row) => row.id === agent && row.mcp.some(({ id }) => id === identifier))) {
    return res.writeHead(403).end();
  }
  if (body.id === undefined) return res.writeHead(202).end();
  invocations.push({ key, agent, method: body.method, path: url.pathname });
  // The tool sandbox's cold start budget exceeds the old client-side seven-second timeout.
  if (key === "beta" && body.method === "initialize") await sleep(8000);
  const result = {
    initialize: { protocolVersion: body.params?.protocolVersion, capabilities: { tools: {}, resources: {} },
      serverInfo: { name: key, version: "1" }, instructions: "MCP_INSTRUCTIONS_" + key },
    "tools/list": { tools: [{ name: key + "_tool", description: "Run " + key, inputSchema: { type: "object" } }] },
    "tools/call": { content: [{ type: "text", text: "MCP_TOOL_RESULT_" + key }] },
    "resources/list": { resources: [{ uri: resourceUri(key), name: "Resource " + key }] },
    "resources/read": { contents: [{ uri: resourceUri(key), text: "MCP_RESOURCE_RESULT_" + key }] },
  }[body.method];
  return result ? json({ jsonrpc: "2.0", id: body.id, result })
    : json({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } });
});

const address = Object.values(networkInterfaces()).flat().find((item) => item.family === "IPv4" && !item.internal)?.address ?? "127.0.0.1";
await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + upstream.address().port;
const personalSkill = "/data/workspace/.dsh/skills/personal-probe";
await mkdir(personalSkill, { recursive: true });
await writeFile(join(personalSkill, "SKILL.md"), "---\nname: personal-probe\ndescription: Personal probe skill\n---\n\nPERSONAL_SKILL_BODY\n");
await writeFile(join(process.env.DSH_HOME, "cordis.patch.yml"), JSON.stringify([{
  insert: [
    { id: "fixture-personal-mcp", name: "@deepseek-ai/dsh-mcp-client",
      config: { serverName: "personal", transport: "streamable-http", url: origin + "/personal", failOnStartupError: true } },
    { id: "fixture-personal-preset", name: "@deepseek-ai/dsh-agent-preset", config: {
      id: "personal-probe",
      plugins: [
        { name: "@deepseek-ai/dsh-skill-filesystem" },
        { name: "@deepseek-ai/dsh-tool-skill" },
      ],
    } },
  ],
}]));
const child = spawn("node", ["/opt/mothership/relay.mjs"], { stdio: ["ignore", "ignore", "inherit"],
  env: { ...process.env, MOTHERSHIP_RELAY_KEY: relayKey, MOTHERSHIP_RESOURCE_TOKEN: token,
    MOTHERSHIP_RESOURCE_ORIGIN: origin, MOTHERSHIP_SYNC_INTERVAL_MS: "1000" } });
let cookie;
const local = (path, init = {}) => fetch("http://" + address + ":3080" + path, {
  ...init, headers: { "x-mothership-relay-key": relayKey, ...(cookie ? { "x-mothership-dsh-cookie": cookie } : {}), ...init.headers },
  signal: AbortSignal.timeout(8000),
});
async function until(read, matches, message) {
  const end = Date.now() + 25000;
  let result;
  do {
    result = await read();
    if (matches(result)) return result;
    await sleep(120);
  } while (Date.now() < end);
  assert.fail(message + ": " + JSON.stringify(result));
}
async function rpc(method, args = {}) {
  const response = await local("/api/" + method, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "client-request", rpcId: crypto.randomUUID(), method, payload: { args } }) });
  assert.equal(response.status, 200, method);
  const { result } = await response.json();
  assert(result.ok, method + ": " + JSON.stringify(result.error));
  return result.value;
}
async function ready() {
  await until(async () => (await local("/__mothership/ready").catch(() => null))?.status, (status) => status === 204, "DSH readiness");
  cookie = (await (await local("/__mothership/session", { method: "POST" })).json()).cookie;
  await until(async () => (await (await local("/__mothership/diagnostic")).json()).sync, (sync) => sync === "current", "resource slots synced");
}
const enterprise = (id) => "enterprise-" + id;
const session = async (agentPreset) => (await rpc("session/create", { request: { cwd: "/data/workspace", agentPreset } })).sessionId;
const view = async (sessionId) => (await rpc("skills/list", { request: { sessionId } })).skills;
const mcpTool = (key, id) => "mcp__" + serverName(id) + "__" + key + "_tool";
const nativeSkill = { name: "skill", args: { name: "scoped-guide" } };
const resource = (key, id) => ({ name: "read_mcp_resource", args: { server: serverName(id), uri: resourceUri(key) } });
const call = (key, id) => ({ name: mcpTool(key, id) });
function assertMenu(body, included, excluded) {
  const names = body.tools.map(({ function: { name } }) => name);
  for (const name of included) assert(names.includes(name), "missing tool: " + name);
  for (const name of excluded) assert(!names.includes(name), "leaked tool: " + name);
}
async function run(sessionId, label, plan) {
  const id = "SCOPED_PROBE_" + label;
  scenarios.set(id, plan);
  await rpc("session/prompt", { request: { sessionId, requestId: crypto.randomUUID(), mode: "queue",
    content: [{ type: "text", text: id }] } });
  return until(() => completions.get(id), (turns) => turns?.length === plan.length + 1, "model used all probe tools for " + label);
}
const contents = (body) => JSON.stringify(body.messages);
const system = (body) => JSON.stringify(body.messages.filter(({ role }) => role === "system"));
const submissionTools = ["open", "get", "update", "check"].map(action => "mothership_submission_" + action);
const pluginTools = ["mothership_plugin_check", ...submissionTools];
const personalTool = "mcp__personal__personal_tool";

try {
  await ready();
  const creator = await session("cordis");
  const creatorSkills = await view(creator);
  assert(creatorSkills.some(({ name }) => name === "mothership-plugin-development"), "creator lacks plugin development guidance");
  assert(creatorSkills.some(({ name }) => name === "dsh-doc"), "native dsh-doc must remain available");
  const project = "/data/workspace/check-probe";
  await mkdir(project, { recursive: true });
  await writeFile(
    join(project, "package.json"),
    JSON.stringify({
      name: "check-probe",
      version: "1.0.0",
      type: "module",
      main: "index.js",
      engines: { dsh: "0.2.2-rc.5" },
      dsh: { bundle: { patch: "./patch.json" } },
    }),
  );
  await writeFile(
    join(project, "patch.json"),
    JSON.stringify([{ insert: [{ id: "check-probe", name: "check-probe" }] }]),
  );
  await writeFile(join(project, "index.js"), "export function apply() {}");
  if (browser) await browser.serve(cookie,scenarios);
  const creatorTurns = await run(creator, "creator", [
    { name: "skill", args: { name: "mothership-plugin-development" } },
    { name: "mothership_plugin_check", args: { path: "./check-probe" } },
  ]);
  assert.match(contents(creatorTurns.at(-1)), /passed/);
  assert.doesNotMatch(system(creatorTurns[0]), /mothership-plugin-development/);
  assertMenu(creatorTurns[0], pluginTools, []);
  assert.match(contents(creatorTurns.at(-1)), /references\/submission.md/);
  const author = await session("standard");
  const page = crypto.randomUUID();
  const draft = (action, data = {}) => rpc("mothershipPluginAuthor/invoke", { input: {
    requestId: crypto.randomUUID(), method: "draft", action, page, binding: "a".repeat(64), sessionId: author, ...data,
  } });
  const opening = run(author, "submission", [{name:"mothership_submission_open", args:{path:project}}]);
  const taken = await until(() => draft("take", {callId:"probe_1"}), row => row.ok?.action === "open", "live submission tool");
  assert.match(taken.ok.args.projectId, /^directory\//);
  assert(!Object.hasOwn(taken.ok.args, "path"));
  const opened = (await draft("open")).ok;
  assert.equal(opened.revision,0);
  await draft("finish",{...opened,callId:"probe_1",fields:{name:"confirmed-probe"},result:{status:"prepared"}});
  assert.match(contents((await opening).at(-1)),/confirmed-probe/);
  assert.equal((await draft("close",opened)).ok,null);
  // DSH locks the preset after the first prompt. A sidebar draft can exist before that.
  const fresh = await session("standard");
  const first = (await draft("open", { sessionId: fresh })).ok;
  await rpc("agentPresets/select", { agentId: fresh, agentPreset: "personal-probe" });
  assert.equal((await draft("open", { sessionId: fresh })).ok.id, first.id);
  assert.equal((await draft("close", { sessionId: fresh, ...first })).ok, null);
  await exportProbe.run({ rpc, project, until });
  for (const kind of ["standard", "personal-probe", enterprise(agentV1), enterprise(agentV2)]) {
    const sessionId = await session(kind);
    const revision = kind === enterprise(agentV1) ? 1 : 2;
    const menu = await view(sessionId);
    assert.deepEqual(menu.filter(({ name }) => name === "scoped-guide").map(({ description }) => description), ["Guide revision " + revision]);
    assert(menu.some(({ name }) => name === "personal-probe"), "personal skill unavailable in " + kind);
    assert.equal(menu.filter(({ name }) => name === "mothership-plugin-development").length, 1, "shared guide in " + kind);
  }

  for (const [kind, label] of [["standard", "standard"], ["personal-probe", "personal"]]) {
    const sessionId = await session(kind);
    const turns = await run(sessionId, label, [nativeSkill, call("alpha", mcpA), resource("beta", mcpB), call("library_beta", knowledgeB)]);
    assertMenu(turns[0], [mcpTool("alpha", mcpA), mcpTool("beta", mcpB), mcpTool("library_beta", knowledgeB), personalTool], []);
    assert.match(system(turns[0]), /MCP_INSTRUCTIONS_alpha/);
    assert.match(system(turns[0]), /MCP_INSTRUCTIONS_beta/);
    assert.doesNotMatch(system(turns[0]), /mothership-plugin-development/);
    assertMenu(turns[0], pluginTools, []);
    assert.match(contents(turns.at(-1)), /GUIDE_BODY_2/);
    assert.match(contents(turns.at(-1)), /MCP_TOOL_RESULT_alpha/);
    assert.match(contents(turns.at(-1)), /MCP_RESOURCE_RESULT_beta/);
    assert.match(contents(turns.at(-1)), /MCP_TOOL_RESULT_library_beta/);
  }
  assert(invocations.some(({ key, agent, method }) => key === "alpha" && !agent && method === "tools/call"));
  assert(invocations.some(({ key, agent, method }) => key === "beta" && !agent && method === "resources/read"));

  const ordinarySession = await session("standard");
  const grantedManifest = manifest;
  manifest = { ...manifest, pluginSubmission: false, directSkillIds: [], mcp: [] };
  await until(async () => view(ordinarySession), rows => !rows.some(({ name }) => name === "scoped-guide"),
    "ordinary preferences remove automatic Skill discovery");
  assert((await view(creator)).some(({ name }) => name === "mothership-plugin-development"), "ordinary resource preferences must not remove the shared guide");
  const deniedCreator = await run(creator, "creator_denied", []);
  assertMenu(deniedCreator[0], ["mothership_plugin_check"], submissionTools);
  const ordinaryOff = await run(ordinarySession, "ordinary_off", []);
  assertMenu(ordinaryOff[0], [personalTool, "mothership_plugin_check"], [...submissionTools, mcpTool("alpha", mcpA), mcpTool("beta", mcpB), mcpTool("library_beta", knowledgeB)]);
  const agentWithOrdinaryOff = await session(enterprise(agentV2));
  const fixed = await run(agentWithOrdinaryOff, "fixed_while_off", [nativeSkill, call("beta", mcpB), call("library_beta", knowledgeB)]);
  assertMenu(fixed[0], [mcpTool("beta", mcpB), mcpTool("library_beta", knowledgeB), personalTool, "mothership_plugin_check"], [...submissionTools, mcpTool("alpha", mcpA)]);
  assert.match(contents(fixed.at(-1)), /GUIDE_BODY_2/);
  assert.match(contents(fixed.at(-1)), /MCP_TOOL_RESULT_library_beta/);
  manifest = grantedManifest;
  await until(async () => view(ordinarySession), rows => rows.some(({ name }) => name === "scoped-guide"), "ordinary resources enabled again");

  const legacy = await session("standard");
  await rpc("session/selectModel", { request: { sessionId: legacy, provider: enterprise(secondaryModelId), model: "alternate" } });
  await rpc("agentPresets/select", { agentId: legacy, agentPreset: enterprise(agentV1) });
  const declaration = await rpc("agentPresets/read", { agentPreset: enterprise(agentV1) });
  assert(!declaration.content.includes(token) && !declaration.content.includes(origin), "preset declaration exposed runtime credentials");
  const before = invocations.length;
  const v1 = await run(legacy, "legacy", [nativeSkill, call("alpha", mcpA), resource("alpha", mcpA), resource("beta", mcpB), call("library_alpha", knowledgeA)]);
  assert.equal(v1[0].model, "alternate");
  assertMenu(v1[0], pluginTools, []);
  assert.doesNotMatch(system(v1[0]), /mothership-plugin-development/);
  assertMenu(v1[0], [mcpTool("alpha", mcpA), mcpTool("library_alpha", knowledgeA), personalTool], [mcpTool("beta", mcpB), mcpTool("library_beta", knowledgeB)]);
  assert.match(system(v1[0]), /ENTERPRISE_PERSONA_1/);
  assert.match(system(v1[0]), /MCP_INSTRUCTIONS_alpha/);
  assert.doesNotMatch(system(v1[0]), /MCP_INSTRUCTIONS_beta/);
  assert.match(contents(v1.at(-1)), /GUIDE_BODY_1/);
  assert.match(contents(v1.at(-1)), /MCP_RESOURCE_RESULT_alpha/);
  assert.match(contents(v1.at(-1)), /MCP_TOOL_RESULT_library_alpha/);
  assert.doesNotMatch(contents(v1.at(-1)), /MCP_RESOURCE_RESULT_beta|GUIDE_BODY_2/);
  assert(invocations.slice(before).some(({ agent, method }) => agent === agentV1 && method === "resources/read"));
  assert(!invocations.slice(before).some(({ key, method }) => key === "beta" && method === "resources/read"),
    "a resource request for an unselected MCP escaped agent scope");

  const current = await session(enterprise(agentV2));
  const v2 = await run(current, "current", [nativeSkill, call("beta", mcpB), resource("beta", mcpB), call("library_beta", knowledgeB)]);
  assertMenu(v2[0], [mcpTool("beta", mcpB), mcpTool("library_beta", knowledgeB), personalTool], [mcpTool("alpha", mcpA), mcpTool("library_alpha", knowledgeA)]);
  assert.match(system(v2[0]), /ENTERPRISE_PERSONA_2/);
  assert.doesNotMatch(system(v2[0]), /MCP_INSTRUCTIONS_alpha/);
  assert.match(contents(v2.at(-1)), /GUIDE_BODY_2/);
  assert.match(contents(v2.at(-1)), /MCP_TOOL_RESULT_beta/);
  assert.match(contents(v2.at(-1)), /MCP_TOOL_RESULT_library_beta/);
  assert(invocations.some(({ agent, method }) => agent === agentV2 && method === "tools/call"));
  assert(invocations.some(({ key, agent, method, path }) => key === "library_beta" && agent === agentV2 && method === "tools/call" && path === `/api/v1/runtime/knowledge/${knowledgeB}`));

  // The offline probe replaces its HTTP server. Do not reuse the retiring Relay's socket for readiness.
  assert.equal((await local("/__mothership/restart", { method: "POST", headers: { Connection: "close" } })).status, 202);
  await ready();
  const resumed = await run(legacy, "resumed", [nativeSkill, call("alpha", mcpA)]);
  assert.equal(resumed[0].model, "alternate");
  assert.match(system(resumed[0]), /ENTERPRISE_PERSONA_1/);
  assertMenu(resumed[0], [mcpTool("alpha", mcpA), personalTool], [mcpTool("beta", mcpB)]);
  assert.match(contents(resumed.at(-1)), /GUIDE_BODY_1/);

  manifest = { ...manifest, agents: manifest.agents.filter(({ current }) => current) };
  await until(async () => (await rpc("agentPresets/list")).presets, (rows) => !rows.some(({ id }) => id === enterprise(agentV1)),
    "revoked Agent removed from the roster");
  assert(!(await view(legacy)).some(({ name }) => name === "scoped-guide"), "revoked Agent lost its scoped provider");
  const revoked = await run(legacy, "revoked", []);
  assertMenu(revoked[0], [personalTool], [mcpTool("alpha", mcpA), mcpTool("beta", mcpB)]);
  console.log("PASS: shared plugin development and submission, native export, native presets, same-name Skill versions, MCP and knowledge tool scope, model inheritance, restart and entitlement withdrawal");
} finally {
  child.kill("SIGTERM");
  await Promise.race([once(child, "exit"), sleep(2000)]);
  upstream.closeAllConnections();
  upstream.close();
}
