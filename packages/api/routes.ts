/** External formats have their own error and success contracts. Keep exemptions narrow. */
const protocols: [RegExp, string][] = [
  [/^\/health$/, "deployment probe"],
  [/^\/openapi(?:\/json)?$/, "OpenAPI document and viewer"],
  [/^\/downloads\/(?:cloud-dsh|local-workbench)\//, "release artifacts and bootstrap scripts"],
  [/^\/api\/auth(?:\/|$)/, "Better Auth and OIDC"],
  [/^\/api\/knowledge-native\/(?:authorize|open\/[^/]+)\/?$/, "native knowledge gateway"],
  [/^\/api\/v1\/runtime\/(?:mcp|knowledge)\/[^/]+\/?$/, "MCP Streamable HTTP"],
  [/^\/api\/v1\/runtime\/models\/[^/]+\/chat\/completions\/?$/, "Chat Completions and SSE"],
  [/^\/api\/v1\/local-workbenches\/(?:control|data\/[^/]+)\/?$/, "device WebSocket upgrade"],
];

const internal = new Set([
  "account-sessions", "agents", "grant-subjects", "invitations", "knowledge", "mcp", "me", "model-gateway",
  "organizations", "plugins", "sandbox-resources", "skills", "users", "workspace-resources",
]);
const components = new Set(["runtime", "local-workbenches", "workbench"]);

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
  if (method === "GET") {
    if (/^\/api\/knowledge\/[^/]+\/documents\/?$/.test(path)) return "page";
    if (/^\/api\/(v1\/runtime\/)?skills\/.*\/(file|archive)\/?$/.test(path) ||
        /^\/api\/v1\/runtime\/plugins\/catalog\/[^/]+\/versions\/[^/]+\/download\/?$/.test(path)) return "binary";
    if (/^\/api\/plugins\/.*\/file\/?$/.test(path)) return "mixed";
  }
  return "json";
}

const creationPaths = [
  /^\/api\/knowledge\/[^/]+\/documents\/(files|text|url)$/,
  /^\/api\/organizations\/[^/]+\/models\/[^/]+\/versions$/,
  /^\/api\/(users|organizations|invitations|model-gateway\/models|knowledge|mcp|agents|skills)$/,
  /^\/api\/organizations\/[^/]+\/(invitations|sandboxes|models)$/,
  /^\/api\/(workspace|sandbox)-resources\/(nodes|pools)$/,
];

/** Idempotent device operations distinguish a new object from replay via their own status. */
export function isCreation(method: string, path: string) {
  return method === "POST" && creationPaths.some(pattern => pattern.test(path.replace(/\/$/, "")));
}

/** Check only unmatched requests. Business 404s and protocol handlers must keep their own semantics. */
export function allowedMethods(routes: readonly { method: string; path: string }[], request: Request) {
  const pathname = new URL(request.url).pathname;
  if (classify(pathname, request.method) === "native") return;
  const segments = pathname.replace(/\/$/, "").split("/");
  const methods = new Set<string>();
  for (const { method, path } of routes) {
    const parts = path.split("/");
    if (parts.length !== segments.length || !parts.every((part, i) =>
      part.startsWith(":") ? !!segments[i] : part === segments[i])) continue;
    if (method === request.method || nativeProtocol(path)) return;
    methods.add(method);
  }
  return methods.size ? [...methods].join(", ") : undefined;
}

/** Document operations may return a view before indexing or deletion has finished. */
export function isDocumentWrite(method: string, path: string) {
  return ["POST", "PATCH", "DELETE"].includes(method) && /^\/api\/knowledge\/[^/]+\/documents\//.test(path);
}
