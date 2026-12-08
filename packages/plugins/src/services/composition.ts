import { posix } from "node:path";
import { createHash } from "node:crypto";
import { buffer } from "node:stream/consumers";
import { gzipSync } from "node:zlib";
import { pack } from "tar-stream";
import { isAlias, parseDocument, stringify, visit } from "yaml";
import { satisfies } from "semver";
import type { PluginComponent, PluginComponents, PluginCompositionSource, PluginDependency } from "../../contracts";
import { publicCompositionIssues, type CompositionIssue, type PluginDiagnostic, type PluginDiagnosticRule } from "../../diagnostics";
export { publicCompositionIssues, type CompositionIssue } from "../../diagnostics";
import { defaultArchiveLimits, inspectPluginArchive, readPluginArchive } from "./archive";
import { PluginInspectionError, reject, type ArchiveIndex, type InspectionOptions } from "./inspection-types";
import { indexPackages, localFile, object, readJson, validName, validVersion } from "./package-index";
import { enterpriseDependencies } from "./manifest";
import { inspectPatch, PatchRows } from "./patch";
import { ownPackageFiles, packageFingerprint, validCompositionProjectId } from "./composition-metadata";

/** Input bytes are npm distributions already snapshotted from the current workbench, not arbitrary host paths. */
export type CompositionSourceInput = { projectId: string; bytes: Uint8Array; entryIds?: string[] };
export type CompositionInput = { target: { packageName: string; packageVersion: string; description?: string }; sources: CompositionSourceInput[] };
export type CompositionSourcePreview = {
  projectId: string; name: string; packageName: string; packageVersion: string; sha256: string;
  components: PluginComponents; selectionMode: "entries" | "whole" | "unsupported";
};
type Operation = Record<string, unknown>;

/** A bounded collection of known diagnoses; arbitrary exception details are deliberately omitted. */
export class PluginCompositionError extends Error {
  readonly issues: CompositionIssue[];
  readonly code: string;
  readonly diagnostic?: PluginDiagnostic;
  readonly location?: string;
  constructor(issues: CompositionIssue[]) {
    super("Bundle composition rejected");
    this.issues = publicCompositionIssues(issues);
    this.code = this.issues[0]?.code ?? "manifest";
    this.diagnostic = this.issues[0]?.diagnostic;
    this.location = this.issues[0]?.location;
  }
}

function fail(rule: PluginDiagnosticRule, projects: string[], code = "manifest", file = "cordis.patch.yml"): never {
  throw new PluginCompositionError([{ scope: "bundle", code, diagnostic: { rule, file }, location: file, relatedProjects: projects }]);
}

function check(options: InspectionOptions) {
  options.signal?.throwIfAborted();
  if (!options.compatibility || options.compatibility.dshVersion !== options.dshVersion) reject("dsh-version");
  if (options.deadline !== undefined && Date.now() >= options.deadline) throw new DOMException("Composition deadline exceeded", "TimeoutError");
}

function jsonSafe(value: unknown, depth = 0): boolean {
  if (depth > 48) return false;
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(item => jsonSafe(item, depth + 1));
  return !!value && typeof value === "object" && Object.values(value).every(item => jsonSafe(item, depth + 1));
}

/** Reads source structure without denying dependency/provider edges that another selected source may supply. */
async function blueprint(input: CompositionSourceInput, options: InspectionOptions) {
  check(options);
  if (!validCompositionProjectId(input?.projectId)) reject("manifest");
  const archive = await readPluginArchive(input.bytes, options), packages = indexPackages(archive.files, options.compatibility, true);
  const root = packages.root, dsh = object(root.manifest.dsh), bundle = object(dsh.bundle);
  const range = object(root.manifest.engines ?? {}).dsh;
  if (typeof range !== "string" || !satisfies(options.dshVersion, range)) reject("dsh-version");
  if ((dsh.manifestVersion !== undefined && dsh.manifestVersion !== 1) ||
    (bundle.platforms !== undefined && (!Array.isArray(bundle.platforms) || !bundle.platforms.includes("linux")))) reject("manifest");
  const paths = Array.isArray(bundle.patch) ? bundle.patch : [bundle.patch];
  if (!paths.length) reject("manifest");
  const rows = new PatchRows(options.compatibility), operations: Operation[] = [];
  // Retain original positions privately; unselected invalid entries must not block valid components.
  const invalidEntries = new Map<string, () => PluginDiagnostic>();
  let dynamic = false, whole = false;
  for (const target of paths) {
    const path = localFile(archive.files, "", target);
    inspectPatch(archive.files, path, options.compatibility, rows, (name, diagnostic, id) => {
      try { packages.patchEntry(name); }
      catch (error) {
        if (!(error instanceof PluginInspectionError)) throw error;
        if (id && error.code === "open-dependency" && !error.diagnostic) invalidEntries.set(id, diagnostic);
      }
    });
    const doc = parseDocument(archive.files.get(path)!.bytes.toString("utf8"), { version: "1.2", schema: "core", merge: false,
      customTags: [{ tag: "tag:yaml.org,2002:js", resolve: (value: string) => value }] });
    if (doc.errors.length || doc.warnings.length) reject("manifest");
    visit(doc, (_key, node) => { if (isAlias(node) || (node && typeof node === "object" && "tag" in node && node.tag) === "tag:yaml.org,2002:js") dynamic = true; });
    const data: unknown = doc.toJS();
    if (!Array.isArray(data) || !jsonSafe(data)) dynamic = true;
    for (const raw of Array.isArray(data) ? data : []) {
      const operation = object(raw);
      if (!Array.isArray(operation.insert) || operation.id !== undefined) whole = true;
      operations.push(operation);
    }
  }
  const items: PluginComponent[] = rows.components().map(row => {
    let local;
    try { local = packages.patchEntry(row.moduleName); } catch { /* Full combined inspection resolves cross-source edges later. */ }
    return { ...row, name: row.moduleName, packageName: local?.owner.name ?? null, packageVersion: local?.owner.version ?? null,
      entryFile: local?.path ?? null };
  });
  const selectionMode = dynamic || !rows.complete ? "unsupported" : whole || !items.length ? "whole" : "entries";
  const preview: CompositionSourcePreview = { projectId: input.projectId, name: root.name, packageName: root.name, packageVersion: root.version,
    sha256: archive.sha256, components: { complete: rows.complete, items }, selectionMode };
  return { ...archive, packages, root, operations, preview, invalidEntries };
}

/** Returns selectable native entries and safe source facts; success here is not approval of the full distribution. */
export async function inspectCompositionSource(input: CompositionSourceInput, options: InspectionOptions): Promise<CompositionSourcePreview> {
  return (await blueprint(input, options)).preview;
}

function selectedOperations(source: Awaited<ReturnType<typeof blueprint>>, selection: string[] | undefined): {operations: Operation[]; ids: string[]} {
  if (source.preview.selectionMode === "unsupported") fail("composition-unsupported", [source.preview.projectId]);
  const all = source.preview.components.items.map(row => row.id!), wanted = selection === undefined ? all : selection;
  if (!Array.isArray(wanted) || new Set(wanted).size !== wanted.length || wanted.some(id => !all.includes(id)) || (all.length > 0 && !wanted.length)) reject("manifest");
  if (source.preview.selectionMode === "whole" && wanted.length !== all.length) fail("composition-unsupported", [source.preview.projectId]);
  const validate = (id: unknown) => {
    const diagnostic = typeof id === "string" ? source.invalidEntries.get(id)?.() : undefined;
    if (diagnostic) reject("open-dependency", diagnostic.file, diagnostic);
  };
  if (source.preview.selectionMode === "whole") {
    for (const id of source.invalidEntries.keys()) validate(id);
    return { operations: source.operations, ids: wanted };
  }
  const selected = new Set(wanted);
  const prune = (row: unknown): Operation | undefined => {
    const data = object(row);
    if (data.group === true && Array.isArray(data.config)) {
      const children = data.config.map(prune).filter((child): child is Operation => !!child);
      if (!children.length) return;
      validate(data.id);
      return { ...data, config: children };
    }
    if (typeof data.id !== "string" || !selected.has(data.id)) return;
    validate(data.id);
    return data;
  };
  return { operations: source.operations.flatMap(operation => {
    const children = (operation.insert as unknown[]).map(prune).filter((child): child is Operation => !!child);
    return children.length ? [{ ...operation, insert: children }] : [];
  }), ids: wanted };
}

/** Combines exact physical packages into one native distribution and reuses the complete publication inspector. */
export async function composePluginBundle(input: CompositionInput, options: InspectionOptions) {
  check(options);
  const limits = options.limits ?? defaultArchiveLimits;
  if (!input || !Array.isArray(input.sources) || !input.sources.length || input.sources.length > 32 ||
    !validName(input.target?.packageName) || !validVersion(input.target?.packageVersion) ||
    (input.target.description !== undefined && (typeof input.target.description !== "string" || input.target.description.length > 4000))) reject("manifest");
  if (new Set(input.sources.map(source => source.projectId)).size !== input.sources.length) reject("manifest");
  if (input.sources.reduce((sum, source) => sum + (source.bytes?.byteLength ?? limits.compressedBytes + 1), 0) > limits.compressedBytes) reject("archive-limit");
  const sources: (Awaited<ReturnType<typeof blueprint>> & { selected: ReturnType<typeof selectedOperations> })[] = [], issues: CompositionIssue[] = [];
  let total = 0, count = 0;
  for (const source of input.sources) {
    check(options);
    let parsed: Awaited<ReturnType<typeof blueprint>> | undefined;
    try {
      parsed = await blueprint(source, options);
      total += parsed.unpackedBytes; count += parsed.files.size;
      if (total > limits.unpackedBytes || count > limits.files) reject("archive-limit");
      sources.push({ ...parsed, selected: selectedOperations(parsed, source.entryIds) });
    } catch (error) {
      options.signal?.throwIfAborted();
      if (!(error instanceof PluginInspectionError)) throw error;
      issues.push({ scope: "source", projectId: source.projectId, packageName: parsed?.root.name, packageVersion: parsed?.root.version,
        code: error.code, location: error.location, diagnostic: error.diagnostic });
    }
  }
  if (issues.length) throw new PluginCompositionError(issues);
  const files: ArchiveIndex = new Map(), signatures = new Map<string, { signature: string; project: string }>();
  const names = new Map<string, string>(), pins = new Map<string, PluginDependency>(), operations: Operation[] = [], recipe: PluginCompositionSource[] = [];
  const overrides = new Map<string, { value: string; project: string }>();
  for (const source of sources) {
    const project = source.preview.projectId;
    for (const pkg of source.packages.packages.values()) {
      if (pkg.name === input.target.packageName) fail("composition-root-name-conflict", [project], "open-dependency", "package.json");
      const members = ownPackageFiles(source.files, pkg.root);
      const signature = JSON.stringify(members.map(([path, file]) => [path, file.sha256, file.mode ?? 0o644]));
      const previous = signatures.get(pkg.name);
      if (previous && previous.signature !== signature) fail("composition-package-conflict", [previous.project, project], "open-dependency", "package.json");
      if (!previous) {
        signatures.set(pkg.name, { signature, project }); names.set(pkg.name, pkg.version);
        for (const [path, file] of members) files.set("node_modules/" + pkg.name + "/" + path, file);
      }
      for (const pin of enterpriseDependencies(pkg.manifest.mothership)) {
        const existing = pins.get(pin.resourceId);
        if (existing && (existing.kind !== pin.kind || existing.versionId !== pin.versionId)) fail("composition-resource-conflict", sources.map(source => source.preview.projectId), "manifest", "package.json");
        pins.set(pin.resourceId, pin);
      }
    }
    const selected = source.selected;
    for (const operation of selected.operations) {
      if (!Array.isArray(operation.insert) && typeof operation.id === "string") {
        const value = JSON.stringify(operation), previous = overrides.get(operation.id);
        if (previous && previous.project !== project && previous.value !== value) fail("composition-config-conflict", [previous.project, project]);
        overrides.set(operation.id, { value, project });
      }
      operations.push(operation);
    }
    recipe.push({ projectId: project, packageName: source.root.name, packageVersion: source.root.version,
      entryIds: selected.ids, sha256: packageFingerprint(source.files, "") });
  }
  const put = (path: string, value: string) => { const bytes = Buffer.from(value); files.set(path, { bytes, sha256: createHash("sha256").update(bytes).digest("hex"), mode: 0o644 }); };
  put("package.json", JSON.stringify({ name: input.target.packageName, version: input.target.packageVersion, description: input.target.description ?? "",
    engines: { dsh: options.dshVersion }, dependencies: Object.fromEntries(names), bundledDependencies: [...names.keys()],
    dsh: { bundle: { patch: "./cordis.patch.yml" } }, mothership: { dependencies: [...pins.values()], composition: recipe } }));
  put("cordis.patch.yml", stringify(operations));
  const archive = pack(), output = buffer(archive);
  for (const [path, file] of [...files].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    check(options);
    archive.entry({ name: "package/" + path, mode: file.mode ?? 0o644, mtime: new Date(0), uid: 0, gid: 0 }, file.bytes);
  }
  archive.finalize();
  const expanded = await output;
  if (expanded.length > limits.unpackedBytes) reject("archive-limit");
  const bytes = gzipSync(expanded);
  try {
    const inspected = await inspectPluginArchive(bytes, options);
    return { bytes, preview: { ...inspected.definition, name: inspected.name } };
  } catch (error) {
    options.signal?.throwIfAborted();
    if (!(error instanceof PluginInspectionError)) throw error;
    const failureFile = error.diagnostic?.file ?? error.location;
    const affected = sources.filter(source => [...source.packages.packages.values()].some(pkg => failureFile?.startsWith("node_modules/" + pkg.name + "/")));
    const source = affected.length === 1 ? affected[0] : undefined;
    const localPath = (path: string | undefined) => {
      if (!source || !path) return path;
      const owner = [...source.packages.packages.values()].find(pkg => path.startsWith("node_modules/" + pkg.name + "/"));
      return owner ? posix.join(owner.root, path.slice(("node_modules/" + owner.name + "/").length)) : path;
    };
    const issue: CompositionIssue = { scope: source ? "source" : "bundle", code: error.code,
      diagnostic: error.diagnostic ? { ...error.diagnostic, file: localPath(error.diagnostic.file) } : undefined, location: localPath(error.location),
      projectId: source?.preview.projectId, packageName: source?.root.name, packageVersion: source?.root.version,
      relatedProjects: (affected.length ? affected : sources).map(source => source.preview.projectId) };
    throw new PluginCompositionError([issue]);
  }
}
