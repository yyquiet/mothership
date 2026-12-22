import { createRejectedHeader, proxyErrorHeader } from "../../error-contract";
import {
  isSandboxCreateRequest,
  rewriteSandboxCreateBody,
  SandboxVolumeRewriteError,
} from "../services/sandbox-volume-rewriter";

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

export class OpenSandboxHttpClient {
  constructor(
    // 连接超时（proxyConnectTimeoutMs）暂未接入请求：当前实现只对响应应用
    // AbortSignal.timeout。保留参数以维持配置契约，接入连接超时后恢复使用。
    _connectTimeoutMs: number,
    private readonly responseTimeoutMs: number,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async request(
    baseUrl: string,
    apiKey: string,
    incoming: Request,
    path: string,
    workspaceRoot?: string,
    hostHeader?: string,
  ): Promise<Response> {
    const incomingUrl = new URL(incoming.url);
    const target = new URL(path.replace(/^\/+/, ""), `${baseUrl.replace(/\/$/, "")}/`);
    target.search = incomingUrl.search;
    const headers = new Headers(incoming.headers);
    for (const header of HOP_BY_HOP_HEADERS) headers.delete(header);
    headers.delete("authorization");
    headers.delete(proxyErrorHeader);
    headers.delete(createRejectedHeader);
    headers.delete("open-sandbox-api-key");
    if (headers.get("x-cluster-native-admin") === "true") headers.delete("if-match");
    headers.delete("x-cluster-native-admin");
    if (hostHeader) headers.set("host", hostHeader);
    headers.set("OPEN-SANDBOX-API-KEY", apiKey);
    let body: RequestInit["body"] = incoming.method === "GET" || incoming.method === "HEAD" ? undefined : incoming.body;
    if (
      workspaceRoot &&
      isSandboxCreateRequest(incoming.method, path) &&
      incoming.headers.get("content-type")?.includes("application/json")
    ) {
      let requestBody: unknown;
      try {
        requestBody = await incoming.clone().json();
      } catch {
        throw new SandboxVolumeRewriteError("sandbox create body must be valid JSON");
      }
      body = JSON.stringify(rewriteSandboxCreateBody(requestBody, workspaceRoot));
      headers.delete("content-length");
    }
    const deadline = new AbortController();
    const timeout = setTimeout(
      () => deadline.abort(new DOMException("The operation timed out.", "TimeoutError")),
      this.responseTimeoutMs,
    );
    timeout.unref();
    let response: Response;
    try {
      response = await this.fetchImpl(target, {
        method: incoming.method,
        // Return redirects to the caller; never carry node credentials to another destination.
        redirect: "manual",
        headers,
        body: body as RequestInit["body"],
        signal: deadline.signal,
        // Bun's fetch accepts streaming request bodies; this is required for exec/file APIs.
        duplex: "half",
      });
    } catch (error) {
      clearTimeout(timeout);
      throw error;
    }
    // Keep a deadline until headers arrive, then let SSE live until the caller disconnects.
    if (response.headers.get("content-type")?.toLowerCase().startsWith("text/event-stream")) {
      clearTimeout(timeout);
      // Link cancellation only for event streams: interrupting a native create can leave an unknown outcome.
      const abort = () => deadline.abort(incoming.signal.reason);
      if (incoming.signal.aborted) abort();
      else incoming.signal.addEventListener("abort", abort, { once: true });
    }
    const responseHeaders = new Headers(response.headers);
    // A node cannot authorize a retry or impersonate a Cluster authentication failure.
    responseHeaders.delete(proxyErrorHeader);
    responseHeaders.delete(createRejectedHeader);
    for (const header of HOP_BY_HOP_HEADERS) responseHeaders.delete(header);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    });
  }
}
