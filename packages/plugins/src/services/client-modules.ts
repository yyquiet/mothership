import { posix } from "node:path";
import { parse, type Expression, type Node, type ObjectExpression, type Property } from "acorn";
import { simple } from "acorn-walk";
import { analyze } from "eslint-scope";
import { reject, type ArchiveIndex, type PluginCompatibility } from "./inspection-types";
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

function isRegistration(callee: Node) {
  if (callee.type !== "MemberExpression") return false;
  const member = callee as Extract<Expression, { type: "MemberExpression" }>;
  const word = (expr: typeof member, key: string) =>
    expr.computed ? literal(expr.property) === key : expr.property.type === "Identifier" && expr.property.name === key;
  return (
    word(member, "load") &&
    member.object.type === "MemberExpression" &&
    word(member.object, "__ModuleLoader__") &&
    member.object.object.type === "Identifier" &&
    ["window", "globalThis"].includes(member.object.object.name)
  );
}

/** Resolve the registration factory's lexical first parameter, including minified parameter names and inner closures. */
function requests(bytes: Buffer, owner: string, chunk?: string) {
  let ast, scopes;
  try {
    ast = parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes), {
      sourceType: "script",
      ecmaVersion: "latest",
      ranges: true,
    });
    scopes = analyze(ast as Parameters<typeof analyze>[0], { sourceType: "script", ecmaVersion: 2024 });
  } catch {
    reject("missing-entry");
  }
  const freeRequire = new Set<object>(
    scopes.globalScope?.through.filter((ref) => ref.identifier.name === "require").map((ref) => ref.identifier),
  );
  const registrations: ObjectExpression[] = [];
  simple(ast, {
    CallExpression(call) {
      if (freeRequire.has(call.callee.type === "MemberExpression" ? call.callee.object : call.callee))
        reject("open-dependency");
      if (!isRegistration(call.callee)) return;
      if (call.arguments.length !== 1 || call.arguments[0]?.type !== "ObjectExpression") reject("missing-entry");
      registrations.push(call.arguments[0]);
    },
    ImportExpression() {
      reject("open-dependency");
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
  if (parameter.type !== "Identifier") reject("open-dependency");
  const variable = scopes.acquire(factory as Parameters<typeof scopes.acquire>[0], true)?.set.get(parameter.name);
  if (!variable) reject("open-dependency");
  const refs = new Set<object>(variable.references.map((r) => r.identifier));
  const found: { request: string; async: boolean }[] = [];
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
        : "require";
      if (method === "asset") return;
      if (method !== "require" && method !== "async") reject("open-dependency");
      const request = literal(call.arguments[0]);
      if (!request || call.arguments.length !== 1) reject("open-dependency");
      found.push({ request, async: method === "async" });
    },
  });
  // Passing the loader as arbitrary data leaves the module edges indeterminate.
  if (refs.size) reject("open-dependency");
  return found;
}

/** Validate declarations on mounted package roots and their native classic-script distribution. */
export function inspectClients(
  files: ArchiveIndex,
  root: PackageInfo,
  mounted: Set<PackageInfo>,
  compatibility: PluginCompatibility,
) {
  const graph = new Set(compatibility.clientGraph);
  const seed = new Set(compatibility.clientSeeds);
  const candidates = new Set([root, ...mounted]);
  const clients = [];
  for (const pkg of candidates) {
    const dsh = pkg.manifest.dsh === undefined ? {} : object(pkg.manifest.dsh);
    if (dsh.client === undefined) continue;
    const client = object(dsh.client);
    if (client.platform !== "web" || (client.immediately !== undefined && typeof client.immediately !== "boolean"))
      reject("manifest");
    if (mounted.has(pkg)) graph.add(pkg.name);
    const declared = object(pkg.manifest.exports ?? {})["./client"];
    const selected = typeof declared === "string" ? declared : declared && object(declared).default;
    clients.push({ pkg, client, entry: localFile(files, pkg.root, selected) });
  }
  const provided = (request: string) =>
    seed.has(request) ||
    graph.has(stripClient(request)) ||
    compatibility.clientBootstrap.includes(stripClient(request));
  for (const { pkg, client, entry } of clients) {
    const arrived = new Set(compatibility.clientBootstrap);
    for (const [field, offer] of [
      ["inject", (n: string) => graph.has(n)],
      ["external", provided],
    ] as const) {
      const declarations = client[field];
      if (
        declarations !== undefined &&
        (!Array.isArray(declarations) || declarations.some((n) => typeof n !== "string" || !offer(n)))
      )
        reject("open-dependency");
      if (Array.isArray(declarations))
        for (const dep of declarations) {
          const id = stripClient(dep);
          if (id === pkg.name) reject("open-dependency");
          arrived.add(id);
        }
    }
    const pending: [string, string?][] = [[entry]],
      visited = new Set<string>();
    while (pending.length) {
      const [path, chunk] = pending.pop()!;
      if (visited.has(path)) continue;
      visited.add(path);
      for (const edge of requests(files.get(path)!.bytes, pkg.name, chunk)) {
        if (edge.async && edge.request.startsWith("./")) {
          const file = edge.request.slice(2);
          if (!chunkName.test(file)) reject("open-dependency");
          pending.push([localFile(files, posix.dirname(entry), file), file]);
        } else if (
          edge.async ? !provided(edge.request) : !seed.has(edge.request) && !arrived.has(stripClient(edge.request))
        )
          reject("open-dependency");
      }
    }
  }
}
