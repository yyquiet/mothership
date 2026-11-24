import { expect, test } from "bun:test";
import { findUnavailableDependencies } from "../../../packages/agents/web/dependencies";

test("identifies the withdrawn model version even when its successor is active", () => {
  expect(findUnavailableDependencies({ model: "old" }, {
    models: [{ name: "模型默认", versions: [
      { id: "new", number: 2, withdrawnAt: null },
      { id: "old", number: 1, withdrawnAt: "2026-11-22" },
    ] }],
  })).toEqual(["模型「模型默认 · v1」已下架"]);
  expect(findUnavailableDependencies({ model: "new", skills: ["guide"] }, {
    models: [{ name: "模型默认", versions: [{ id: "new", number: 2, withdrawnAt: null }] }],
  })).toEqual([]);
});

test("reports a removed gateway grant without inferring anything about member audiences", () => {
  expect(findUnavailableDependencies({ model: "model", mcp: ["tool"] }, {
    models: [{ name: "默认", versions: [{ id: "model", number: 1, withdrawnAt: null, definition: { alias: "fixture" } }] }],
    mcp: [],
    grantedAliases: new Set(),
  })).toEqual(["模型「默认 · v1」的网关授权不可用", "引用的 MCP 版本不存在"]);
});
