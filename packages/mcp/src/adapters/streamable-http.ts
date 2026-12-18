import { mcpLimits, McpUpstreamError } from "../errors";
import Ajv from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ErrorCode, McpError, LATEST_PROTOCOL_VERSION, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { privateMcpField, type McpTestStage, type McpProcessReport } from "../../contracts";
import { activeHttpConfig, type McpConfig } from "../definition";
import type { createMcpSandboxLeases } from "./tool-sandbox";

const stageFailure = {
  connection: "MCP_TEST_CONNECTION_FAILED",
  initialize: "MCP_TEST_INITIALIZE_FAILED",
  discovery: "MCP_TEST_DISCOVERY_FAILED",
} as const;

// A JSON-RPC error with the same numeric code is not an HTTP authentication challenge.
function upstreamFailure(error: unknown, stage: McpTestStage, signal: AbortSignal) {
  if (error instanceof McpUpstreamError) return error;
  if (signal.aborted && signal.reason?.name !== "TimeoutError") return new McpUpstreamError(stage, "MCP_TEST_INTERRUPTED");
  const status = error instanceof StreamableHTTPError ? error.code : undefined;
  if (status === 401 || status === 403) return new McpUpstreamError(stage, "MCP_TEST_AUTH_FAILED", { upstreamStatus: status });
  if (status === 429) return new McpUpstreamError(stage, "MCP_TEST_RATE_LIMITED", { upstreamStatus: status });
  if (signal.aborted || status === 504 || status === 408 || error instanceof McpError && error.code === ErrorCode.RequestTimeout ||
      error instanceof DOMException && error.name === "TimeoutError") return new McpUpstreamError(stage, "MCP_TEST_TIMEOUT");
  return new McpUpstreamError(stage, stageFailure[stage]);
}
const requestTimeout = 60_000;
type UpstreamFetch = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;

const validatorOptions = { strict: false, addUsedSchema: false, logger: false } as const;
function schemaCompilers() {
  return { standard: addFormats(new Ajv(validatorOptions)), draft2020: addFormats(new Ajv2020(validatorOptions)) };
}
let compilers = schemaCompilers();
// JSONB reads create new objects. Bound Ajv's identity cache and reuse successful checks across polls.
const checkedSchemas = new Set<string>();
let compiledCount = 0, compiledBytes = 0;

/** Compiles a published JSON Schema with local references only. */
export function toolValidator(tool: Tool) {
  const schema = tool.inputSchema;
  const bytes = Buffer.byteLength(JSON.stringify(schema));
  if (compiledCount >= mcpLimits.tools || compiledBytes + bytes > mcpLimits.toolBytes) {
    compilers = schemaCompilers();
    checkedSchemas.clear();
    compiledCount = compiledBytes = 0;
  }
  compiledCount++;
  compiledBytes += bytes;
  const compiler = schema.$schema === "https://json-schema.org/draft/2020-12/schema" ? compilers.draft2020 : compilers.standard;
  return compiler.compile(schema);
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
    const timer = setTimeout(() => deadline.abort(new DOMException("MCP request timeout", "TimeoutError")), init?.method === "DELETE" ? 3000 : requestTimeout);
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
  let disconnected = false;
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
        sessionId = response.headers.get("Mcp-Session-Id") ?? sessionId;
        return response;
      },
    });
    await client.connect(transport, { signal, timeout: requestTimeout });
    connected();
    onStage("initialize");
    return { client, close, get disconnected() { return disconnected; }, expiresAt: sandbox?.expiresAt ?? null };
  } catch (error) {
    const failure = upstreamFailure(error, stage, signal);
    await close().catch(() => undefined);
    throw failure;
  }
}

/** Apply the same snapshot bounds and executable schema checks across pages and stored reports. */
export function toolSnapshot(config?: McpConfig) {
  const names = new Set<string>(), tools: Tool[] = [];
  let bytes = 0;
  function add(tool: Tool) {
    if (names.has(tool.name)) throw new McpUpstreamError("discovery", "MCP_TEST_TOOL_DUPLICATE");
    if (config && containsSecrets(config, tool)) throw new McpUpstreamError("discovery", "MCP_TEST_TOOL_SENSITIVE");
    bytes += Buffer.byteLength(JSON.stringify(tool));
    if (tools.length >= mcpLimits.tools) throw new McpUpstreamError("discovery", "MCP_TEST_TOOL_LIMIT", { limit: mcpLimits.tools });
    if (bytes > mcpLimits.toolBytes) throw new McpUpstreamError("discovery", "MCP_TEST_SIZE_LIMIT", { maxBytes: mcpLimits.toolBytes });
    const schema = JSON.stringify(tool.inputSchema);
    if (!checkedSchemas.has(schema)) {
      try { toolValidator(tool); }
      catch { throw new McpUpstreamError("discovery", "MCP_TEST_TOOL_SCHEMA_INVALID"); }
      checkedSchemas.add(schema);
    }
    names.add(tool.name);
    tools.push(tool);
  }
  return { add, tools };
}

/** Fetches the complete snapshot within explicit bounds and never exercises a business tool. */
export async function discoverTools(client: Client, config: McpConfig, signal: AbortSignal) {
  const cursors = new Set<string>(), snapshot = toolSnapshot(config);
  let cursor: string | undefined;
  for (let page = 0; page < mcpLimits.pages; page++) {
    const result = await client.listTools(cursor ? { cursor } : {}, { signal, timeout: requestTimeout }).catch(error => {
      throw upstreamFailure(error, "discovery", signal);
    });
    for (const tool of result.tools) snapshot.add(tool);
    cursor = result.nextCursor;
    if (cursor === undefined) return snapshot.tools;
    if (!cursor || cursors.has(cursor)) throw new McpUpstreamError("discovery", "MCP_TEST_CURSOR_INVALID");
    cursors.add(cursor);
  }
  throw new McpUpstreamError("discovery", "MCP_TEST_PAGE_LIMIT", { limit: mcpLimits.pages });
}
