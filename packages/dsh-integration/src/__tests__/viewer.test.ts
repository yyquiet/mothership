import { expect, test } from "bun:test";
import type { BudgetPeriod, PersonalModelUsage, QuotaAccount, UsageReport } from "@mothership/models/contracts";
import { PublicationError } from "@mothership/publications";
import { dshResourceViewerPath, type DshPersonalUsage, type DshResourceCatalog, type DshResourceDetail } from "../../contracts";
import { createDshResourceViewer } from "..";

const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const scope = { organizationId: id(1), memberId: id(2) };
const actor = { userId: id(3), platformAdmin: false, email: "member@example.test" };
const workspaceId = id(4);
const workbench = { source: "cloud" as const, name: "云端工作台" };
const origin = "https://workspace.example.test";
const model = { id: id(10), versionId: id(11), revision: 4, name: "分析模型", alias: "analysis", contextWindow: 16384, supportsTools: false,
  inputCostPerMillion: 0, baseURL: "https://provider.internal.test", apiKey: "model-secret" };
const organization = { id: scope.organizationId, name: "研究组", active: true };
const account = { id: actor.userId, name: "成员", email: actor.email, organizations: [organization] };
const period: BudgetPeriod = { start: "2026-10-31T16:00:00.000Z", end: "2026-11-30T16:00:00.000Z",
  nextResetAt: "2026-11-30T16:00:00.000Z", timeZone: "Asia/Shanghai" };
const quota: QuotaAccount = { ...account, id: id(5), accountId: actor.userId, budget: 10, configuredBudget: null, used: 10, spent: 15,
  remaining: 0, paused: true, resetCount: 1, resetAt: null, nextResetAt: period.nextResetAt, syncError: null };
const totals = { spend: 3, inputTokens: 5, outputTokens: 7, requests: 11, pending: 13, extra: "billing-secret" };
const report: UsageReport = { from: period.start, to: "2026-11-10T03:00:00.000Z", updatedAt: "2026-11-10T03:00:00.000Z", totals,
  models: [{ id: model.id, name: model.name, email: "hidden-model@example.test", ...totals }],
  organizations: [{ id: organization.id, name: organization.name, email: "hidden-org@example.test", ...totals }],
  accounts: [{ id: actor.userId, name: account.name, email: account.email, ...totals }] };

function publication<D>(resourceId: number, versionId: number, number: number, key: string, name: string, definition: D) {
  return { resource: { id: id(resourceId), key, name, organizationIds: null },
    version: { id: id(versionId), resourceId: id(resourceId), number, name, definition } };
}

const modelRelease = publication(10, 10, 1, model.alias, model.name, { alias: model.alias, contextWindow: 2048 });
const skillCurrent = publication(20, 21, 3, "documents", "仓库文档", { description: "读取文档", instructions: "current" });
const skillOld = publication(20, 22, 2, "documents", "旧版文档", { description: "旧版用途", instructions: "historical", files: [{ path: "docs/用法.txt", text: "说明" }] });
const mcp = publication(30, 31, 1, "search", "检索", { configId: "private-config-id", connection: {
  transport: "http" as const, description: "查询检索索引 https://upstream.internal.test:8443/mcp", url: "https://upstream.internal.test:8443/mcp", hasQuery: true, hasBearer: true,
  headerNames: ["authorization"], headers: [{ name: "key", value: "credential-value" }],
}, tools: [{ name: "lookup-upstream.internal.test", description: "搜索文档 (UPSTREAM.internal.test)", inputSchema: {
  type: "object", properties: { query: { type: "string" }, "upstream.internal.test-source": { type: "boolean" } },
  $ref: "https://upstream.internal.test:8443/schema#tool", $comment: "origin https://upstream.internal.test:8443",
  allOf: [{ $ref: "https://external.example.test/public-schema" }],
}, _meta: { secret: "tool-meta" } }] });
const mcpCurrent = publication(30, 32, 2, "search", "新版检索", { ...mcp.version.definition,
  connection: { ...mcp.version.definition.connection, description: "查询新版索引" } });
const agentCurrent = { ...publication(40, 41, 3, "assistant", "助理", { description: "现行用途", instructions: "当前指令", skills: [], mcp: [] }),
  current: true, skills: [], mcp: [] };
const agentOld = { ...publication(40, 42, 2, "assistant", "旧版助理", { description: "旧版审阅", instructions: "固定依赖指令",
  skills: [skillOld.version.id], mcp: [mcp.version.id] }), current: false, skills: [skillOld], mcp: [mcp] };

test("knowledge is a separate public category with exact Agent pins and no upstream locators", async () => {
  const f = fixture();
  const library = publication(50, 51, 2, "handbook", "产品手册", { instanceId: "private-instance", knowledgeBaseId: "private-library" });
  const historical = publication(50, 52, 1, "handbook", "历史手册", library.version.definition);
  const source = { ...f.build, knowledge: { current: async () => [library] },
    agents: { roster: async () => [{ ...agentOld, knowledge: [historical] }] },
    preferences: { list: async () => new Map([[id(50), { enabled: false, revision: 3 }]]) },
  };
  const handle = createDshResourceViewer(source);
  const send = (path: string) => handle(new Request(origin + dshResourceViewerPath + path), { actor, scope, workbench, workspaceId });
  const catalog = await (await send("/catalog")).json() as DshResourceCatalog;
  expect(catalog.resources.find(row => row.id === id(50))).toMatchObject({ kind: "knowledge", preference: { enabled: false, revision: 3 },
    versions: [{ versionId: id(51) }, { versionId: id(52) }], usedByAgents: [{ id: id(40), versionId: id(42), name: "旧版助理" }] });
  const agent = await (await send(`/items/${id(40)}?versionId=${id(42)}`)).json() as DshResourceDetail;
  expect(agent.dependencies).toContainEqual({ id: id(50), kind: "knowledge", name: "历史手册", versionId: id(52), number: 1 });
  const detail = await (await send(`/items/${id(50)}?versionId=${id(52)}`)).json() as DshResourceDetail;
  expect(detail.resource).toMatchObject({ kind: "knowledge", access: "agent" });
  expect(JSON.stringify([catalog, agent, detail])).not.toMatch(/private-instance|private-library|knowledgeBaseId|instanceId/);
});

test("direct resources default on while Agent-only dependencies and model candidates have no ordinary toggle", async () => {
  const f = fixture();
  f.removeCurrentMcp();
  const data = await (await f.send("/catalog")).json() as DshResourceCatalog;
  expect(data.resources.find(row => row.id === id(20))).toMatchObject({ preference: { enabled: true, revision: 0 } });
  expect(data.resources.find(row => row.id === id(30))).not.toHaveProperty("preference");
  expect(data.resources.find(row => row.id === id(10))).not.toHaveProperty("preference");
});

test("a blocked preference read cannot deliver Agent instructions after that version is revoked", async () => {
  const f = fixture();
  let release!: () => void, started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const reading = new Promise<void>(resolve => { started = resolve; });
  const handle = createDshResourceViewer({ ...f.build, preferences: { list: async () => {
    started(); await gate; return new Map();
  } } });
  const response = handle(new Request(`${origin}${dshResourceViewerPath}/items/${id(40)}?versionId=${id(42)}`), { actor, scope, workbench, workspaceId });
  await reading;
  f.revokeOldAgent();
  release();
  expect((await response).status).toBe(404);
});

test("optional knowledge failure preserves other resource categories and reports its unavailable scope", async () => {
  const f = fixture();
  const handle = createDshResourceViewer({ ...f.build, knowledge: { current: async () => { throw new Error("upstream is down"); } } });
  const response = await handle(new Request(`${origin}${dshResourceViewerPath}/catalog`), { actor, scope, workbench, workspaceId });
  expect(response.status).toBe(200);
  const result = await response.json() as DshResourceCatalog;
  expect(result.unavailableKinds).toEqual(["knowledge"]);
  expect(result.resources.some(row => row.kind === "model")).toBe(true);
  expect(result.resources.some(row => row.kind === "skill")).toBe(true);
  expect(JSON.stringify(result)).not.toContain("upstream is down");
});

test("hung optional sources are bounded within the catalog lease", async () => {
  const f = fixture();
  const handle = createDshResourceViewer({ ...f.build, knowledge: { current: () => new Promise(() => {}) },
    agents: { roster: () => new Promise(() => {}) } });
  const response = await handle(new Request(`${origin}${dshResourceViewerPath}/catalog`), { actor, scope, workbench, workspaceId });
  expect(response.status).toBe(200);
  const result = await response.json() as DshResourceCatalog;
  expect(result.unavailableKinds).toEqual(["knowledge", "agent"]);
  expect(result.resources.some(row => row.kind === "model")).toBe(true);
}, 7_000);

test("ordinary Skill writes do not wait for optional knowledge or Agent inventories", async () => {
  const f = fixture();
  const handle = createDshResourceViewer({ ...f.build, knowledge: { current: () => new Promise(() => {}) },
    agents: { roster: () => new Promise(() => {}) }, preferences: { list: async () => new Map(),
      set: async (_scope, _id, enabled, revision) => ({ enabled, revision: revision + 1 }) } });
  const response = await handle(new Request(`${origin}${dshResourceViewerPath}/items/${id(20)}/preference`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: false, revision: 0 }),
  }), { actor, scope, workbench, workspaceId, verify: async () => true });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ preference: { enabled: false, revision: 1 } });
}, 2_000);

function fixture({ currentMcp = mcpCurrent, pinnedMcp = mcp } = {}) {
  let roster = [{ ...agentOld, mcp: [pinnedMcp] }, agentCurrent];
  let mcpRows = [currentMcp];
  const build = {
    identity: { directory: {
      account: async (accountId: string) => accountId === actor.userId ? account : null,
      member: async ({ organizationId, memberId }: typeof scope) =>
        organizationId === scope.organizationId && memberId === scope.memberId ? { userId: actor.userId } : null,
    } },
    models: {
      current: async () => [modelRelease],
      workspaceCatalog: async () => [model],
      personalUsage: async (person: typeof actor): Promise<PersonalModelUsage> => {
        if (person.userId !== actor.userId) throw new Error("Unexpected account");
        return { quota, report, period, errors: {} };
      },
    },
    skills: {
      current: async () => [skillCurrent],
      previewVersion: async (_scope: typeof scope, resourceId: string, versionId: string, path: string) => {
        if (resourceId === skillOld.resource.id && roster.some(item => item.version.id === agentOld.version.id) &&
          versionId === skillOld.version.id && path === "docs/用法.txt")
          return { path, size: 6, text: "说明" };
        throw new PublicationError(404, "internal lookup error");
      },
    },
    mcp: { current: async () => mcpRows },
    agents: { roster: async () => roster },
  };
  const handle = createDshResourceViewer(build);
  const send = (path: string, options?: RequestInit, user = actor) =>
    handle(new Request(origin + dshResourceViewerPath + path, options), { actor: user, scope, workbench, workspaceId });
  return { send, build, revokeOldAgent: () => { roster = [agentCurrent]; }, removeCurrentMcp: () => { mcpRows = []; } };
}

test("account identity remains available when enterprise resource sources are unavailable", async () => {
  const { send, build } = fixture();
  build.models.workspaceCatalog = async () => { throw new Error("model backend unavailable"); };
  const response = await send("/account");
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  expect(await response.json()).toEqual({ name: "成员", email: "member@example.test", organizationName: "研究组", workbench });
});

test("account identity rejects a different member, missing account, or inactive organization", async () => {
  const { send, build } = fixture();
  expect((await send("/account", undefined, { ...actor, userId: id(999) })).status).toBe(403);
  build.identity.directory.account = async () => null;
  expect((await send("/account")).status).toBe(403);
  build.identity.directory.account = async () => ({ ...account, organizations: [{ ...organization, active: false }] });
  expect((await send("/account")).status).toBe(403);
});

test("catalog projects public identity, stable resource IDs and current plus pinned versions", async () => {
  const viewer = fixture();
  viewer.removeCurrentMcp();
  const response = await viewer.send("/catalog");
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  const data = await response.json() as DshResourceCatalog;
  expect(data.context).toEqual({ workspaceId, organizationId: scope.organizationId, organizationName: "研究组", accountName: "成员" });
  expect(data.leaseMs).toBe(30_000);
  const [modelRow, skillRow, mcpRow, agentRow] = data.resources;
  expect(data.resources).toHaveLength(4);
  expect(modelRow).toMatchObject({ id: id(10), versionId: id(11), number: 4, contextWindow: 16384 });
  expect(skillRow).toMatchObject({ id: id(20), versionId: id(21), access: "direct", current: true, versions: [
    { versionId: id(21), number: 3, name: "仓库文档", current: true },
    { versionId: id(22), number: 2, name: "旧版文档", current: false },
  ] });
  expect(mcpRow).toMatchObject({ id: id(30), versionId: id(31), access: "agent", current: false });
  expect(agentRow?.versions.map(row => row.versionId)).toEqual([id(41), id(42)]);
  expect(JSON.stringify(data)).not.toMatch(/internal\.test|example\.test|model-secret|private-config-id|credential-value|固定依赖指令/);
});

test("model detail exposes only current granted capabilities and valid zero prices", async () => {
  const { send } = fixture();
  const response = await send(`/items/${id(10)}?versionId=${id(11)}`);
  expect(response.status).toBe(200);
  const data = await response.json() as DshResourceDetail;
  expect(data.model).toEqual({ alias: "analysis", contextWindow: 16384, supportsTools: false, inputCostPerMillion: 0 });
});

test("catalog rows include safe declared capabilities and selected-version resource counts", async () => {
  const { send } = fixture();
  const catalog = await (await send("/catalog")).json() as DshResourceCatalog;
  expect(catalog.resources.find(row => row.kind === "model")).toMatchObject({ supportsTools: false });
  expect(catalog.resources.find(row => row.kind === "mcp")).toMatchObject({ toolCount: 1 });
  expect(catalog.resources.find(row => row.kind === "agent")).toMatchObject({ skillCount: 0, mcpCount: 0 });
  const historical = await (await send(`/items/${id(40)}?versionId=${id(42)}`)).json() as DshResourceDetail;
  expect(historical.resource).toMatchObject({ skillCount: 1, mcpCount: 1 });
  expect(JSON.stringify(catalog)).not.toMatch(/private-config|credential-value|model-secret/);
});

test("a model capability snapshot never uses the runtime routing ID and superseded revision URLs are denied", async () => {
  const { send, build } = fixture();
  expect((await send(`/items/${id(10)}?versionId=${id(10)}`)).status).toBe(404);
  expect((await send(`/items/${id(10)}?versionId=${id(11)}`)).status).toBe(200);
  build.models.workspaceCatalog = async () => [{ ...model, versionId: id(12), revision: 5, contextWindow: 32768 }];
  expect((await send(`/items/${id(10)}?versionId=${id(11)}`)).status).toBe(404);
  const catalog = await (await send("/catalog")).json() as DshResourceCatalog;
  expect(catalog.resources.find(row => row.id === model.id)).toMatchObject({ versionId: id(12), number: 5, contextWindow: 32768 });
  const detail = await (await send(`/items/${id(10)}?versionId=${id(12)}`)).json() as DshResourceDetail;
  expect(detail.model?.contextWindow).toBe(32768);
});

test("MCP detail only projects tools and purpose from the exact requested historical release", async () => {
  const { send } = fixture();
  const original = structuredClone(mcp.version.definition);
  const response = await send(`/items/${id(30)}?versionId=${id(31)}`);
  expect(response.status).toBe(200);
  const data = await response.json() as DshResourceDetail;
  expect(data.version.versionId).toBe(id(31));
  expect(data.resource.description).toContain("查询检索索引");
  expect(data.tools?.[0]?.description).toContain("搜索文档");
  expect(data.tools?.[0]?.inputSchema).toMatchObject({ type: "object", properties: { query: { type: "string" } },
    allOf: [{ $ref: "https://external.example.test/public-schema" }] });
  expect(Object.values(data.tools?.[0]?.inputSchema.properties as object)).toContainEqual({ type: "boolean" });
  expect(JSON.stringify(data)).not.toMatch(/connection|configId|upstream\.internal|credential-value|tool-meta/);
  expect(mcp.version.definition).toEqual(original);
});

test("viewer names hide raw and encoded MCP connection addresses across the catalog, details and Agent pins", async () => {
  const endpoint = mcp.version.definition.connection.url;
  const encoded = encodeURIComponent(endpoint);
  const safeLink = "https://docs-upstream.internal.test/guide?topic=access%20policy";
  const currentMcp = { ...mcpCurrent, version: { ...mcpCurrent.version, name: `新版检索 ${endpoint} ${safeLink}` } };
  const pinnedMcp = { ...mcp, version: { ...mcp.version, name: `旧版检索 https://docs.example.test/?ref=${encoded} ${safeLink}` } };
  const { send } = fixture({ currentMcp, pinnedMcp });
  const get = async (path: string) => {
    const response = await send(path);
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).not.toContain(endpoint);
    expect(body).not.toContain(encoded);
    expect(body.replaceAll(safeLink, "")).not.toContain("upstream.internal.test");
    return JSON.parse(body);
  };
  const current = { versionId: id(32), number: 2, name: `新版检索 ［连接地址］ ${safeLink}`, current: true };
  const historical = { versionId: id(31), number: 1, name: `旧版检索 ［连接地址］ ${safeLink}`, current: false };
  const versions = [current, historical];
  const { resources } = await get("/catalog") as DshResourceCatalog;
  expect(resources.find(item => item.kind === "mcp")).toMatchObject({ ...current, id: id(30), versions });
  for (const selected of versions) {
    const data = await get(`/items/${id(30)}?versionId=${selected.versionId}`) as DshResourceDetail;
    expect(data.resource).toMatchObject({ ...selected, id: id(30), versions });
    expect(data.version).toEqual(selected);
  }
  const agent = await get(`/items/${id(40)}?versionId=${id(42)}`) as DshResourceDetail;
  expect(agent.dependencies).toContainEqual({ id: id(30), kind: "mcp", name: historical.name, versionId: id(31), number: 1 });
});

test.each([[20, 21, 22], [30, 32, 31]])("resource %i reports access for the selected release", async (resourceId, current, pinned) => {
  const { send } = fixture();
  const { resources } = await (await send("/catalog")).json() as DshResourceCatalog;
  expect(resources.find(item => item.id === id(resourceId))).toMatchObject({ current: true, access: "direct" });
  for (const [versionId, access] of [[pinned, "agent"], [current, "direct"]] as const) {
    const response = await send(`/items/${id(resourceId)}?versionId=${id(versionId)}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ resource: { versionId: id(versionId), access } });
  }
});

test("Agent detail links its exact historical pins and Skill metadata contains byte sizes", async () => {
  const { send } = fixture();
  const response = await send(`/items/${id(40)}?versionId=${id(42)}`);
  expect(response.status).toBe(200);
  const data = await response.json() as DshResourceDetail;
  expect(data.instructions).toBe("固定依赖指令");
  expect(data.resource.access).toBe("direct");
  expect(data.dependencies).toEqual([
    { id: id(20), kind: "skill", name: "旧版文档", versionId: id(22), number: 2 },
    { id: id(30), kind: "mcp", name: "检索", versionId: id(31), number: 1 },
  ]);
  const skill = await send(`/items/${id(20)}?versionId=${id(22)}`);
  expect(await skill.json()).toMatchObject({ files: expect.arrayContaining([{ path: "docs/用法.txt", size: 6 }]) });
});

test("items are looked up by paired resource and version IDs and historical access is recomputed", async () => {
  const viewer = fixture();
  const historical = `/items/${id(20)}?versionId=${id(22)}`;
  const path = new URLSearchParams({ versionId: id(22), path: "docs/用法.txt" }).toString();
  const file = `/items/${id(20)}/file?${path}`;
  expect((await viewer.send(historical)).status).toBe(200);
  expect(await (await viewer.send(file)).json()).toEqual({ path: "docs/用法.txt", size: 6, text: "说明" });
  expect((await viewer.send(`/items/${id(30)}?versionId=${id(22)}`)).status).toBe(404);
  expect((await viewer.send(`/items/${id(20)}?versionId=${id(23)}`)).status).toBe(404);
  viewer.revokeOldAgent();
  expect((await viewer.send(historical)).status).toBe(404);
  const denied = await viewer.send(file);
  expect(denied.status).toBe(404);
  expect(JSON.stringify(await denied.json())).not.toContain("internal lookup error");
});

test("a historical dependency disappearing while another source loads cannot supply late detail", async () => {
  const viewer = fixture();
  const original = viewer.build.models.workspaceCatalog;
  viewer.build.models.workspaceCatalog = async () => {
    await Bun.sleep(5);
    viewer.revokeOldAgent();
    return original();
  };
  const response = await viewer.send(`/items/${id(20)}?versionId=${id(22)}`);
  expect(response.status).toBe(404);
});

test("unused parameters, mismatched identities, unknown paths and non-GET methods are rejected", async () => {
  const { send } = fixture();
  expect((await send("/usage?accountId=other")).status).toBe(422);
  expect((await send("/account?accountId=other")).status).toBe(422);
  expect((await send("/account", { method: "POST" })).status).toBe(405);
  expect((await send("/catalog?organizationId=other")).status).toBe(422);
  expect((await send(`/items/${id(20)}?versionId=${id(21)}&versionId=${id(22)}`)).status).toBe(422);
  expect((await send(`/items/${id(20)}?versionId=invalid`)).status).toBe(422);
  expect((await send("/catalog", { method: "POST" })).status).toBe(405);
  expect((await send("/unknown")).status).toBe(404);
  expect((await send("/usage", undefined, { ...actor, userId: id(999) })).status).toBe(403);
});

test("personal usage projects only safe account aggregate fields and keeps pending rows", async () => {
  const { send } = fixture();
  const response = await send("/usage");
  expect(response.status).toBe(200);
  const data = await response.json() as DshPersonalUsage;
  expect(data.quota).toEqual({ budget: 10, configuredBudget: null, used: 10,
    remaining: 0, paused: true, resetCount: 1, nextResetAt: period.nextResetAt, syncError: null });
  expect(data.period).toEqual(period);
  expect(data.report?.totals).toEqual({ spend: 3, inputTokens: 5, outputTokens: 7, requests: 11, pending: 13 });
  expect(data.report?.models).toEqual([{ id: id(10), name: "分析模型", spend: 3, inputTokens: 5, outputTokens: 7, requests: 11, pending: 13 }]);
  expect(JSON.stringify(data)).not.toMatch(/accounts|email|example\.test|billing-secret/);
  const catalog = await send("/catalog");
  expect((await catalog.json() as DshResourceCatalog).resources.some(row => row.id === model.id)).toBe(true);
});

test("a failed consumption report does not discard the independently available allowance", async () => {
  const { send, build } = fixture();
  build.models.personalUsage = async () => ({ quota, period, report: null, errors: { report: "private provider output" } });
  const response = await send("/usage");
  expect(response.status).toBe(200);
  const data = await response.json() as DshPersonalUsage;
  expect(data.quota?.budget).toBe(10);
  expect(data.quota).not.toHaveProperty("spent");
  expect(data.report).toBeNull();
  expect(data.errors).toEqual({ report: "个人用量暂时不可用，请稍后重试。" });
  expect(JSON.stringify(data)).not.toContain("private provider output");
});

test.each([
  ["application/json", "{", 400],
  ["application/json", "{}", 422],
  ["application/json", "x".repeat(257), 413],
  ["text/plain", "{}", 415],
])("viewer preference validates %s body before writing", async (type, body, status) => {
  const handle = createDshResourceViewer(fixture().build);
  const request = new Request(`${origin}${dshResourceViewerPath}/items/${id(20)}/preference`, {
    method: "PATCH", headers: { "Content-Type": type }, body,
  });
  const result = await handle(request, { actor, scope, workbench, workspaceId, verify: async () => true });
  expect(result.status).toBe(status);
});

test("usage keeps both public descriptions and only the codes matching unavailable sections", async () => {
  const { send, build } = fixture();
  const errorCodes = { quota: "MODEL_PERSONAL_QUOTA_UNAVAILABLE", report: "MODEL_PERSONAL_REPORT_UNAVAILABLE", debug: "PRIVATE" };
  const errors = { quota: "PRIVATE", report: "PRIVATE" };
  build.models.personalUsage = async () => ({ quota: null, period, report: null, errors, errorCodes });
  const result = await (await send("/usage")).json() as DshPersonalUsage;
  expect(result.errorCodes).toEqual({ quota: errorCodes.quota, report: errorCodes.report });
  expect(result.errors).toEqual({ quota: "个人额度暂时不可用，请稍后重试。", report: "个人用量暂时不可用，请稍后重试。" });
  expect(JSON.stringify(result)).not.toContain("PRIVATE");
  build.models.personalUsage = async () => ({ quota, period, report: null, errors, errorCodes });
  const partial = await (await send("/usage")).json() as DshPersonalUsage;
  expect(partial.errorCodes).toEqual({ report: errorCodes.report });
  expect(partial.errors.quota).toBeUndefined();
  build.models.personalUsage = async () => ({ quota, period, report, errors, errorCodes });
  expect(await (await send("/usage")).json()).not.toHaveProperty("errorCodes");
});
