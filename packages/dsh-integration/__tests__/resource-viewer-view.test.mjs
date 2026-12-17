import { expect, test } from "bun:test";
import { buildSync } from "esbuild";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../../../app/package.json", import.meta.url));
const react = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const serverReact = { ...react, useSyncExternalStore: (subscribe, getSnapshot) => react.useSyncExternalStore(subscribe, getSnapshot, getSnapshot) };
const bundle = buildSync({ entryPoints: [fileURLToPath(new URL("../image/resources/view.mjs", import.meta.url))],
  bundle: true, platform: "node", format: "cjs", external: ["react"], write: false });
const view = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(id => id === "react" ? serverReact : require(id), view, view.exports);

const version = { versionId: "0d6b6d30-3b30-45ae-abf4-03a2d3aa83aa", number: 1, name: "模型 A", current: true };
const model = { ...version, id: "17906032-cd11-4165-9806-7eea584b9f71", kind: "model", key: "model-a", description: "模型用途", access: "direct", versions: [version] };
const catalog = { context: { workspaceId: "workspace-a", organizationId: "org-a", organizationName: "组织 A", accountName: "成员 A" },
  leaseMs: 30_000, updatedAt: "2026-12-01T08:00:00Z", resources: [model] };
const period = { start: "2026-11-30T16:00:00Z", end: "2026-12-31T16:00:00Z", nextResetAt: "2026-12-31T16:00:00Z", timeZone: "Asia/Shanghai" };
const quota = { budget: 8, configuredBudget: null, used: 0, remaining: 8, paused: false,
  resetCount: 0, nextResetAt: period.nextResetAt, syncError: null };

function render(snapshot, navigation = {}) {
  const data = { catalog, status: "ready", usage: null, usageStatus: "ready", stack: [], ...snapshot };
  return renderToStaticMarkup(react.createElement(view.exports.ResourcePanel, {
    viewer: { getSnapshot: () => data }, navigation: { category: "model", breakdown: false, query: "", ...navigation },
  }));
}

test("extension resources display only projected inputs and escape text results", () => {
  const resource = { ...model, kind: "extensionResource", extensionTitle: "项目报表" };
  const html = render({ catalog: { ...catalog, resources: [resource] }, stack: [{ id: resource.id, versionId: resource.versionId }],
    detailStatus: "ready", detail: { resource, version, extensionInputs: { title: "报表标题" } },
    runStatus: "ready", result: "<i>输出</i>" }, { category: "extensionResource" });
  expect(html).toContain("项目报表");
  expect(html).toContain("报表标题");
  expect(html).toContain("name=\"title\"");
  expect(html).toContain("&lt;i&gt;输出&lt;/i&gt;");
});

test("knowledge rows expose only the ordinary switch and retain Agent usage when turned off", () => {
  const knowledge = { ...model, kind: "knowledge", preference: { enabled: false, revision: 1 },
    usedByAgents: [{ id: "agent-id", versionId: "agent-version", name: "产品助理", number: 2 }] };
  const html = render({ catalog: { ...catalog, resources: [knowledge] } }, { category: "knowledge" });
  expect(html).toContain('role="switch"');
  expect(html).toContain('aria-checked="false"');
  expect(html).toContain("普通对话已关闭");
  expect(html).toContain("仅影响当前工作台的普通对话");
  const detail = render({ catalog: { ...catalog, resources: [knowledge] }, stack: [{ id: knowledge.id, versionId: knowledge.versionId }],
    detailStatus: "ready", detail: { resource: knowledge, version } }, { category: "knowledge" });
  expect(detail).toContain("开关仅影响当前工作台的普通对话");
  expect(html).toContain("产品助理");
  expect(html).toContain("Agent");
  const agentOnly = render({ catalog: { ...catalog, resources: [{ ...knowledge, access: "agent", preference: undefined }] } }, { category: "knowledge" });
  expect(agentOnly).not.toContain('role="switch"');
  expect(render()).not.toContain('role="switch"');
});

test("Agent knowledge dependencies disclose that ordinary off choices do not disable the Agent", () => {
  const knowledge = { ...model, id: "knowledge-id", kind: "knowledge", preference: { enabled: false, revision: 2 } };
  const agent = { ...model, kind: "agent" };
  const html = render({ catalog: { ...catalog, resources: [agent, knowledge] }, stack: [{ id: agent.id, versionId: agent.versionId }],
    detailStatus: "ready", detail: { resource: agent, version, instructions: "", dependencies: [
      { id: knowledge.id, kind: "knowledge", name: "产品手册", versionId: knowledge.versionId, number: 1 },
    ] } }, { category: "agent" });
  expect(html).toContain("知识库");
  expect(html).toContain("产品手册");
  expect(html).toContain("此 Agent 仍可用");
});

test("an unavailable knowledge source is shown as a temporary failure rather than missing authorization", () => {
  const html = render({ catalog: { ...catalog, unavailableKinds: ["knowledge"] } }, { category: "knowledge" });
  expect(html).toContain("暂时无法读取知识库");
  expect(html).toContain("其他资源和个人用量可继续查看");
  expect(html).not.toContain("当前组织尚未向你开放此类资源");
});

test.each([
  ["mcp", { toolCount: 4 }, "4 个已发布工具"],
  ["agent", { skillCount: 2, mcpCount: 1 }, "2 个 Skill · 1 个 MCP"],
])("%s rows describe their published contents without claiming runtime sync", (kind, fields, expected) => {
  const resource = { ...model, kind, ...fields };
  const html = render({ catalog: { ...catalog, resources: [resource] } }, { category: kind });
  expect(html).toContain(expected);
  expect(html).toContain("模型用途");
  expect(html).not.toContain("已同步");
  expect(html).not.toContain("本会话选用");
});

test("read-only detail retains the resource source, key and preview-only version guidance", () => {
  const skill = { ...model, kind: "skill", versions: [version, { ...version, versionId: "f809cbb1-3049-4eeb-9c75-cde37dd87bcd", current: false }] };
  const html = render({ catalog: { ...catalog, resources: [skill] }, stack: [{ id: skill.id, versionId: skill.versionId }],
    detailStatus: "ready", detail: { resource: skill, version, files: [] },
  }, { category: "skill" });
  expect(html).toContain("基本信息");
  expect(html).toContain("Mothership · 组织 A");
  expect(html).toContain("资源标识");
  expect(html).toContain("切换这里只改变预览");
});

test("only an active native dialog is exposed to the DSH modal shortcut selector", () => {
  const closed = render();
  const open = render({ stack: [{ id: model.id, versionId: model.versionId }], detailStatus: "loading" });
  expect(closed.match(/<dialog[^>]*>/)?.[0]).not.toContain('role="dialog"');
  expect(closed.match(/<dialog[^>]*>/)?.[0]).not.toContain('aria-modal="true"');
  expect(open.match(/<dialog[^>]*>/)?.[0]).toContain('role="dialog"');
  expect(open.match(/<dialog[^>]*>/)?.[0]).toContain('aria-modal="true"');
});

test("the detail label follows the selected release when switching MCP versions", () => {
  const historical = { ...version, versionId: "f809cbb1-3049-4eeb-9c75-cde37dd87bcd", name: "旧版 MCP", current: false };
  const current = { ...version, name: "当前 MCP", number: 2 };
  const mcp = { ...model, ...current, kind: "mcp", versions: [current, historical] };
  const renderDetail = (selected, access) => render({ catalog: { ...catalog, resources: [mcp] },
    stack: [{ id: mcp.id, versionId: selected.versionId }], detailStatus: "ready",
    detail: { resource: { ...mcp, ...selected, access }, version: selected, tools: [] },
  });
  const pinned = renderDetail(historical, "agent");
  expect(pinned).toContain("旧版 MCP");
  expect(pinned).toContain("Agent 固定依赖");
  const direct = renderDetail(current, "direct");
  expect(direct).toContain("当前 MCP");
  expect(direct).not.toContain("Agent 固定依赖");
});

test.each(["skill", "mcp"])("an open %s detail follows a catalog publication without reopening", kind => {
  const previous = { ...version, name: "已打开的版本", number: 2 };
  const current = { ...version, versionId: "e867ac42-69ba-446c-a85e-3e4a8ae348c6", name: "新发布版本", number: 3 };
  const resource = { ...model, ...current, kind, versions: [current, { ...previous, current: false }] };
  const html = render({ catalog: { ...catalog, resources: [resource] },
    stack: [{ id: resource.id, versionId: previous.versionId }], detailStatus: "ready",
    detail: { resource: { ...resource, ...previous, access: "direct" }, version: previous, tools: [], files: [] },
  });
  expect(html).toContain("历史版本");
  expect(html).toContain("Agent 固定依赖");
  expect(html).toContain("已打开的版本");
});

test.each([
  [{ paused: true }, "访问已暂停"],
  [{ budget: 0 }, "预算未配置"],
  [{ budget: 0, configuredBudget: 0 }, "禁止调用"],
  [{ remaining: 0 }, "额度耗尽"],
  [{ syncError: "同步失败" }, "同步失败"],
])("a known allowance restriction is visible and described on an enabled model row", (override, reason) => {
  const html = render({ usage: { quota: { ...quota, ...override }, period, report: null, errors: {} } });
  const row = html.match(/<button[^>]*aria-label="查看模型 A详情"[^>]*>[\s\S]*?<\/button>/)?.[0];
  expect(row).toBeDefined();
  expect(row).toContain(reason);
  expect(row).toContain("仍可查看详情");
  const restrictionId = row.match(/aria-describedby="([^"]+)"/)?.[1];
  expect(restrictionId).toBeDefined();
  expect(row).toContain(`id="${restrictionId}"`);
  expect(row).not.toMatch(/\sdisabled(?:=|[\s>])/);
});

test("only a recognized usage section displays its reason and original trace, with localized legacy fallback", () => {
  const requestId = crypto.randomUUID();
  const usage = { quota, report: null, period, requestId, errors: { report: "PRIVATE" },
    errorCodes: { report: "MODEL_PERSONAL_REPORT_UNAVAILABLE" } };
  const html = render({ usage });
  expect(html).toContain("暂时无法读取个人用量");
  expect(html).toContain(usage.errorCodes.report);
  expect(html).toContain(requestId);
  expect(html).not.toContain("PRIVATE");
  for (const errorCodes of [undefined, { report: "MODEL_PERSONAL_QUOTA_UNAVAILABLE" }, { report: "PRIVATE" }]) {
    const fallback = render({ usage: { ...usage, errorCodes } });
    expect(fallback).toContain("暂时无法读取个人用量");
    expect(fallback).not.toContain("MODEL_PERSONAL");
    expect(fallback).not.toContain("PRIVATE");
  }
});
