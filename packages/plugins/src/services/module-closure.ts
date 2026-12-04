import { parse, type Node } from "acorn";
import { simple } from "acorn-walk";
import type { ArchiveIndex } from "./inspection-types";
import { reject } from "./inspection-types";
import { type indexPackages } from "./package-index";

type Packages = ReturnType<typeof indexPackages>;

/** Walks literal module requests only. A candidate is never installed or evaluated during inspection. */
export function createModuleCheck(files: ArchiveIndex, packages: Packages) {
  const visited = new Set<string>();
  return (entry: string, client: boolean) => {
    const pending = [entry];
    while (pending.length) {
      const path = pending.pop()!;
      const key = (client ? "web:" : "host:") + path;
      if (visited.has(key)) continue;
      visited.add(key);
      if (!/\.(?:c|m)?js$/i.test(path)) reject("missing-entry");
      let ast;
      try {
        const contents = new TextDecoder("utf-8", { fatal: true }).decode(files.get(path)!.bytes);
        ast = parse(contents, { sourceType: path.endsWith(".cjs") ? "commonjs" : "module", ecmaVersion: "latest" });
      } catch {
        reject("missing-entry");
      }
      function request(source: Node | undefined, requireMode = false) {
        if (!source || source.type !== "Literal" || !("value" in source) || typeof source.value !== "string")
          reject("open-dependency");
        const target = packages.resolve(path, source.value, client, requireMode);
        if (target?.endsWith(".json")) {
          // JSON modules may contain scalar or array roots.
          try {
            JSON.parse(files.get(target)!.bytes.toString("utf8"));
          } catch {
            reject("manifest");
          }
        } else if (target) pending.push(target);
      }
      simple(ast, {
        ImportDeclaration: (node) => request(node.source),
        ExportAllDeclaration: (node) => request(node.source),
        ExportNamedDeclaration: (node) => {
          if (node.source) request(node.source);
        },
        ImportExpression: (node) => request(node.source),
        CallExpression(node) {
          const callee = node.callee;
          if (callee.type === "Identifier" && callee.name === "require") request(node.arguments[0], true);
          if (
            callee.type === "MemberExpression" &&
            callee.object.type === "Identifier" &&
            callee.property.type === "Identifier" &&
            ((callee.object.name === "require" && callee.property.name === "resolve") ||
              (callee.object.name === "module" && callee.property.name === "require"))
          )
            request(node.arguments[0], true);
        },
      });
    }
  };
}
