import { createHash } from "node:crypto";
import { isAlias, isMap, isPair, isScalar, isSeq, parseDocument, stringify, visit, type YAMLMap } from "yaml";
import { diagnosticAt, reject, type ArchiveIndex, type PluginCompatibility } from "./inspection-types";
import type { PluginDiagnostic } from "../../diagnostics";

interface Row {
  id?: string;
  name: string;
  group: boolean;
  enabled: boolean;
  children: Row[];
  config?: unknown;
  defaultEnabled: boolean | null;
  patch?: string;
}

/** The composed tree controls activation. The native id index also retains detached targets. */
export class PatchRows {
  readonly roots: Row[] = [];
  readonly byId = new Map<string, Row>();
  private readonly insertedIds = new Set<string>();
  complete = true;

  constructor(compatibility: PluginCompatibility) {
    for (const fact of compatibility.profileRows) {
      const row: Row = { id: fact.id, name: fact.name, enabled: fact.enabled, defaultEnabled: fact.enabled, group: Boolean(fact.group), children: [] };
      const parent = fact.parent ? this.byId.get(fact.parent) : undefined;
      if (fact.parent && !parent) reject("manifest");
      (parent?.children ?? this.roots).push(row);
      this.byId.set(fact.id, row);
    }
  }

  /** Reject only duplicate inserts; later guarded overrides of one entry remain valid native patches. */
  register(id: string | undefined, path: string) {
    if (!id) { this.complete = false; return; }
    if (this.insertedIds.has(id)) reject("manifest", path, { rule: "bundle-duplicate-entry", file: path, reference: id });
    this.insertedIds.add(id);
  }

  /** Projects the final declared tree, including stopped entries, without including image-owned profile rows. */
  components() {
    const result: { id: string | null; moduleName: string; defaultEnabled: boolean | null; patch: string; configSha256: string }[] = [];
    const visit = (row: Row, parent: boolean | null) => {
      const effective = parent === false || row.defaultEnabled === false ? false : parent === null || row.defaultEnabled === null ? null : true;
      if (row.group) for (const child of row.children) visit(child, effective);
      else if (row.patch) result.push({ id: row.id ?? null, moduleName: row.name, defaultEnabled: effective,
        patch: row.patch, configSha256: createHash("sha256").update(stringify(row.config ?? null)).digest("hex") });
    };
    for (const row of this.roots) visit(row, true);
    return result;
  }

  /** Only reachable, enabled mounts can supply other factories. */
  activeNames() {
    const names = new Set<string>();
    const pending = [...this.roots];
    while (pending.length) {
      const row = pending.pop()!;
      if (!row.enabled) continue;
      names.add(row.name);
      if (row.group) for (const child of row.children) pending.push(child);
    }
    return names;
  }
}

function field(row: YAMLMap, key: string) {
  const value = row.get(key, true);
  if (value === undefined) return;
  if (!isScalar(value) || value.tag || typeof value.value !== "string" || !value.value.trim()) reject("manifest");
  return value.value;
}

function groupFlag(row: YAMLMap) {
  const node = row.get("group", true);
  if (node === undefined) return;
  if (!isScalar(node) || node.tag || typeof node.value !== "boolean") reject("manifest");
  return node.value;
}

/** A conditional disable expression is opaque to offline inspection and cannot prove availability. */
function enabled(row: YAMLMap, previous: boolean) {
  const node = row.get("disabled", true);
  if (node === undefined) return previous;
  return isScalar(node) && !node.tag && (node.value === false || node.value === null);
}

/** Preserve uncertainty separately from the conservative activation check above. */
function defaultEnabled(row: YAMLMap, previous: boolean | null): boolean | null {
  const value = row.get("disabled", true);
  if (value === undefined) return previous;
  if (!isScalar(value) || value.tag || (value.value !== null && typeof value.value !== "boolean")) return null;
  return value.value !== true;
}

/** Inspect declarative entries and project the effects of native guarded overrides and group insertion. */
export function inspectPatch(
  files: ArchiveIndex,
  path: string,
  compatibility: PluginCompatibility,
  rows: PatchRows,
  inspectEntry: (specifier: string, diagnostic: () => PluginDiagnostic, id?: string) => void,
) {
  const contents = files.get(path)!.bytes.toString("utf8");
  const doc = parseDocument(contents, {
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

  function identity(value: unknown) {
    if (!isMap(value) || value.tag) reject("manifest");
    const id = field(value, "id");
    if (id && compatibility.reservedRows.includes(id)) reject("reserved");
    return { row: value, id, name: field(value, "name") };
  }

  // applyPatches indexes explicit insert trees, but replacing a config does not add its children to that index.
  function mount(items: unknown[], siblings: Row[], indexed: boolean) {
    const pending = items.map((value) => ({ value, siblings })).reverse();
    while (pending.length) {
      const next = pending.pop()!;
      const { row, id, name } = identity(next.value);
      if (!name || row.has("insert")) reject("missing-entry");
      const group = groupFlag(row) ?? false;
      const config = row.get("config", true);
      rows.register(id, path);
      const target: Row = { id, name, group, enabled: enabled(row, true), defaultEnabled: defaultEnabled(row, true), children: [], config, patch: path };
      if (indexed && id) rows.byId.set(id, target);
      next.siblings.push(target);
      if (!(name === "cordis:group" && group)) inspectEntry(name, () => {
        const nameNode = row.get("name", true);
        return diagnosticAt("invalid-patch-module", path, contents, isScalar(nameNode) ? nameNode.range?.[0] ?? 0 : 0, name);
      }, id);
      if (group && config !== undefined && !isSeq(config)) rows.complete = false;
      if (group && isSeq(config))
        for (const value of [...config.items].reverse()) pending.push({ value, siblings: target.children });
    }
  }

  for (const item of doc.contents.items) {
    const { row, id, name } = identity(item);
    const target = id ? rows.byId.get(id) : undefined;
    const insert = row.get("insert", true);
    if (insert !== undefined) {
      if (!isSeq(insert) || insert.tag) reject("manifest");
      const destination = id ? (target?.group ? target.children : undefined) : rows.roots;
      if (!destination) rows.complete = false;
      // A missing group cannot mount a provider. Its declared files still receive package inspection.
      mount(insert.items, destination ?? [], destination !== undefined);
      continue;
    }
    if (!id) reject("manifest");
    if (target && name && name !== target.name) continue;
    const group = groupFlag(row);
    const config = row.get("config", true);
    if (!target) {
      // An unknown target can be a group in another composition. Never credit it as a provider.
      if (isSeq(config) && group !== false) {
        const candidates = group
          ? config.items
          : config.items.filter(
              (entry) => isMap(entry) && (entry.has("name") || entry.has("group") || entry.has("id")),
            );
        mount(candidates, [], false);
      }
      continue;
    }
    target.enabled = enabled(row, target.enabled);
    target.defaultEnabled = defaultEnabled(row, target.defaultEnabled);
    const becameGroup = group === true && !target.group;
    target.group = group ?? target.group;
    if (config !== undefined) target.config = config;
    if (target.group && target.config !== undefined && !isSeq(target.config)) rows.complete = false;
    if (config !== undefined || (becameGroup && !target.children.length)) {
      target.children = [];
      if (target.group && isSeq(target.config)) mount(target.config.items, target.children, false);
    }
  }
}
