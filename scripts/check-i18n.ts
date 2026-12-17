import { parseSync, Visitor, type ESTree } from "rolldown/utils";

const displayProps = new Set([
  "title", "label", "placeholder", "aria-label", "alt", "description", "message", "okText", "cancelText",
  "tooltip", "children", "emptyText", "help", "extra", "content",
]);

// Product terminology and protocol names deliberately shared by both languages.
const terms = new Set([
  "Agent", "Agents", "Skill", "Skills", "MCP", "DSH", "HTTP", "stdio", "Token", "Bearer Token",
  "API", "API Key", "API Base URL", "Anthropic · Messages", "HTTP · Streamable HTTP",
  "Mothership", "MOTHERSHIP", "WeKnora", "Tokens", "SDK", "CPU", "MiB", "GiB", "SHA-256", "sha256", "v", "Bundle v",
]);

function isTechnicalText(text: string) {
  if (terms.has(text.replace(/^[·→\s]+|[·↗/:\s]+$/gu, ""))) return true;
  // Environment variables, colors, paths, example addresses, commands and JSON input.
  return /^[A-Z]+(?:_[A-Z]+)+$|^#[\da-fA-F]{3,8}$/.test(text)
    || /^(?:https?:\/\/|@?[a-z\d.-]+\/|\S+@\S+\.)\S+$/.test(text)
    || /^-\w+\s+@[\w-]+\/[\w-]+$/.test(text)
    || /^\{"\w+":.*\}$/.test(text);
}

/** Inspect displayed expressions without treating their conditions, IDs or translation arguments as copy. */
export function checkSource(file: string, source: string): string[] {
  const { program, errors } = parseSync(file, source);
  if (errors.length) throw new Error(file + ": " + errors[0].message);
  const findings = new Map<number, string>();
  const report = (node: ESTree.Span, reason: string) => {
    findings.set(node.start, file + ":" + source.slice(0, node.start).split("\n").length + ": " + reason);
  };
  function literal(node: ESTree.Span, value: string, visible = false) {
    const text = value.trim();
    if (!/\p{Script=Han}/u.test(text) && (!visible || !/[a-zA-Z]/.test(text) || isTechnicalText(text))) return;
    report(node, "Move UI text into the locale catalogs: " + text.slice(0, 60));
  }
  function display(node?: ESTree.Node | null) {
    if (!node) return;
    switch (node.type) {
      case "Literal": if (typeof node.value === "string") literal(node, node.value, true); break;
      case "TemplateLiteral":
        for (const part of node.quasis) literal(part, part.value.cooked ?? part.value.raw, true);
        node.expressions.forEach(display);
        break;
      case "JSXExpressionContainer": case "ParenthesizedExpression": case "TSAsExpression": display(node.expression); break;
      case "ConditionalExpression": display(node.consequent); display(node.alternate); break;
      case "LogicalExpression": display(node.right); break;
      case "BinaryExpression": if (node.operator === "+") { display(node.left); display(node.right); } break;
    }
  }

  // A module-level options.map(...) runs immediately, unlike a component or a getter.
  const immediate = new Set<ESTree.Node>();
  let depth = 0;
  const enter = (node: ESTree.Node) => { if (!immediate.has(node)) depth++; };
  const leave = (node: ESTree.Node) => { if (!immediate.has(node)) depth--; };
  new Visitor({
    Literal(node) {
      if (typeof node.value === "string") literal(node, node.value);
    },
    TemplateElement(node) { literal(node, node.value.cooked ?? node.value.raw); },
    JSXText(node) { literal(node, node.value, true); },
    JSXElement(node) { node.children.forEach(display); },
    JSXFragment(node) { node.children.forEach(display); },
    JSXAttribute(node) {
      if (node.name.type === "JSXIdentifier" && displayProps.has(node.name.name)) display(node.value);
    },
    Property(node) {
      if (node.computed) return;
      const key = node.key.type === "Identifier" ? node.key.name : node.key.type === "Literal" ? node.key.value : null;
      if (typeof key !== "string" || !displayProps.has(key)) return;
      // Configuration objects can also contain translation keys and CSS class names.
      if (node.value.type === "Literal" && typeof node.value.value === "string" &&
        /^[a-z]\w*(?:[.-][a-z]\w*)+$/.test(node.value.value)) return;
      display(node.value);
    },
    FunctionDeclaration: enter, "FunctionDeclaration:exit": leave,
    FunctionExpression: enter, "FunctionExpression:exit": leave,
    ArrowFunctionExpression: enter, "ArrowFunctionExpression:exit": leave,
    CallExpression(node) {
      const fn = node.callee;
      if (fn.type === "Identifier") {
        if (!depth && ["translate", "msg", "t"].includes(fn.name))
          report(node, "Translate during render or inside a getter instead of at module initialization.");
        if (fn.name === "h" || fn.name === "createElement") node.arguments.slice(2).forEach(display);
      }
      if (fn.type === "MemberExpression" && !fn.computed && fn.property.type === "Identifier") {
        if (!depth && fn.property.name === "map" && node.arguments[0]) immediate.add(node.arguments[0]);
        if (fn.property.name === "createElement") node.arguments.slice(2).forEach(display);
        if (fn.object.type === "Identifier" && fn.object.name === "message" &&
          ["success", "error", "info", "warning", "loading"].includes(fn.property.name)) display(node.arguments[0]);
      }
    },
  }).visit(program);
  return [...findings.values()];
}
