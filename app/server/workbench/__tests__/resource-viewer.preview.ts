import { spawnSync } from "node:child_process";
import { createDshResourceViewer, type DshViewerSources, type DshResourcePreferences } from "@mothership/dsh-integration";
import { PublicationError } from "@mothership/publications";
import { relayKey } from "@mothership/sandboxes";
import { createWorkbench } from "../gateway";

// The preview uses the approved prototype's invented records in a fresh native DSH container.
const actor = { userId: "resource-preview", email: "preview@example.test", name: "演示成员", platformAdmin: false };
const organizationId = crypto.randomUUID(), memberId = crypto.randomUUID(), workspaceId = crypto.randomUUID();
const instanceId = crypto.randomUUID(), secret = "local-resource-preview-secret", relay = relayKey(secret, instanceId);
const generation = crypto.randomUUID();
const org = { id: organizationId, name: "星河科技", active: true };
const otherOrg = { id: crypto.randomUUID(), name: "产品创新实验室", active: true };
const publication = <D>(id: string, key: string, name: string, versionId: string, number: number, definition: D) =>
  ({ resource: { id, key, name }, version: { id: versionId, name, number, definition } });
const modelRows = [
  { id: crypto.randomUUID(), versionId: crypto.randomUUID(), name: "DeepSeek V3", alias: "deepseek-v3", revision: 1, contextWindow: 128000,
    supportsTools: true, supportsImages: true, inputCostPerMillion: 2, outputCostPerMillion: 3 },
  { id: crypto.randomUUID(), versionId: crypto.randomUUID(), name: "DeepSeek R1", alias: "deepseek-r1", revision: 1, contextWindow: 128000,
    supportsTools: true, supportsImages: false, inputCostPerMillion: 4, outputCostPerMillion: 16 },
];
const requirementsId = crypto.randomUUID();
function skill(key: string, name: string, number: number, description: string, instructions: string, id = crypto.randomUUID(), report = false) {
  const entry = `---\nname: ${key}\ndescription: ${description}\n---\n\n# ${name}\n\n${instructions}\n\n## 工作方式\n\n1. 阅读用户提供的背景资料。\n2. 区分已知事实、约束与待确认事项。\n3. 输出清晰、可验证的结论。\n`;
  const files = [{ path: "SKILL.md", text: entry }, ...(report ? [{ path: "references/report-format.md",
    text: "# 报告格式\n\n## 业务目标\n\n说明要解决的问题与预期结果。\n\n## 用户与场景\n\n## 需求清单\n\n## 验收条件\n\n## 待确认事项\n" }] : [])];
  return publication(id, key, name, crypto.randomUUID(), number, { description, instructions, files });
}
const requirements = skill("requirements-analysis", "需求分析", 3, "将业务想法整理为结构化需求，补齐场景与验收条件。",
  "先识别业务目标、用户角色与使用场景，整理需求范围。", requirementsId, true);
const requirementsOld = skill("requirements-analysis", "需求分析", 2, "将业务想法整理为结构化需求，补齐场景与验收条件。",
  "先识别用户、问题与使用场景，输出需求清单。", requirementsId, true);
const weekly = skill("weekly-report", "周报整理", 2, "汇总工作进展、风险与后续计划，生成团队周报。", "先汇总本周工作，再明确风险、阻塞与下周计划。");
const review = skill("code-review", "代码审查", 4, "按团队工程规范检查变更，发现可靠性和维护风险。", "阅读变更和相关实现，以可复现的证据说明问题与建议。");
const docs = skill("technical-writing", "技术文档", 1, "编写清晰的接口说明、开发指南与操作文档。", "围绕读者的实际任务组织内容，核对每条命令和接口。");
const skills = [requirements, weekly, review, docs];
const skillVersions = new Map([requirementsOld, ...skills].map(item => [item.version.id, item]));

const tool = (name: string, description: string, field: string, fieldDescription: string) => ({ name, description,
  inputSchema: { type: "object", properties: { [field]: { type: "string", description: fieldDescription } }, required: [field] } });
function mcp(key: string, name: string, number: number, description: string, tools: ReturnType<typeof tool>[]) {
  return publication(crypto.randomUUID(), key, name, crypto.randomUUID(), number, { configId: "private-" + key,
    connection: { transport: "http", url: `https://${key}.preview.invalid/mcp`, description, hasQuery: false, hasBearer: true, headerNames: [] }, tools });
}
const zentao = mcp("zentao", "禅道", 2, "查询产品需求、任务与 Bug，关联项目工作信息。", [
  tool("get_story", "读取指定需求的范围、状态与验收条件。", "id", "需求 ID"),
  tool("list_stories", "按产品或关键词查询需求清单。", "query", "产品或需求关键词"),
  tool("get_bug", "读取 Bug 详情及复现步骤。", "id", "Bug ID"),
  tool("list_tasks", "查询执行中的任务及负责人。", "query", "执行或任务关键词"),
]);
const knowledge = publication(crypto.randomUUID(), "product-handbook", "产品手册", crypto.randomUUID(), 1,
  { instanceId: "private-preview-instance", knowledgeBaseId: "private-preview-library" });
const engineering = publication(crypto.randomUUID(), "engineering-guide", "研发规范", crypto.randomUUID(), 2,
  { instanceId: "private-preview-instance", knowledgeBaseId: "private-preview-engineering" });
const cases = publication(crypto.randomUUID(), "customer-cases", "客户案例", crypto.randomUUID(), 1,
  { instanceId: "private-preview-instance", knowledgeBaseId: "private-preview-cases" });
const gitlab = mcp("gitlab", "GitLab", 3, "查看代码仓库、合并请求和流水线信息。", [
  tool("list_projects", "查询可以访问的代码项目。", "query", "项目关键词"),
  tool("get_merge_request", "读取合并请求、变更及审查信息。", "id", "合并请求 ID"),
  tool("list_pipelines", "查看项目的流水线状态。", "projectId", "项目 ID"),
]);
function agent(key: string, name: string, number: number, description: string, instructions: string,
  agentSkills: typeof skills, agentMcp: typeof zentao[], agentKnowledge: typeof knowledge[] = [], id = crypto.randomUUID(), current = true) {
  return { ...publication(id, key, name, crypto.randomUUID(), number, { description, instructions,
    skills: agentSkills.map(item => item.version.id), mcp: agentMcp.map(item => item.version.id), knowledge: agentKnowledge.map(item => item.version.id) }),
    current, skills: agentSkills, mcp: agentMcp, knowledge: agentKnowledge };
}
const productId = crypto.randomUUID();
const productInstructions = "你是产品分析助手。先明确业务目标、用户角色与场景，再梳理需求、边界和验收条件。\n\n结合已授权的需求分析 Skill 和禅道工具收集信息。信息不足时明确标注待确认项。";
const product = agent("product-analyst", "产品分析助手", 3, "梳理业务需求，结合项目资料输出分析与评审建议。", productInstructions, [requirements], [zentao], [knowledge], productId);
const productOld = agent("product-analyst", "产品分析助手", 2, "梳理业务需求，结合项目资料输出分析与评审建议。", productInstructions, [requirementsOld], [zentao], [knowledge], productId, false);
const developer = agent("engineering-assistant", "研发助手", 2, "结合仓库与团队规范，辅助代码理解和变更审查。",
  "你是研发助手。根据团队规范分析代码与变更，给出有证据、可验证的建议。", [review], [gitlab], [engineering]);
const research = agent("knowledge-assistant", "知识检索助手", 1, "从企业知识库中检索信息，整理带来源的回答。",
  "你是知识检索助手。先检索，再基于资料作答。区分已有结论与推测，保留来源。", [docs], [], [knowledge]);
const period = () => {
  const now = new Date(), shifted = new Date(now.getTime() + 8 * 3600_000);
  const start = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), 1) - 8 * 3600_000).toISOString();
  const end = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, 1) - 8 * 3600_000).toISOString();
  return { start, end, nextResetAt: end, timeZone: "Asia/Shanghai" as const };
};
const totals = { spend: 68.90, inputTokens: 1820000, outputTokens: 670000, requests: 128, pending: 2 };
// This isolated visual fixture stores sample choices in memory; persistence is covered against real PostgreSQL separately.
const choices = new Map<string, { enabled: boolean; revision: number }>();
const preferences: Pick<DshResourcePreferences, "list" | "set"> = {
  list: async () => new Map(choices),
  async set(_scope, id, enabled, revision) {
    if ((choices.get(id)?.revision ?? 0) !== revision) throw new PublicationError(409, "Preview revision changed");
    const value = { enabled, revision: revision + 1 };
    choices.set(id, value); return value;
  },
};
const sources: DshViewerSources = {
  preferences,
  identity: { directory: {
    account: async id => id === actor.userId ? { id, name: actor.name, email: actor.email, organizations: [org, otherOrg] } : null,
    member: async value => { if (value.memberId !== memberId || value.organizationId !== organizationId) throw new Error("Unknown member"); return { userId: actor.userId, generation }; },
  } },
  models: {
    workspaceCatalog: async () => modelRows,
    personalUsage: async () => ({ period: period(), quota: { id: "quota-preview", accountId: actor.userId, name: actor.name, email: actor.email,
      organizations: [org, otherOrg], budget: 200, configuredBudget: null, used: 46.28, remaining: 153.72, paused: false, resetCount: 1, resetAt: null,
      nextResetAt: period().end, syncError: null }, report: { from: period().start, to: new Date().toISOString(), updatedAt: new Date().toISOString(), totals,
      models: [
        { id: modelRows[0]!.id, name: "DeepSeek V3", spend: 44.16, inputTokens: 1200000, outputTokens: 450000, requests: 86, pending: 2 },
        { id: modelRows[1]!.id, name: "DeepSeek R1", spend: 24.74, inputTokens: 620000, outputTokens: 220000, requests: 42, pending: 0 },
      ], organizations: [
        { id: organizationId, name: org.name, spend: 51.80, inputTokens: 1350000, outputTokens: 500000, requests: 96, pending: 1 },
        { id: otherOrg.id, name: otherOrg.name, spend: 17.10, inputTokens: 470000, outputTokens: 170000, requests: 32, pending: 1 },
      ], accounts: [] }, errors: {} }),
  },
  skills: { current: async () => skills, previewVersion: async (_, id, versionId, path) => {
    const item = skillVersions.get(versionId);
    const file = item?.resource.id === id ? item.version.definition.files.find(file => file.path === path) : undefined;
    if (!file) throw new Error("Unknown file");
    return { path, size: Buffer.byteLength(file.text), text: file.text };
  } },
  mcp: { current: async () => [zentao, gitlab] }, knowledge: { current: async () => [knowledge, engineering, cases] },
  agents: { roster: async () => [product, productOld, developer, research] },
};
const viewer = createDshResourceViewer(sources);
const container = process.env.DSH_RESOURCE_PREVIEW_CONTAINER ?? "mothership-dsh-resources-preview";
let nativeOrigin = "";
let workbench: ReturnType<typeof createWorkbench>;
type Bridge = { upstream: WebSocket; socket?: import("bun").ServerWebSocket<Bridge> };

/** Runs a local Docker command and reports only fixture errors, without printing authentication headers. */
function docker(args: string[]) {
  const result = spawnSync("docker", args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr || "Docker preview command failed");
  return result.stdout.trim();
}

const fixture = Bun.serve<Bridge>({ hostname: "0.0.0.0", port: Number(process.env.DSH_RESOURCE_PREVIEW_PORT ?? 4179),
  async fetch(request, server) {
    const url = new URL(request.url);
    if (url.pathname === "/api/v1/runtime/manifest") return Response.json({ requestId: crypto.randomUUID(), data: { format: 1, defaultModel: null, models: [], skills: [], directSkillIds: [], mcp: [], agents: [] } });
    if (url.pathname === "/open") {
      const response = await workbench.plugin.handle(new Request(`http://localhost/api/organizations/${organizationId}/sandboxes/${workspaceId}/connect`, {
        method: "POST", headers: { Cookie: "fixture-browser=preview" },
      }));
      if (!response.ok) return new Response("Native DSH is starting; retry shortly.", { status: 503 });
      const { url: target, ticket } = await response.json();
      return new Response(`<form method="post" action="${target}"><input type="hidden" name="ticket" value="${ticket}"></form>
        <script>document.forms[0].submit()</script>`, { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } });
    }
    if (!nativeOrigin || request.headers.get("authorization") !== "Bearer fixture-cluster") return new Response(null, { status: 403 });
    const marker = request.headers.get("upgrade")?.toLowerCase() === "websocket" ? "/ws/3080" : "/proxy/3080";
    const at = url.pathname.indexOf(marker);
    if (at < 0) return new Response(null, { status: 404 });
    const suffix = url.pathname.slice(at + marker.length) + url.search;
    const headers = new Headers();
    for (const name of ["x-mothership-relay-key", "x-mothership-dsh-cookie", "accept", "content-type", "range"])
      if (request.headers.has(name)) headers.set(name, request.headers.get(name)!);
    if (marker === "/ws/3080") {
      const Client = WebSocket as typeof WebSocket & (new (url: string, options: { headers: Record<string, string> }) => WebSocket);
      const upstream = new Client(nativeOrigin.replace("http:", "ws:") + suffix, { headers: Object.fromEntries(headers) });
      upstream.binaryType = "arraybuffer";
      const data: Bridge = { upstream };
      upstream.addEventListener("message", event => {
        if (typeof event.data === "string") data.socket?.sendText(event.data);
        else if (event.data instanceof ArrayBuffer) data.socket?.sendBinary(event.data);
      });
      upstream.addEventListener("close", () => data.socket?.close());
      const ready = await new Promise<boolean>(resolve => {
        const timer = setTimeout(() => resolve(false), 5000);
        upstream.addEventListener("open", () => { clearTimeout(timer); resolve(true); }, { once: true });
        upstream.addEventListener("error", () => { clearTimeout(timer); resolve(false); }, { once: true });
      });
      if (ready && server.upgrade(request, { data })) return;
      upstream.close();
      return new Response(null, { status: 502 });
    }
    const response = await fetch(nativeOrigin + suffix, { method: request.method, headers, redirect: "manual",
      body: ["GET", "HEAD"].includes(request.method) ? undefined : request.body });
    const outgoing = new Headers(response.headers);
    outgoing.delete("content-encoding"); outgoing.delete("content-length");
    return new Response(response.body, { status: response.status, headers: outgoing });
  },
  websocket: { open(socket) { socket.data.socket = socket; }, message(socket, value) { socket.data.upstream.send(value); }, close(socket) { socket.data.upstream.close(); } },
});
const portProbe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
const gatewayPort = portProbe.port!;
await portProbe.stop(true);
workbench = createWorkbench({ platformOrigin: new URL(`http://127.0.0.1:${fixture.port}`), identity: { actor: async headers => headers.get("cookie") === "fixture-browser=preview" ? actor : null },
  workspaces: { ownedTarget: async (person, orgId, id) => person.userId === actor.userId && orgId === organizationId && id === workspaceId ?
    { instanceId, providerId: "preview", memberId, expiresAt: new Date(Date.now() + 12 * 3600_000) } : null,
    adminTarget: async () => { throw new Error("Preview is member-only"); } },
  cluster: { url: fixture.url, key: "fixture-cluster" }, domain: "localhost", port: gatewayPort, secure: false, relaySecret: secret, viewer });
const gateway = workbench.start({ hostname: "127.0.0.1", port: gatewayPort });

try {
  // Docker can reassign an automatic host port on restart; keep this gateway's target stable.
  const nativePortProbe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const nativeBindPort = nativePortProbe.port!;
  await nativePortProbe.stop(true);
  docker(["run", "-d", "--name", container, "--entrypoint", "node", ...(process.platform === "linux" ? ["--add-host", "host.docker.internal:host-gateway"] : []), "-p", `127.0.0.1:${nativeBindPort}:3080`,
    "-e", `MOTHERSHIP_RELAY_KEY=${relay}`, "-e", `MOTHERSHIP_RESOURCE_ORIGIN=http://host.docker.internal:${fixture.port}`,
    "-e", `MOTHERSHIP_DSH_APPEARANCE=${process.env.DSH_RESOURCE_PREVIEW_APPEARANCE !== "false"}`,
    "-e", "MOTHERSHIP_RESOURCE_TOKEN=fixture-runtime", process.env.DSH_RESOURCE_PREVIEW_IMAGE ?? "mothership-dsh:resources-dev",
    "--disable-sigusr1", "/opt/mothership/relay.mjs"]);
  const nativePort = docker(["port", container, "3080/tcp"]).split(":").at(-1)!;
  nativeOrigin = "http://127.0.0.1:" + nativePort;
  console.log(`Native DSH fixture preview: http://127.0.0.1:${fixture.port}/open`);
} catch (error) {
  await gateway.stop(); await fixture.stop(true);
  throw error;
}
let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  await gateway.stop(); await fixture.stop(true);
  spawnSync("docker", ["rm", "-f", container], { stdio: "ignore" });
};
process.once("SIGTERM", () => { void stop(); });
process.once("SIGINT", () => { void stop(); });
