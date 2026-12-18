import { recordRequestError } from "../logging/http-logger";
import { isValidClusterApiKey } from "../security/api-auth";
import { ProxyError, type ProxyService } from "../services/proxy-service";
import type { ClusterConfig } from "../types";

export function handleProxyRequest(
  config: ClusterConfig,
  proxy: ProxyService,
  request: Request,
  set: { status?: number | string },
) {
  const pathname = new URL(request.url).pathname;
  const serverMatch = pathname.match(/^\/api\/v1\/servers\/([^/]+)\/proxy\/?(.*)$/);
  const sandboxMatch = pathname.match(/^\/api\/v1\/sandboxes\/([^/]+)\/proxy\/?(.*)$/);
  if (!serverMatch && !sandboxMatch) return;
  if (!isValidClusterApiKey(request, config)) {
    set.status = 401;
    return new ProxyError(401, "invalid cluster service credentials", "UNAUTHORIZED").response();
  }
  if (
    serverMatch &&
    request.headers.get("x-cluster-native-admin") === "true" &&
    (request.headers.has("origin") || [...request.headers.keys()].some((name) => name.startsWith("sec-fetch-")))
  )
    return new ProxyError(403, "node administration requires a service request", "FORBIDDEN").response();
  const target = serverMatch ?? sandboxMatch;
  let id: string;
  try {
    id = decodeURIComponent(target![1]!);
  } catch {
    return new ProxyError(400, "invalid resource ID", "INVALID_REQUEST").response();
  }
  return proxy
    .proxy(request, target?.[2] ?? "", serverMatch ? id : undefined, sandboxMatch ? id : undefined)
    .catch((error: unknown) => {
      recordRequestError(request, error);
      const proxyError = error instanceof ProxyError ? error : new ProxyError(502, "proxy request failed");
      return proxyError.response();
    });
}
