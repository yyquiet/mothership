import type { InspectionWarnings } from "./inspection-warnings";
import { posix } from "node:path";
import { parse, type Expression, type Node, type ObjectExpression, type Property } from "acorn";
import { simple } from "acorn-walk";
import { analyze } from "eslint-scope";
import { diagnosticAt, reject, type ArchiveIndex, type PluginCompatibility } from "./inspection-types";
import { localFile, object, type PackageInfo } from "./package-index";

const stripClient = (name: string) => (name.endsWith("/client") ? name.slice(0, -7) : name);
const chunkName = /^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.js$/;

/** Literal requests include expression-free template strings emitted by the native build. */
function literal(node: Node | undefined): string | undefined {
  if (node?.type === "Literal" && "value" in node && typeof node.value === "string") return node.value;
  if (node?.type === "TemplateLiteral" && "expressions" in node) {
    const tpl = node as Extract<Expression, { type: "TemplateLiteral" }>;
    if (!tpl.expressions.length) return tpl.quasis[0]?.value.cooked ?? undefined;
  }
}

function property(node: ObjectExpression, key: string): Property | undefined {
  return node.properties.find(
    (p): p is Property =>
      p.type === "Property" &&
      !p.computed &&
      (p.key.type === "Identifier" ? p.key.name === key : literal(p.key) === key),
  );
}

function isRegistration(callee: Node, globalReferences: Set<object>) {
  if (callee.type !== "MemberExpression") return false;
  const member = callee as Extract<Expression, { type: "MemberExpression" }>;
  const word = (expr: typeof member, key: string) =>
    expr.computed ? literal(expr.property) === key : expr.property.type === "Identifier" && expr.property.name === key;
  return (
    word(member, "load") &&
    member.object.type === "MemberExpression" &&
    word(member.object, "__ModuleLoader__") &&
    member.object.object.type === "Identifier" &&
    globalReferences.has(member.object.object) &&
    ["window", "globalThis"].includes(member.object.object.name)
  );
}

/** Resolve the registration factory's lexical first parameter, including minified parameter names and inner closures. */
function requests(bytes: Buffer, owner: string, file: string, warnings: InspectionWarnings, chunk?: string) {
  let ast, scopes;
  let contents: string;
  try {
    contents = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    ast = parse(contents, {
      sourceType: "script",
      ecmaVersion: "latest",
      ranges: true,
    });
    scopes = analyze(ast as Parameters<typeof analyze>[0], { sourceType: "script", ecmaVersion: 2024 });
  } catch {
    reject("missing-entry");
  }
  const globalReferences = new Set<object>(
    scopes.globalScope?.through
      .filter((ref) => !scopes.globalScope?.set.has(ref.identifier.name))
      .map((ref) => ref.identifier),
  );
  const freeRequire = new Set<object>(
    scopes.globalScope?.through.filter((ref) => ref.identifier.name === "require").map((ref) => ref.identifier),
  );
  const registrations: ObjectExpression[] = [];
  simple(ast, {
    CallExpression(call) {
      if (freeRequire.has(call.callee.type === "MemberExpression" ? call.callee.object : call.callee))
        reject("open-dependency", file, diagnosticAt("unsupported-module-loader", file, contents, call.start));
      if (!isRegistration(call.callee, globalReferences)) return;
      if (call.arguments.length !== 1 || call.arguments[0]?.type !== "ObjectExpression") reject("missing-entry");
      registrations.push(call.arguments[0]);
    },
    ImportExpression(node) {
      if (node.source.type !== "Literal" && literal(node.source) === undefined) {
        warnings.add("dynamicImport", file);
        return;
      }
      reject("open-dependency", file, diagnosticAt("client-native-import", file, contents, node.start));
    },
  });
  if (registrations.length !== 1) reject("missing-entry");
  const registration = registrations[0]!;
  const fields = new Set<string>();
  for (const field of registration.properties) {
    if (field.type !== "Property" || field.kind !== "init" || field.computed) reject("missing-entry");
    const key = field.key.type === "Identifier" ? field.key.name : literal(field.key);
    if (!key || fields.has(key)) reject("missing-entry");
    fields.add(key);
  }
  const id = literal(property(registration, "id")?.value);
  const chunkProp = property(registration, "chunk");
  if (
    !id ||
    stripClient(id) !== owner ||
    (chunkProp !== undefined) !== (chunk !== undefined) ||
    literal(chunkProp?.value) !== chunk
  )
    reject("missing-entry");
  const factory = property(registration, "factory")?.value;
  if (factory?.type !== "FunctionExpression" && factory?.type !== "ArrowFunctionExpression") reject("missing-entry");
  const parameter = factory.params[0];
  if (!parameter) return [];
  if (parameter.type !== "Identifier")
    reject("open-dependency", file, diagnosticAt("unsupported-module-loader", file, contents, parameter.start));
  const variable = scopes.acquire(factory as Parameters<typeof scopes.acquire>[0], true)?.set.get(parameter.name);
  if (!variable) reject("open-dependency", file, diagnosticAt("unsupported-module-loader", file, contents, parameter.start));
  const refs = new Set<object>(variable.references.map((r) => r.identifier));
  const found: { request: string; async: boolean; start: number }[] = [];
  simple(factory.body, {
    CallExpression(call) {
      const callee = call.callee;
      const member = callee.type === "MemberExpression" ? callee : undefined;
      const identifier = member?.object ?? callee;
      if (!refs.delete(identifier)) return;
      const method = member
        ? member.computed
          ? literal(member.property)
          : member.property.type === "Identifier"
            ? member.property.name
            : undefined
        : undefined;
      if (method === "asset") return;
      if (member && method !== "async")
        reject("open-dependency", file, diagnosticAt("unsupported-module-loader", file, contents, call.start));
      const request = literal(call.arguments[0]);
      if (request === undefined && call.arguments.length === 1 && call.arguments[0]?.type !== "SpreadElement" && call.arguments[0]?.type !== "Literal") {
        warnings.add("dynamicRequire", file);
        return;
      }
      if (!request || call.arguments.length !== 1)
        reject("open-dependency", file, diagnosticAt("dynamic-module-request", file, contents, call.start));
      found.push({ request, async: method === "async", start: call.start });
    },
  });
  // Passing the loader as arbitrary data leaves the module edges indeterminate.
  if (refs.size) {
    const first = refs.values().next().value as Node;
    reject("open-dependency", file, diagnosticAt("unsupported-module-loader", file, contents, first.start));
  }
  return found;
}

/** Validate declarations on mounted package roots and their native classic-script distribution. */
export function inspectClients(
  files: ArchiveIndex,
  root: PackageInfo,
  mounted: Set<PackageInfo>,
  activeRows: ReadonlySet<string>,
  compatibility: PluginCompatibility,
  warnings: InspectionWarnings,
) {
  const fromProfile = new Set(compatibility.profileRows.map((row) => row.name));
  const stillActive = (id: string) => {
    const provider = compatibility.clientProviders?.[id];
    return provider ? activeRows.has(provider) : !fromProfile.has(id) || activeRows.has(id);
  };
  const graph = new Set(compatibility.clientGraph.filter(stillActive));
  const bootstrap = new Set(compatibility.clientBootstrap.filter(stillActive));
  const seed = new Set(compatibility.clientSeeds);
  const candidates = new Set([root, ...mounted]);
  const clients = [];
  for (const pkg of candidates) {
    const dsh = pkg.manifest.dsh === undefined ? {} : object(pkg.manifest.dsh);
    if (dsh.client === undefined) continue;
    const client = object(dsh.client);
    if (client.platform !== "web" || (client.immediately !== undefined && typeof client.immediately !== "boolean"))
      reject("manifest");
    if (mounted.has(pkg) && activeRows.has(pkg.name)) graph.add(pkg.name);
    const declared = object(pkg.manifest.exports ?? {})["./client"];
    const selected = typeof declared === "string" ? declared : declared && object(declared).default;
    clients.push({ pkg, client, entry: localFile(files, pkg.root, selected) });
  }
  const externals = new Map<string, string[]>();
  const provided = (request: string) =>
    seed.has(request) || graph.has(stripClient(request)) || bootstrap.has(stripClient(request));
  for (const { pkg, client, entry } of clients) {
    const arrived = new Set(bootstrap);
    const edges: string[] = [];
    if (activeRows.has(pkg.name)) externals.set(pkg.name, edges);
    for (const [field, offer] of [
      ["inject", (n: string) => graph.has(n)],
      ["external", provided],
    ] as const) {
      const declarations = client[field];
      if (
        declarations !== undefined &&
        (!Array.isArray(declarations) || declarations.some((n) => typeof n !== "string" || !offer(n)))
      )
        reject("open-dependency", "package.json", { rule: "client-module-unavailable", file: posix.join(pkg.root, "package.json"), reference: Array.isArray(declarations) ? declarations.find(n => typeof n === "string" && !offer(n)) : undefined });
      if (Array.isArray(declarations))
        for (const dep of declarations) {
          const id = stripClient(dep);
          if (id === pkg.name) reject("open-dependency");
          if (graph.has(id)) {
            arrived.add(id);
            if (field === "external") edges.push(id);
          }
        }
    }
    const pending: [string, string?][] = [[entry]],
      visited = new Set<string>();
    while (pending.length) {
      const [path, chunk] = pending.pop()!;
      if (visited.has(path)) continue;
      visited.add(path);
      const bytes = files.get(path)!.bytes;
      for (const edge of requests(bytes, pkg.name, path, warnings, chunk)) {
        if (edge.async && edge.request.startsWith("./")) {
          const file = edge.request.slice(2);
          if (!chunkName.test(file) || file.startsWith("client.node."))
            reject("open-dependency", path, diagnosticAt("client-module-unavailable", path, bytes.toString("utf8"), edge.start, edge.request));
          pending.push([localFile(files, posix.dirname(entry), file), file]);
        } else if (
          edge.async ? !provided(edge.request) : !seed.has(edge.request) && !arrived.has(stripClient(edge.request))
        )
          reject("open-dependency", path, diagnosticAt("client-module-unavailable", path, bytes.toString("utf8"), edge.start, edge.request));
      }
    }
  }
  checkExternalOrder(externals);
}

/** Remove ready rows in dependency order, as native boot forbids cycles before any factory runs. */
function checkExternalOrder(externals: Map<string, string[]>) {
  const consumers = new Map<string, string[]>();
  const remaining = new Map<string, number>();
  const ready: string[] = [];
  for (const [id, names] of externals) {
    const local = names.filter((name) => externals.has(name));
    remaining.set(id, local.length);
    if (!local.length) ready.push(id);
    for (const dep of local) {
      const rows = consumers.get(dep) ?? [];
      rows.push(id);
      consumers.set(dep, rows);
    }
  }
  while (ready.length) {
    const id = ready.pop()!;
    remaining.delete(id);
    for (const row of consumers.get(id) ?? []) {
      const count = remaining.get(row)! - 1;
      remaining.set(row, count);
      if (!count) ready.push(row);
    }
  }
  if (remaining.size) reject("open-dependency");
}
