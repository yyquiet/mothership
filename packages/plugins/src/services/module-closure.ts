import { parse, type Node, type Expression, type TryStatement, type AssignmentExpression } from "acorn";
import type { InspectionWarnings } from "./inspection-warnings";
import { ancestor, simple } from "acorn-walk";
import type { ArchiveIndex } from "./inspection-types";
import { diagnosticAt, PluginInspectionError, reject } from "./inspection-types";
import { type indexPackages } from "./package-index";

type Packages = ReturnType<typeof indexPackages>;

/** Recognize explicit catch fallbacks, never empty handlers, rethrows or a different function's try. */
function hasFallback(parents: Node[], asyncImport: boolean) {
  const callParent = parents.at(-2)?.type === "AwaitExpression" ? parents.at(-3) : parents.at(-2);
  const assignment = callParent?.type === "AssignmentExpression" ? callParent as AssignmentExpression : undefined;
  const binding = assignment?.left.type === "Identifier" ? assignment.left.name : undefined;
  let awaited = !asyncImport;
  for (let i = parents.length - 2; i >= 0; i--) {
    const node = parents[i]!;
    if (node.type === "AwaitExpression") awaited = true;
    if (node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression") return false;
    if (node.type !== "TryStatement") continue;
    const attempt = node as TryStatement;
    if (attempt.block !== parents[i + 1] || !attempt.handler) continue;
    const handler = attempt.handler.body;
    let throws = false;
    simple(handler, { ThrowStatement() { throws = true; } });
    return awaited && !throws && handler.body.some(statement =>
      (statement.type === "ReturnStatement" && statement.argument) ||
      (statement.type === "ExpressionStatement" && statement.expression.type === "AssignmentExpression" &&
        statement.expression.operator === "=" && statement.expression.left.type === "Identifier" &&
        statement.expression.left.name === binding));
  }
  return false;
}

function literal(source: Expression) {
  if (source.type === "Literal" && typeof source.value === "string") return source.value;
  if (source.type === "TemplateLiteral" && !source.expressions.length) return source.quasis[0]?.value.cooked;
}

/** Walk declared and statically known edges without executing plugin code. */
export function createModuleCheck(files: ArchiveIndex, packages: Packages, warnings: InspectionWarnings) {
  const visited = new Set<string>();
  return (entry: string) => {
    const pending = [entry];
    while (pending.length) {
      const path = pending.pop()!;
      const key = path;
      if (visited.has(key)) continue;
      visited.add(key);
      if (!/\.(?:c|m)?js$/i.test(path)) reject("missing-entry");
      let ast;
      let contents: string;
      try {
        contents = new TextDecoder("utf-8", { fatal: true }).decode(files.get(path)!.bytes);
        ast = parse(contents, { sourceType: path.endsWith(".cjs") ? "commonjs" : "module", ecmaVersion: "latest" });
      } catch {
        reject("missing-entry");
      }
      function request(source: Expression | undefined, requireMode = false, parents?: Node[]) {
        if (!source) reject("open-dependency", path);
        const ref = literal(source);
        if (ref == null) {
          if (source.type === "Literal") reject("open-dependency", path);
          warnings.add(requireMode ? "dynamicRequire" : "dynamicImport", path);
          return;
        }
        if (parents && packages.missingOptional(path, ref) && hasFallback(parents, !requireMode)) {
          warnings.add("optionalFallback", path);
          return;
        }
        let target;
        try { target = packages.resolve(path, ref, requireMode); }
        catch (error) {
          if (error instanceof PluginInspectionError && error.diagnostic)
            reject(error.code, error.location, diagnosticAt(error.diagnostic.rule, path, contents, source.start,
              ref.startsWith("../") && error.location ? error.location : ref));
          throw error;
        }
        if (target?.endsWith(".json")) {
          // JSON modules may contain scalar or array roots.
          try {
            JSON.parse(files.get(target)!.bytes.toString("utf8"));
          } catch {
            reject("manifest");
          }
        } else if (target) pending.push(target);
      }
      ancestor(ast, {
        ImportDeclaration: (node) => request(node.source),
        ExportAllDeclaration: (node) => request(node.source),
        ExportNamedDeclaration: (node) => {
          if (node.source) request(node.source);
        },
        ImportExpression: (node, _state, parents) => request(node.source, false, parents),
        CallExpression(node, _state, parents) {
          const arg = node.arguments[0];
          const callee = node.callee;
          if (callee.type === "Identifier" && callee.name === "require") request(arg?.type === "SpreadElement" ? undefined : arg, true, parents);
          if (
            callee.type === "MemberExpression" &&
            callee.object.type === "Identifier" &&
            callee.property.type === "Identifier" &&
            ((callee.object.name === "require" && callee.property.name === "resolve") ||
              (callee.object.name === "module" && callee.property.name === "require"))
          )
            request(arg?.type === "SpreadElement" ? undefined : arg, true, parents);
        },
      });
    }
  };
}
