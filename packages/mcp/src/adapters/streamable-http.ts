import Ajv from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { LATEST_PROTOCOL_VERSION, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { privateMcpField, type McpTestStage, type McpProcessReport } from "../../contracts";
import { activeHttpConfig, type McpConfig } from "../definition";
import type { createMcpSandboxLeases } from "./tool-sandbox";

export class McpUpstreamError extends Error {
  constructor(readonly stage: McpTestStage, message: string) { super(message); }
}
const stageMessage = {
  connection: "无法连接 MCP 端点或启动工具沙盒。",
  initialize: "MCP 初始化失败，请核对配置和服务凭据。",
  discovery: "MCP 工具列表读取失败，请检查上游服务。",
};
const maxPages = 100, maxTools = 1000, maxToolBytes = 1_048_576;
const requestTimeout = 60_000;
type UpstreamFetch = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;

const validatorOptions = { strict: false, addUsedSchema: false, logger: false } as const;
const defaultValidator = addFormats(new Ajv(validatorOptions));
const validator2020 = addFormats(new Ajv2020(validatorOptions));

/** Compiles a published JSON Schema with local references only. */
export function toolValidator(tool: Tool) {
  const schema = tool.inputSchema;
  return (schema.$schema === "https://json-schema.org/draft/2020-12/schema" ? validator2020 : defaultValidator).compile(schema);
}

/** Detects credential echo in tool metadata and responses before exposing them to a caller. */
export function containsSecrets(config: McpConfig, value: unknown) {
  const hidden = (entries: Iterable<[string, string]>, ordinary?: string[]) =>
    [...entries].filter(([key]) => privateMcpField(key) || !ordinary?.includes(key)).map(([, item]) => item);
  const secrets = config.transport === "http" ? [config.bearer, ...hidden(Object.entries(config.headers), config.ordinaryHeaders),
    ...hidden(new URL(config.url).searchParams, config.ordinaryQuery)] :
    [...hidden(Object.entries(config.env), config.ordinaryEnv), ...(config.argsSensitive === false ? [] : config.args).flatMap(argument => {
      if (/^--?[^=]+$/.test(argument)) return [];
      const option = /^--?[^=]+=(.+)$/.exec(argument);
      return option ? [argument, option[1]] : [argument];
    })];
  const values = secrets.filter((item): item is string => !!item).flatMap(item => {
    const credential = /^(?:(?:authorization|proxy-authorization):\s*)?(?:bearer|basic)\s+(\S+)$/i.exec(item);
    return credential ? [item, credential[1]!] : [item];
  });
  const inspect = (item: unknown): boolean => {
    if (typeof item === "string") return values.some(secret => item.includes(secret));
    if (Array.isArray(item)) return item.some(inspect);
    if (typeof item === "object" && item !== null) return Object.entries(item).some(([key, entry]) => inspect(key) || inspect(entry));
    return false;
  };
  return values.length > 0 && inspect(value);
}

function upstreamFetch(fetcher: UpstreamFetch, onConnect: () => void): UpstreamFetch {
  return async (url, init) => {
    // A slow SSE stream has its own lifetime. The deadline here only covers obtaining headers.
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), init?.method === "DELETE" ? 3000 : requestTimeout);
    const signal = init?.signal ? AbortSignal.any([init.signal, deadline.signal]) : deadline.signal;
    try {
      const response = await fetcher(url, { ...init, signal, redirect: "error" });
      if (response.ok || response.status === 401 || response.status === 403) onConnect();
      return response;
    } finally { clearTimeout(timer); }
  };
}

/** Performs an independent upstream initialize handshake with platform-owned credentials. */
export async function connectMcp(config: McpConfig, leases: ReturnType<typeof createMcpSandboxLeases>, signal: AbortSignal,
  onStage: (stage: McpTestStage) => void = () => undefined, onDiagnostics?: (report: McpProcessReport) => void) {
  let stage: McpTestStage = "connection";
  let sandbox: Awaited<ReturnType<typeof leases.open>> | undefined;
  let transport: StreamableHTTPClientTransport | undefined;
  let closing: Promise<void> | undefined;
  let disconnected = false, rejectedAuth = false;
  let sessionId: string | undefined;
  let endpoint: URL | undefined;
  let fetcher: UpstreamFetch = fetch;
  const headers = new Headers();
  const client = new Client({ name: "mothership-mcp", version: "1.0.0" });
  client.onclose = () => { disconnected = true; };
  const close = () => closing ??= (async () => {
    try {
      let terminated = false;
      if (transport?.sessionId) {
        try { await transport.terminateSession(); terminated = true; } catch { /* Fall back after the SDK aborts its transport. */ }
      }
      // The SDK aborts its transport before rejecting a malformed initialize result.
      // Cleanup uses a separate deadline so even that partially initialized session is released.
      if (!terminated && sessionId && endpoint) {
        const cleanupHeaders = new Headers(headers);
        cleanupHeaders.set("Mcp-Session-Id", sessionId);
        cleanupHeaders.set("Mcp-Protocol-Version", transport?.protocolVersion ?? LATEST_PROTOCOL_VERSION);
        await fetcher(endpoint, { method: "DELETE", headers: cleanupHeaders, signal: AbortSignal.timeout(3000), redirect: "error" })
          .then(response => response.body?.cancel()).catch(() => undefined);
      }
      await client.close().catch(() => undefined);
    } finally { await sandbox?.close(); }
  })();
  const connected = () => {
    if (stage !== "connection") return;
    stage = "initialize";
    onStage("connection");
  };
  try {
    if (config.transport === "http") {
      const active = activeHttpConfig(config);
      for (const [key, value] of Object.entries(active.headers)) headers.set(key, value);
      if (active.bearer) headers.set("Authorization", "Bearer " + active.bearer);
    } else {
      sandbox = await leases.open(config, signal, onDiagnostics);
      fetcher = sandbox.request;
      connected();
    }
    endpoint = sandbox?.url ?? new URL(config.transport === "http" ? config.url : "http://mcp.invalid");
    const request = upstreamFetch(fetcher, connected);
    transport = new StreamableHTTPClientTransport(endpoint, {
      requestInit: { headers }, fetch: async (url, init) => {
        const response = await request(url, init);
        if (response.status === 401 || response.status === 403) rejectedAuth = true;
        sessionId = response.headers.get("Mcp-Session-Id") ?? sessionId;
        return response;
      },
    });
    await client.connect(transport, { signal, timeout: requestTimeout });
    connected();
    onStage("initialize");
    return { client, close, get disconnected() { return disconnected; }, expiresAt: sandbox?.expiresAt ?? null };
  } catch (error) {
    await close().catch(() => undefined);
    if (error instanceof McpUpstreamError) throw error;
    if (rejectedAuth) throw new McpUpstreamError("initialize", "上游拒绝认证，请核对服务凭据与访问权限。");
    throw new McpUpstreamError(stage, stageMessage[stage]);
  }
}

/** Fetches the complete snapshot within explicit bounds and never exercises a business tool. */
export async function discoverTools(client: Client, config: McpConfig, signal: AbortSignal) {
  const cursors = new Set<string>(), toolNames = new Set<string>(), tools: Tool[] = [];
  let cursor: string | undefined, bytes = 0;
  for (let page = 0; page < maxPages; page++) {
    const result = await client.listTools(cursor ? { cursor } : {}, { signal, timeout: requestTimeout }).catch(() => {
      throw new McpUpstreamError("discovery", stageMessage.discovery);
    });
    for (const tool of result.tools) {
      if (toolNames.has(tool.name)) throw new McpUpstreamError("discovery", "MCP 工具列表包含重复名称。");
      if (containsSecrets(config, tool)) throw new McpUpstreamError("discovery", "MCP 工具定义包含服务凭据。");
      bytes += Buffer.byteLength(JSON.stringify(tool));
      if (tools.length >= maxTools || bytes > maxToolBytes)
        throw new McpUpstreamError("discovery", "MCP 工具列表超过 1000 个工具或 1 MiB 的容量上限。");
      try { toolValidator(tool); }
      catch { throw new McpUpstreamError("discovery", "MCP 工具包含无效或不受支持的输入 Schema。"); }
      toolNames.add(tool.name);
      tools.push(tool);
    }
    cursor = result.nextCursor;
    if (cursor === undefined) return tools;
    if (!cursor || cursors.has(cursor)) throw new McpUpstreamError("discovery", "MCP 工具列表返回重复或无效的分页游标。");
    cursors.add(cursor);
  }
  throw new McpUpstreamError("discovery", "MCP 工具列表超过 100 页的分页上限。");
}
