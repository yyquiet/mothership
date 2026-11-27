import { timingSafeEqual, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

const key = Buffer.from(process.env.MOTHERSHIP_MCP_RUNNER_KEY ?? "");
const encoded = process.env.MOTHERSHIP_MCP_CONFIG;
const port = Number(process.env.MOTHERSHIP_MCP_PORT ?? 3081);
delete process.env.MOTHERSHIP_MCP_RUNNER_KEY;
delete process.env.MOTHERSHIP_MCP_CONFIG;
if (!key.length || !encoded || !Number.isInteger(port) || port < 1 || port > 65535) process.exit(1);

const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: randomUUID });
let child;
let ready = false, stopping;
function closeChild() {
  ready = false;
  return stopping ??= child?.close().catch(() => undefined) ?? Promise.resolve();
}
function accepted(request) {
  const presented = Buffer.from(request.headers["x-mothership-runner-key"] ?? []);
  return presented.length === key.length && timingSafeEqual(presented, key);
}

const server = createServer(async (request, response) => {
  if (request.url !== "/mcp" && request.url !== "/health") return response.writeHead(404).end();
  if (!accepted(request)) return response.writeHead(401).end();
  if (!ready) return response.writeHead(424).end();
  if (request.url === "/health") return response.writeHead(request.method === "GET" ? 204 : 405).end();
  try {
    await transport.handleRequest(request, response);
  } catch {
    if (!response.headersSent) response.writeHead(502);
    response.end();
  }
});

try {
  const { command, args, env } = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
  // Runner diagnostics never copy child stderr or JSON-RPC bodies into container logs.
  child = new StdioClientTransport({ command, args, env, stderr: "ignore", maxBufferSize: 8 * 1024 * 1024 });
  transport.onmessage = message => { void child.send(message).catch(() => closeChild()); };
  transport.onclose = () => { void closeChild(); };
  child.onmessage = message => { void transport.send(message).catch(() => undefined); };
  child.onerror = () => { void closeChild(); };
  child.onclose = () => {
    ready = false;
    void transport.close().catch(() => undefined);
  };
  await transport.start();
  await child.start();
  ready = child.pid !== null;
} catch {
  await closeChild();
}
server.listen(port, "0.0.0.0");

function stop() {
  server.close();
  void Promise.all([transport.close(), closeChild()]).finally(() => {
    server.closeAllConnections();
    process.exit(0);
  });
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
