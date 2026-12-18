import { httpErrors, wireCode, wireCodePattern, projectErrorParams, type ApiFailure, type ApiSuccess, type ApiPage } from "./contracts";
import { classify, isCreation, isDocumentWrite } from "./routes";

function failure(status: number, value: unknown): ApiFailure["error"] {
  const [fallback, description] = httpErrors[status as keyof typeof httpErrors] ?? httpErrors[500];
  if (status === 500 || !value || typeof value !== "object") return { code: fallback, message: description };
  const body = value as Record<string, unknown>;
  const candidate = typeof body.code === "string" && /^[a-zA-Z][a-zA-Z0-9_-]*$/.test(body.code)
    ? wireCode(body.code) : fallback;
  const code = wireCodePattern.test(candidate) ? candidate : fallback;
  const message = typeof body.error === "string" && body.error.trim() ? body.error : description;
  // Only these domain projections are safe to return. Never spread validation diagnostics.
  const details = Object.fromEntries(["binding", "location", "diagnostic"].filter(key => Object.hasOwn(body, key)).map(key => [key, body[key]]));
  const params = projectErrorParams(code, body.params);
  if (params) details.params = params;
  // Independently upgraded v2 clients also read details.location. Mirror only the validated value.
  if (code === "EXTENSION_CONFIG_INVALID" || code === "EXTENSION_CONTRACT_INVALID") {
    delete details.location;
    if (params?.location) details.location = params.location;
  }
  return Object.keys(details).length ? { code, message, details } : { code, message };
}

function success(value: unknown, requestId: string, page: boolean): ApiSuccess<unknown> | ApiPage<unknown> {
  if (page) {
    const result = value as { items: unknown[]; page: number; pageSize: number; total: number };
    return { data: result.items, pagination: { page: result.page, pageSize: result.pageSize, total: result.total }, requestId };
  }
  return { data: value, requestId };
}

// 仅跨进程追踪需要提前分配。请求 ID 不采信客户端传入的请求头，也不作为授权凭据。
const traces = new WeakMap<Request, string>();
export function requestIdFor(request: Request) {
  let id = traces.get(request);
  if (!id) {
    id = crypto.randomUUID();
    traces.set(request, id);
  }
  return id;
}

function finishTrace(request: Request) {
  const id = traces.get(request);
  if (!id) return crypto.randomUUID();
  traces.delete(request);
  return id;
}

/** Build the envelope before serialization on routes that return domain values. */
export function apiResult(request: Request, route: string, value: unknown, status: number) {
  const { method } = request;
  const requestId = finishTrace(request);
  if (status === 204) status = 200;
  if (status === 200 && isDocumentWrite(method, route) && value && typeof value === "object" &&
      "status" in value && (value.status === "processing" || value.status === "deleting")) status = 202;
  if (status === 200 && isCreation(method, route)) status = 201;
  const body = status >= 400 ? { error: failure(status, value), requestId }
    : success(value ?? null, requestId, classify(route, method) === "page");
  return { body, status };
}

function trace(request: Request, route: string | undefined, started: number, status: number, requestId: string, code?: string) {
  if (Bun.env.MOTHERSHIP_API_LOG === "0" || Bun.env.NODE_ENV === "test" && Bun.env.MOTHERSHIP_API_LOG !== "1") return;
  console.info(JSON.stringify({ requestId, method: request.method, route: route ?? "unmatched", status,
    durationMs: Math.round(performance.now() - started), code }));
}

/** Finalize explicit Responses and framework errors after cookie renewal. Never inspect native streams. */
export async function wrapApiResponse(request: Request, response: Response, route?: string, started = performance.now(), preparedId?: string): Promise<Response> {
  if (preparedId && response.headers.get("X-Request-Id") === preparedId && response.ok) {
    trace(request, route, started, response.status, preparedId);
    return response;
  }
  const path = route ?? new URL(request.url).pathname;
  const protocol = classify(path, request.method);
  if (protocol === "native" || request.method === "HEAD" || response.status < 200 ||
    (response.status >= 300 && response.status < 400)) return response;
  const headers = new Headers(response.headers);
  const json = headers.get("content-type")?.toLowerCase().includes("application/json");
  if (response.ok && (protocol === "stream" || protocol === "binary" || protocol === "mixed" && !json)) {
    const id = finishTrace(request);
    headers.set("X-Request-Id", id);
    trace(request, route, started, response.status, id);
    return new Response(response.body, { headers, status: response.status });
  }
  let value: unknown = null;
  let resultStatus = response.status;
  if (json && resultStatus !== 204) {
    try { value = await response.json(); }
    catch { resultStatus = 500; }
  }
  const { body, status } = apiResult(request, path, value, resultStatus);
  headers.set("X-Request-Id", body.requestId);
  headers.delete("content-length");
  headers.set("content-type", "application/json; charset=utf-8");
  trace(request, route, started, status, body.requestId, "error" in body ? body.error.code : undefined);
  return Response.json(body, { status, headers });
}

export { responseDocumentation } from "./openapi";
export { classify, contractIssue, matchErrorRoute, nativeProtocol } from "./routes";
