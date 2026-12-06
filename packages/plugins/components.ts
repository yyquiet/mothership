import type { PluginComponent, PluginComponents } from "./contracts";

/** A semantic change between two frozen native entries, keyed by their stable ID. */
export type PluginComponentDifference = {
  id: string;
  kind: "added" | "removed" | "changed";
  before?: PluginComponent;
  after?: PluginComponent;
  changes: ("module" | "version" | "default" | "config")[];
};

/** Missing or incomplete historical metadata must not become a definite zero. */
export function pluginComponentCount(value: PluginComponents | undefined): string {
  return !value ? "未知" : value.complete ? `${value.items.length} 个` : `${value.items.length} 个可识别`;
}

/** Native entry IDs identify rows; npm dependencies and source paths do not represent extra components. */
export function comparePluginComponents(before: PluginComponents | undefined, after: PluginComponents | undefined): { complete: boolean; items: PluginComponentDifference[] } {
  if (!before?.complete || !after?.complete || [...before.items, ...after.items].some(row => !row.id)) return { complete: false, items: [] };
  const previous = new Map(before.items.map(row => [row.id!, row])), next = new Map(after.items.map(row => [row.id!, row]));
  const items: PluginComponentDifference[] = [];
  for (const [id, row] of previous) {
    const changed = next.get(id);
    if (!changed) { items.push({ id, kind: "removed", before: row, changes: [] }); continue; }
    const changes: PluginComponentDifference["changes"] = [];
    if (row.moduleName !== changed.moduleName || row.packageName !== changed.packageName) changes.push("module");
    if (row.packageVersion !== changed.packageVersion) changes.push("version");
    if (row.defaultEnabled !== changed.defaultEnabled) changes.push("default");
    if (row.configSha256 !== changed.configSha256) changes.push("config");
    if (changes.length) items.push({ id, kind: "changed", before: row, after: changed, changes });
  }
  for (const [id, row] of next) if (!previous.has(id)) items.push({ id, kind: "added", after: row, changes: [] });
  return { complete: true, items };
}
