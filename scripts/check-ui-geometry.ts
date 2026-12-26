import { parseSync, Visitor, type ESTree } from "rolldown/utils";

const radiusPropNames = new Set([
  "borderRadius",
  "borderTopLeftRadius", "borderTopRightRadius", "borderBottomLeftRadius", "borderBottomRightRadius",
  "borderStartStartRadius", "borderStartEndRadius", "borderEndStartRadius", "borderEndEndRadius",
]);

function normalizePath(path: string) {
  return path.replaceAll("\\", "/");
}

function lineOf(source: string, index: number) {
  return source.slice(0, Math.max(0, index)).split("\n").length;
}

function propertyName(node: { computed: boolean; key: ESTree.Node }): string | undefined {
  if (node.computed) return undefined;
  if (node.key.type === "Identifier") return node.key.name;
  if (node.key.type === "Literal" && typeof node.key.value === "string") return node.key.value;
  return undefined;
}

function unwrapExpression(node: ESTree.Node): ESTree.Node {
  let current = node;
  for (;;) {
    if (current.type === "ParenthesizedExpression" || current.type === "TSAsExpression" || current.type === "TSSatisfiesExpression") {
      current = current.expression;
    } else return current;
  }
}

function staticScalar(node: ESTree.Node): string | number | undefined {
  const value = unwrapExpression(node);
  if (value.type === "Literal" && (typeof value.value === "string" || typeof value.value === "number")) return value.value;
  if (value.type === "TemplateLiteral" && value.expressions.length === 0) return value.quasis[0]?.value.cooked ?? value.quasis[0]?.value.raw;
  return undefined;
}

function parseTsx(path: string, source: string): { program: ESTree.Program; offset: number; error?: undefined } | { error: string } {
  const first = parseSync(path, source);
  if (!first.errors.length) return { program: first.program, offset: 0 };
  if (path.endsWith(".tsx")) {
    const wrapped = parseSync(path, `<_ ${source} />`);
    if (!wrapped.errors.length) return { program: wrapped.program, offset: 3 };
  }
  return { error: `${path}:1: Could not parse file for UI checks (${first.errors[0]!.message}).` };
}

/** Console surfaces consume shared radii. Circles, proportional artwork, pill badges and flush edges have no pixel radius. */
export function checkGeometry(rawPath: string, source: string): string[] {
  const path = normalizePath(rawPath);
  if (!/^(?:app\/web\/src|packages\/(?:ui\/src|[^/]+\/web))\//.test(path) ||
      path.includes("/__tests__/") || path === "packages/ui/src/theme.ts") return [];
  const failures: string[] = [];
  const hasNonzeroPx = (value: string) => [...value.matchAll(/\b(\d*\.?\d+)px\b/gi)].some(part => Number(part[1]) !== 0);
  if (path.endsWith(".css")) {
    const clean = source.replace(/\/\*[\s\S]*?\*\//g, comment => comment.replace(/[^\n]/g, " "));
    const declaration = /\bborder-(?:(?:top|bottom)-(?:left|right)-|(?:start|end)-(?:start|end)-)?radius\s*:([^;{}]+)/gi;
    for (const match of clean.matchAll(declaration)) {
      if (!hasNonzeroPx(match[1]!)) continue;
      failures.push(`${path}:${lineOf(clean, match.index)}: Choose a shared --ms-*-radius by role (docs/developer/design-system/foundations.md).`);
    }
    return failures;
  }
  const parsed = parseTsx(path, source);
  if (parsed.error !== undefined) return [parsed.error];
  const { program, offset } = parsed;
  new Visitor({
    Property(node) {
      const name = propertyName(node);
      if (!name || !radiusPropNames.has(name)) return;
      const scalar = staticScalar(node.value);
      const bad = (typeof scalar === "number" && scalar !== 0) || (typeof scalar === "string" && hasNonzeroPx(scalar));
      if (!bad) return;
      failures.push(`${path}:${lineOf(source, node.start - offset)}: Choose a shared --ms-*-radius by role (docs/developer/design-system/foundations.md).`);
    },
  }).visit(program);
  return failures;
}

function isInsetOnlyShadow(value: string): boolean {
  const trimmed = value.trim().toLowerCase();
  if (trimmed === "none") return true;
  let depth = 0;
  let start = 0;
  const parts: string[] = [];
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === "(") depth++;
    else if (trimmed[i] === ")") depth--;
    else if (trimmed[i] === "," && depth === 0) {
      parts.push(trimmed.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(trimmed.slice(start).trim());
  return parts.length > 0 && parts.every(part => /^inset\b/.test(part));
}

/** Enforces high-signal UI guardrails so feature pages stay on shared drawers, live validation and elevation rules. */
export function checkUiConventions(rawPath: string, source: string): string[] {
  const path = normalizePath(rawPath);
  if (!/^(?:app\/web\/src|packages\/[^/]+\/web)\//.test(path) || path.includes("/__tests__/")) return [];
  const failures: string[] = [];

  if (path.endsWith(".css")) {
    const clean = source.replace(/\/\*[\s\S]*?\*\//g, comment => comment.replace(/[^\n]/g, " "));
    // Login orbit artwork owns its decorative shadows; regular feature CSS leaves elevation to shared surfaces.
    if (/^packages\/[^/]+\/web\//.test(path) && path !== "packages/identity/web/login.css") {
      for (const match of clean.matchAll(/\bbox-shadow\s*:([^;{}]+)/gi)) {
        if (isInsetOnlyShadow(match[1]!)) continue;
        failures.push(`${path}:${lineOf(clean, match.index)}: Leave elevation shadows to shared surfaces and Ant Design overlays (docs/developer/design-system/foundations.md#形状和层次).`);
      }
    }
    return failures;
  }

  const parsed = parseTsx(path, source);
  if (parsed.error !== undefined) return [parsed.error];
  const { program, offset } = parsed;
  const isFeaturePage = /^packages\/[^/]+\/web\//.test(path);
  new Visitor({
    ImportDeclaration(node) {
      if (path === "app/web/src/console.tsx" || node.importKind === "type" || node.source.value !== "antd") return;
      for (const spec of node.specifiers) {
        if (spec.type === "ImportSpecifier" && spec.importKind !== "type" &&
            spec.imported.type === "Identifier" && spec.imported.name === "Drawer") {
          failures.push(`${path}:${lineOf(source, spec.start - offset)}: Use WorkDrawer or SystemResourceDrawer instead of importing Drawer directly from antd (docs/developer/design-system/components.md#工作界面).`);
        }
      }
    },
    Property(node) {
      const name = propertyName(node);
      if (name === "message" && node.value.type === "CallExpression" &&
          node.value.callee.type === "Identifier" && (node.value.callee.name === "t" || node.value.callee.name === "translate")) {
        failures.push(`${path}:${lineOf(source, node.start - offset)}: Use requiredTextRules() or translatedText() instead of static message: t(...)/translate(...) (docs/developer/design-system/components.md#工作界面).`);
      }
      if (isFeaturePage && name === "boxShadow") {
        const scalar = staticScalar(node.value);
        if (typeof scalar === "string" && isInsetOnlyShadow(scalar)) return;
        failures.push(`${path}:${lineOf(source, node.start - offset)}: Leave elevation shadows to shared surfaces and Ant Design overlays (docs/developer/design-system/foundations.md#形状和层次).`);
      }
    },
  }).visit(program);
  return failures;
}
