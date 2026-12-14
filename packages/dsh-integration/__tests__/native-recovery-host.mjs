import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocket, WebSocketServer } from "/opt/mothership/node_modules/ws/wrapper.mjs";

// This disposable Cluster stand-in forwards to the unmodified native DSH in the test image.
const address = Object.values(networkInterfaces()).flat().find(item => item?.family === "IPv4" && !item.internal)?.address;
const key = "recovery-fixture-".padEnd(43, "x");
const home = await mkdtemp(join(tmpdir(), "workbench-recovery-"));
const child = spawn("node", ["/opt/mothership/relay.mjs"], {
  env: { ...process.env, DSH_HOME: home, DSH_AGENTS_HOME: join(home, "agents"), MOTHERSHIP_RELAY_KEY: key,
    MOTHERSHIP_CONSOLE_URL: process.env.PROBE_CONSOLE_URL, MOTHERSHIP_RESOURCE_ORIGIN: "", MOTHERSHIP_RESOURCE_TOKEN: "" }, stdio: "ignore",
});
const relay = `http://${address}:3080`;
let down = false, attempts = 0;
const sockets = new Set();
const server = createServer(async (request, response) => {
  if (request.url.startsWith("/__probe/control")) {
    down = new URL(request.url, "http://test").searchParams.get("down") === "1";
    if (down) for (const socket of sockets) socket.close(1012);
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ down, attempts }));
    return;
  }
  if (down) { response.writeHead(503).end(); return; }
  const path = request.url.split("/proxy/3080")[1];
  if (!path) { response.writeHead(404).end(); return; }
  // This probe only tests native restart and reconnection, with no update to install.
  if (path === "/__mothership/diagnostic") {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ dsh: "ready", runtimeUpdate: { api: 1, bootstrapApi: 1, dshVersion: "1.0.0",
      runningSha256: "a".repeat(64), selectedSha256: "a".repeat(64), operation: null } }));
    return;
  }
  try {
    const headers = { ...request.headers, "x-mothership-relay-key": key };
    for (const name of ["host", "connection", "transfer-encoding", "content-length"]) delete headers[name];
    // Unlike Bootstrap, the stand-alone probe replaces its listener. Avoid pooling sessions on the old Relay.
    if (path.startsWith("/__mothership/")) headers.connection = "close";
    const upstream = await fetch(relay + path, { method: request.method, headers,
      ...(!["GET", "HEAD"].includes(request.method) && { body: request, duplex: "half" }) });
    if (upstream.status >= 400) console.error("Native HTTP", request.method, path, upstream.status);
    response.writeHead(upstream.status, Object.fromEntries([...upstream.headers].filter(([name]) => !["content-encoding", "content-length", "transfer-encoding", "connection"].includes(name))));
    if (upstream.body) for await (const chunk of upstream.body) response.write(chunk);
    response.end();
  } catch {
    // A DSH restart ends active event streams after their HTTP headers have already been forwarded.
    if (response.headersSent) response.destroy(); else response.writeHead(502).end();
  }
});
const clients = new WebSocketServer({ noServer: true, maxPayload: 100 * 1024 * 1024 });
server.on("upgrade", (request, socket, head) => {
  attempts++;
  if (down) { socket.end("HTTP/1.1 503 Unavailable\r\n\r\n"); return; }
  const path = request.url.split("/ws/3080")[1];
  if (!path) { socket.destroy(); return; }
  const upstream = new WebSocket(relay.replace("http:", "ws:") + path, { headers: {
    "x-mothership-relay-key": key, "x-mothership-dsh-cookie": request.headers["x-mothership-dsh-cookie"],
  } });
  upstream.on("error", () => socket.destroy());
  upstream.on("open", () => clients.handleUpgrade(request, socket, head, downstream => {
    sockets.add(downstream);
    downstream.on("message", (data, binary) => { if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary }); });
    upstream.on("message", (data, binary) => { if (downstream.readyState === WebSocket.OPEN) downstream.send(data, { binary }); });
    downstream.on("close", () => { sockets.delete(downstream); upstream.close(); });
    upstream.on("close", () => downstream.close());
    downstream.on("error", () => upstream.close());
  }));
});
const deadline = Date.now() + 45000;
while ((await fetch(relay + "/__mothership/ready", { headers: { "x-mothership-relay-key": key } }).catch(() => null))?.status !== 204) {
  if (Date.now() > deadline) throw Error("Native DSH did not start");
  await sleep(100);
}
server.listen(3091, "0.0.0.0", () => console.log("Native recovery fixture ready"));
process.once("SIGTERM", () => { child.kill("SIGTERM"); server.closeAllConnections(); server.close(); });
