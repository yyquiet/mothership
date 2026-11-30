import { expect, test } from "bun:test";
import { dependencyUpdates, findUnavailableDependencies, hasUnverifiedDependencies, preferredAgentVersion, toAgentDraft, uncoveredOrganizations,
  type DependencyResource } from "../../../packages/agents/web/dependencies";

const catalog: { skills: DependencyResource[]; mcp: DependencyResource[] } = {
  skills: [{
    id: "guides", name: "代码指南", enabled: true, currentVersionId: "new", organizationIds: ["org"],
    versions: [
      { id: "new", number: 2, withdrawnAt: null },
      { id: "old", number: 1, withdrawnAt: "2026-11-22" },
    ],
  }],
  mcp: [{
    id: "tool", name: "服务", enabled: false, currentVersionId: "deactivated", organizationIds: null,
    versions: [{ id: "deactivated", number: 1, withdrawnAt: null }],
  }],
};

test("knowledge bindings survive Agent editing and report unavailable optional services", () => {
  const sources = { ...catalog, knowledge: [{ id: "library", name: "原生库的新名称", enabled: true, currentVersionId: "binding-v1", organizationIds: ["org"],
    versions: [{ id: "binding-v1", number: 1, withdrawnAt: null }] }] };
  const draft = toAgentDraft({ description: "Library helper", instructions: "Use current content", knowledge: ["binding-v1"] }, sources);
  expect(draft.knowledge).toEqual(["library"]);
  expect(draft.pins?.knowledge).toEqual({ library: "binding-v1" });
  expect(findUnavailableDependencies({ knowledge: ["binding-v1"] }, sources, ["other-org"])).toEqual(["知识库「原生库的新名称 · v1」的授权未覆盖 Agent"]);
  expect(hasUnverifiedDependencies({ knowledge: ["binding-v1"] }, {})).toBe(true);
  expect(hasUnverifiedDependencies({ knowledge: [] }, {})).toBe(false);
});

test("a successor does not remove the withdrawn dependency warning", () => {
  expect(findUnavailableDependencies({ skills: ["old"], mcp: ["deactivated"] }, catalog)).toEqual([
    "Skill「代码指南 · v1」已撤回", "MCP「服务 · v1」已停用",
  ]);
  expect(findUnavailableDependencies({ skills: ["old"] }, {})).toEqual([]);
});

test("agent authorization checks named organizations without treating an ungranted Agent as unhealthy", () => {
  const refs = { skills: ["new"], mcp: ["missing"] };
  expect(findUnavailableDependencies(refs, catalog, ["another-org"])).toEqual([
    "Skill「代码指南 · v2」的授权未覆盖 Agent", "引用的 MCP 版本不存在",
  ]);
  expect(findUnavailableDependencies({ skills: ["new"] }, catalog, [])).toEqual([]);
  expect(findUnavailableDependencies({ skills: ["new"] }, catalog, null)).toEqual(["Skill「代码指南 · v2」的授权未覆盖 Agent"]);
});

test("editing a published Agent retains a withdrawn pin and its resource selection", () => {
  expect(toAgentDraft({ description: "用途", instructions: "指令", skills: ["old"], mcp: [] }, catalog)).toEqual({
    description: "用途", instructions: "指令", skills: ["guides"], mcp: [], pins: { skills: { guides: "old" }, mcp: {} },
  });
});

test("Agent detail previews the current publication by default while still allowing draft preview", () => {
  const entry = { currentVersionId: "current", draft: {} };
  expect(preferredAgentVersion(entry)).toBe("current");
  expect(preferredAgentVersion(entry, "draft")).toBe("draft");
  expect(preferredAgentVersion({ currentVersionId: null, draft: {} })).toBe("draft");
});

test("dependency upgrade suggestions only use a newer, usable current publication", () => {
  const resource = catalog.skills[0]!;
  const pins = (id: string) => ({ skills: { guides: id }, mcp: {} });
  expect(dependencyUpdates(pins("old"), { skills: [resource] })).toHaveLength(1);
  expect(dependencyUpdates(pins("old"), { skills: [{ ...resource, enabled: false }] })).toEqual([]);
  expect(dependencyUpdates(pins("new"), { skills: [{ ...resource, currentVersionId: "old",
    versions: [resource.versions[0]!, { id: "old", number: 1, withdrawnAt: null }],
  }] })).toEqual([]);
  expect(dependencyUpdates(pins("old"), { skills: [{ ...resource, versions: [
    { id: "new", number: 2, withdrawnAt: "2026-11-25" }, resource.versions[1]!,
  ] }] })).toEqual([]);
});

test("all-organization Agents identify current and future gaps for a partially granted dependency", () => {
  expect(uncoveredOrganizations(["org"], null, ["org", "blocked"])).toEqual(["blocked"]);
  expect(uncoveredOrganizations(["org"], null, ["org"])).toEqual([]);
  expect(uncoveredOrganizations(["org"], null)).toBeNull();
});

test("an Agent with pinned dependencies needs their catalogs before access can be confirmed", () => {
  expect(hasUnverifiedDependencies({ skills: ["old"] }, {})).toBe(true);
  expect(hasUnverifiedDependencies({ skills: ["old"] }, { skills: [] })).toBe(false);
  expect(hasUnverifiedDependencies({ mcp: [] }, {})).toBe(false);
});
