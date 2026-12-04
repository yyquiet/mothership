import { isAlias, isMap, isPair, isScalar, isSeq, parseDocument, visit, type YAMLMap } from "yaml";
import { reject, type ArchiveIndex, type PluginCompatibility } from "./inspection-types";

/** Inspect only declarative Loader entry fields. JS-tagged config values stay as unevaluated YAML nodes. */
export function inspectPatch(
  files: ArchiveIndex,
  path: string,
  compatibility: PluginCompatibility,
  rowKinds: Map<string, boolean>,
  inspectEntry: (specifier: string) => void,
) {
  const doc = parseDocument(files.get(path)!.bytes.toString("utf8"), {
    version: "1.2",
    schema: "core",
    merge: false,
    customTags: [{ tag: "tag:yaml.org,2002:js", resolve: (value: string) => value }],
  });
  if (doc.errors.length || doc.warnings.length || !isSeq(doc.contents)) reject("manifest");
  visit(doc, (_key, node) => {
    if (
      isAlias(node) ||
      (isPair(node) &&
        (!isScalar(node.key) ||
          node.key.tag ||
          typeof node.key.value !== "string" ||
          ["__proto__", "constructor", "prototype", "<<"].includes(node.key.value)))
    )
      reject("manifest");
  });
  const pending: { row: unknown; inserted: boolean }[] = doc.contents.items
    .map((row) => ({ row, inserted: false }))
    .reverse();
  function field(row: YAMLMap, key: string) {
    const value = row.get(key, true);
    if (value === undefined) return;
    if (!isScalar(value) || value.tag || typeof value.value !== "string" || !value.value.trim()) reject("manifest");
    return value.value;
  }
  while (pending.length) {
    const { row, inserted } = pending.pop()!;
    if (!isMap(row) || row.tag) reject("manifest");
    const id = field(row, "id"),
      name = field(row, "name");
    if (id && compatibility.reservedRows.includes(id)) reject("reserved");
    const insert = row.get("insert", true);
    if (insert !== undefined) {
      if (inserted || !isSeq(insert) || insert.tag) reject("manifest");
      for (const entry of [...insert.items].reverse()) pending.push({ row: entry, inserted: true });
      continue;
    }
    if (!inserted && !id) reject("manifest");
    if (inserted && !name) reject("missing-entry");
    const group = row.get("group", true);
    if (group !== undefined && (!isScalar(group) || group.tag || typeof group.value !== "boolean")) reject("manifest");
    const config = row.get("config", true);
    const isGroup = (group?.value as boolean | undefined) ?? (inserted ? false : id ? rowKinds.get(id) : undefined);
    if (id && isGroup !== undefined) rowKinds.set(id, isGroup);
    if (isSeq(config) && isGroup !== false) {
      // An unknown existing group can hold anonymous entries. Ordinary known plugin config is opaque.
      for (const entry of [...config.items].reverse()) {
        if (isGroup || (isMap(entry) && (entry.has("name") || entry.has("group"))))
          pending.push({ row: entry, inserted: true });
      }
    }
    if (inserted && name && !(name === "cordis:group" && group?.value)) inspectEntry(name);
  }
}
