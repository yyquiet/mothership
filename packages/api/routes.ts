/** External formats have their own error and success contracts. Keep exemptions narrow. */
const protocols: [RegExp, string][] = [
  [/^\/health$/, "deployment probe"],
  [/^\/openapi(?:\/json)?$/, "OpenAPI document and viewer"],
  [/^\/downloads\/(?:cloud-dsh|local-workbench)\//, "release artifacts and bootstrap scripts"],
  [/^\/api\/auth(?:\/|$)/, "Better Auth and OIDC"],
  [/^\/api\/knowledge-native\/(?:authorize|open\/[^/]+)\/?$/, "native knowledge gateway"],
  [/^\/api\/v1\/runtime\/(?:mcp|knowledge|extension-resources)\/[^/]+\/?$/, "MCP Streamable HTTP"],
  [/^\/api\/v1\/runtime\/models\/[^/]+\/chat\/completions\/?$/, "Chat Completions and SSE"],
  [/^\/api\/v1\/local-workbenches\/(?:control|data\/[^/]+)\/?$/, "device WebSocket upgrade"],
];

const internal = new Set([
  "scheduler", "console-extensions", "extension-resources", "extension-resource-types", "enterprise-directories",
  "app-exports", "account-sessions", "agents", "grant-subjects", "invitations", "knowledge", "mcp", "me", "model-gateway",
  "organizations", "plugins", "sandbox-resources", "skills", "users", "workspace-resources",
]);
const components = new Set(["extensions", "runtime", "local-workbenches", "workbench"]);

/** Resolve a declared exception for both actual requests and parameterized route descriptions. */
export function nativeProtocol(path: string) {
  return protocols.find(([pattern]) => pattern.test(path))?.[1];
}

/** Return an actionable diagnosis for a route outside the supported API surface. */
export function contractIssue(method: string, path: string): string | undefined {
  if (nativeProtocol(path)) return;
  if (!["GET", "POST", "PATCH", "PUT", "DELETE"].includes(method)) return "未声明的方法或协议";
  const segments = path.split("/").slice(1);
  if (segments.some(segment => !/^(?:[a-z][a-z0-9]*(?:-[a-z0-9]+)*|:[a-z][a-zA-Z0-9]*)$/.test(segment)))
    return "路径应使用小写短横线和 camelCase 参数";
  const [prefix, family, group, resource] = segments;
  if (prefix !== "api") return "缺少 /api 前缀";
  if (family === "open" && group === "v1" && resource) return;
  if (family === "v1" && group && components.has(group) && resource) return;
  if (family && internal.has(family) && !segments.some(s => /^v\d+$/.test(s))) return;
  return "未登记的接口分类或错误的版本位置";
}

/** Files can contain JSON bytes too. Only plugin previews negotiate JSON versus a raw download. */
export function classify(path: string, method: string) {
  if (!path.startsWith("/api/") || nativeProtocol(path)) return "native";
  if (method === "POST" && /^\/api\/v1\/extensions\/[^/]+\/operations\/[^/]+\/stream\/?$/.test(path)) return "stream";
  if (method === "GET") {
    if (/^\/api\/(?:v1\/workbench\/)?app-exports\/[^/]+\/download\/?$/.test(path)) return "binary";
    if (/^\/api\/scheduler\/runs\/?$/.test(path)) return "page";
    if (/^\/api\/v1\/extensions\/[^/]+\/assets\/[^/]+\/?$/.test(path)) return "binary";
    if (/^\/api\/v1\/(?:extensions|runtime\/extension-resources)\/[^/]+\/files\/[^/]+\/?$/.test(path)) return "binary";
    if (/^\/api\/knowledge\/[^/]+\/documents\/?$/.test(path)) return "page";
    if (/^\/api\/(v1\/runtime\/)?skills\/.*\/(file|archive)\/?$/.test(path) ||
        /^\/api\/v1\/runtime\/plugins\/catalog\/[^/]+\/versions\/[^/]+\/download\/?$/.test(path)) return "binary";
    if (/^\/api\/plugins\/.*\/file\/?$/.test(path)) return "mixed";
  }
  return "json";
}

const creationPaths = [
  /^\/api\/knowledge\/[^/]+\/documents\/(files|text|url)$/,
  /^\/api\/(users|organizations|invitations|model-gateway\/models|knowledge|mcp|agents|skills|extension-resources)$/,
  /^\/api\/organizations\/[^/]+\/(invitations|sandboxes)$/,
  /^\/api\/(workspace|sandbox)-resources\/(nodes|pools)$/,
];

/** Idempotent device operations distinguish a new object from replay via their own status. */
export function isCreation(method: string, path: string) {
  return method === "POST" && creationPaths.some(pattern => pattern.test(path.replace(/\/$/, "")));
}

/** Recover only registered templates for errors raised before the framework's transform hook. */
export function matchErrorRoute(routes: readonly { method: string; path: string }[], request: Request) {
  const pathname = new URL(request.url).pathname;
  if (classify(pathname, request.method) === "native") return;
  const segments = pathname.replace(/\/$/, "").split("/");
  const methods = new Set<string>();
  let route: string | undefined;
  for (const { method, path } of routes) {
    const parts = path.split("/");
    if (parts.length !== segments.length || !parts.every((part, i) =>
      part.startsWith(":") ? !!segments[i] : part === segments[i])) continue;
    if (nativeProtocol(path)) return;
    if (method === request.method) return { route: path };
    if (!route || path === pathname) route = path;
    methods.add(method);
  }
  return route ? { route, allow: [...methods].join(", ") } : undefined;
}

/** Document operations may return a view before indexing or deletion has finished. */
export function isDocumentWrite(method: string, path: string) {
  return ["POST", "PATCH", "DELETE"].includes(method) && /^\/api\/knowledge\/[^/]+\/documents\//.test(path);
}
