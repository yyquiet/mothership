import { expect, test } from "bun:test";
import type { PluginComponent } from "../../contracts";
const row = (id: string): PluginComponent => ({ id, name: id, moduleName: "@team/" + id, packageName: "@team/" + id, packageVersion: "1.0.0", defaultEnabled: true, patch: "patch.yml", entryFile: "host.mjs", configSha256: "a".repeat(64) });
const inventory = (items: PluginComponent[]) => ({ complete: true, items });
test("component differences use native entry identity and distinguish code, defaults and config", async () => {
  const { comparePluginComponents } = await import("../../components").catch(() => ({} as any));
  expect(typeof comparePluginComponents).toBe("function");
  const result = comparePluginComponents(inventory([row("removed"), row("keep"), row("changed")]), inventory([row("added"), row("keep"), { ...row("changed"), packageVersion: "2.0.0", defaultEnabled: false, configSha256: "b".repeat(64) }]));
  expect(result.complete).toBe(true);
  expect(result.items.map((item: any) => [item.id, item.kind, item.changes])).toEqual([
    ["removed", "removed", []], ["changed", "changed", ["version", "default", "config"]], ["added", "added", []],
  ]);
});
test("unknown historical inventories cannot be presented as zero or definite additions", async () => {
  const { comparePluginComponents, pluginComponentCount } = await import("../../components").catch(() => ({} as any));
  expect(typeof comparePluginComponents).toBe("function");
  expect(comparePluginComponents(undefined, inventory([row("a")]))).toEqual({ complete: false, items: [] });
  expect(comparePluginComponents({complete:false,items:[row("a")]},inventory([row("a")])).complete).toBe(false);
  expect(pluginComponentCount(undefined)).toBe("未知");
  expect(pluginComponentCount(inventory([]))).toBe("0 个");
  expect(comparePluginComponents(inventory([]),inventory([row("a")])).items[0].kind).toBe("added");
});
