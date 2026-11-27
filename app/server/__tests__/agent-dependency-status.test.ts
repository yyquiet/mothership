import { expect, test } from "bun:test";
import { findUnavailableDependencies, toAgentDraft, type DependencyResource } from "../../../packages/agents/web/dependencies";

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
