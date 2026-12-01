import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CallToolResultSchema, type CallToolResult, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { KnowledgeError, type WeKnoraConfig } from "../types";

/** Official tools remain upstream-owned; credentials and transport lifetime remain server-side. */
export interface KnowledgeMcp {
  listTools(signal?: AbortSignal): Promise<Tool[]>;
  callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<CallToolResult>;
  close(): Promise<void>;
}

/** Connects only to the configured native endpoint, using a bounded, stateless MCP exchange. */
export function createWeKnoraMcp(config: WeKnoraConfig | null): KnowledgeMcp | null {
  if (!config?.mcp) return null;
  const endpoint = new URL("/mcp/" + encodeURIComponent(config.mcp.endpointId), config.baseURL);
  const headers = { Authorization: "Bearer " + config.mcp.token, "X-API-Key": config.key };
  const secrets = [config.key, config.mcp.token];
  const active = new Map<AbortController, Client>();
  let closed = false;
  const unavailable = () => new KnowledgeError(503, "Knowledge MCP unavailable", "mcp_unavailable");
  async function run<T>(read: (client: Client, signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (closed || active.size >= 32) throw unavailable();
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), 30_000); deadline.unref();
    const combined = AbortSignal.any([controller.signal, ...(signal ? [signal] : [])]);
    const client = new Client({ name: "mothership-knowledge-proxy", version: "1.0.0" });
    active.set(controller, client);
    const transport = new StreamableHTTPClientTransport(endpoint, { requestInit: { headers }, fetch: async (url, init) => {
      const target = new URL(url instanceof Request ? url.url : url);
      if (target.origin !== endpoint.origin || target.pathname !== endpoint.pathname) throw unavailable();
      const response = await fetch(target, { ...init, redirect: "error", signal: AbortSignal.any([combined, ...(init?.signal ? [init.signal] : [])]) });
      if (!response.body) return response;
      const reader = response.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
      try {
        while (true) {
          const part = await reader.read(); if (part.done) break;
          size += part.value.length;
          if (size > 8 * 1024 * 1024) { await reader.cancel(); throw unavailable(); }
          chunks.push(part.value);
        }
      } finally { reader.releaseLock(); }
      const bytes = new Uint8Array(size); let offset = 0;
      for (const part of chunks) { bytes.set(part, offset); offset += part.length; }
      const outgoing = new Headers(response.headers);
      for (const name of ["content-length", "content-encoding", "transfer-encoding"]) outgoing.delete(name);
      return new Response(bytes, { status: response.status, statusText: response.statusText, headers: outgoing });
    } });
    try {
      await client.connect(transport, { signal: combined, timeout: 30_000 });
      const value = await read(client, combined);
      const encoded = JSON.stringify(value);
      if (secrets.some(secret => encoded.includes(secret))) throw unavailable();
      return value;
    } catch { throw unavailable(); }
    finally { clearTimeout(deadline); active.delete(controller); await client.close().catch(() => undefined); }
  }
  return {
    listTools: signal => run(async (client, abort) => {
      const tools: Tool[] = [], cursors = new Set<string>(); let cursor: string | undefined;
      for (let page = 0; page < 10; page++) {
        const result = await client.listTools({ ...(cursor ? { cursor } : {}) }, { signal: abort });
        tools.push(...result.tools);
        if (tools.length > 100) throw unavailable();
        if (!result.nextCursor) return tools;
        if (cursors.has(result.nextCursor)) throw unavailable();
        cursors.add(result.nextCursor); cursor = result.nextCursor;
      }
      throw unavailable();
    }, signal),
    callTool: (name, args, signal) => run(async (client, abort) => CallToolResultSchema.parse(await client.callTool({ name, arguments: args }, undefined, { signal: abort, timeout: 30_000 })), signal),
    async close() { closed = true; for (const controller of active.keys()) controller.abort(); await Promise.allSettled([...active.values()].map(client => client.close())); },
  };
}
