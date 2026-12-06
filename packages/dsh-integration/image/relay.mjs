import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { discardManaged, prepareManaged } from "./managed.mjs";
import { restorePluginQuery } from "./plugin-query.mjs";
import { exchangeDshSession } from "./web-session.mjs";
import { timingSafeEqual } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { createInterface } from "node:readline";
import { WebSocket, WebSocketServer } from "./node_modules/ws/wrapper.mjs";

const address = Object.values(networkInterfaces()).flat().find((entry) => entry?.family === "IPv4" && !entry.internal)?.address;
if (!address) throw new Error("No sandbox IPv4 address");
const upstream = "http://127.0.0.1:3081";
// Native DSH uses ws's 100 MiB default; the relay must also admit its history snapshots.
const websocketLimit = 100 * 1024 * 1024;
let token;
const relayKey = process.env.MOTHERSHIP_RELAY_KEY;
if (!relayKey || relayKey.length !== 43) throw new Error("Missing relay credential");
const { MOTHERSHIP_RELAY_KEY: _, ...environment } = process.env;
const allowed = (key) => typeof key === "string" && Buffer.byteLength(key) === Buffer.byteLength(relayKey) &&
  timingSafeEqual(Buffer.from(key), Buffer.from(relayKey));
const resourceConfig = [environment.MOTHERSHIP_RESOURCE_ORIGIN, environment.MOTHERSHIP_RESOURCE_TOKEN];
let managed;
let worker;
let restarting = false;
let terminating = false;
let issue = false;

function launch() {
  token = undefined;
  issue = false;
  const child = spawn("dsh", ["web", ...(managed ? ["--patch", managed.overlay] : []), "--no-open", "--host", "127.0.0.1", "--port", "3081"], {
    stdio: ["ignore", "pipe", "inherit"], env: environment,
  });
  worker = child;
  const status = managed?.status;
  let initializing = false;
  createInterface({ input: child.stdout }).on("line", async (line) => {
    if (initializing || !line.startsWith("dsh web: http")) return;
    const launchToken = new URL(line.slice(9)).searchParams.get("token");
    if (!launchToken) return;
    initializing = true;
    if (status) {
      const deadline = Date.now() + 10_000;
      while (worker === child && !terminating && Date.now() < deadline) {
        if (await readFile(status, "utf8").catch(() => null)) break;
        await sleep(100);
      }
    }
    if (worker === child && !terminating) token = launchToken;
  });
  const exited = () => {
    if (worker !== child) return;
    worker = undefined;
    token = undefined;
    issue = true;
    if (terminating) process.exit(0);
  };
  child.once("error", exited);
  child.once("exit", exited);
}

async function restart() {
  if (restarting || terminating) return false;
  restarting = true;
  try {
    const next = await prepareManaged(...resourceConfig, environment.MOTHERSHIP_CONSOLE_URL, environment.MOTHERSHIP_DSH_APPEARANCE !== "false");
    const previous = managed;
    if (worker) {
      const old = worker;
      const timeout = setTimeout(() => old.kill("SIGKILL"), 6000);
      const exited = once(old, "exit");
      old.kill("SIGTERM");
      try { await exited; } finally { clearTimeout(timeout); }
    }
    managed = next;
    launch();
    if (previous) await discardManaged(previous.root).catch(() => undefined);
    return true;
  } finally { restarting = false; }
}
try {
  managed = await prepareManaged(...resourceConfig, environment.MOTHERSHIP_CONSOLE_URL, environment.MOTHERSHIP_DSH_APPEARANCE !== "false");
  launch();
} catch {
  issue = true;
  console.error("Mothership workspace could not load managed configuration");
}
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
  terminating = true;
  if (worker) worker.kill(signal); else process.exit(0);
});

function requestHeaders(headers) {
  const result = new Headers();
  for (const name of ["accept", "content-type", "range", "if-none-match", "if-modified-since"]) {
    if (typeof headers[name] === "string") result.set(name, headers[name]);
  }
  if (typeof headers["x-mothership-dsh-cookie"] === "string")
    result.set("cookie", headers["x-mothership-dsh-cookie"]);
  return result;
}
const server = createServer(async (req, res) => {
  try {
    if (!allowed(req.headers["x-mothership-relay-key"])) { res.writeHead(403).end(); return; }
    if (req.url === "/__mothership/ready") {
      res.writeHead(token && !restarting ? 204 : 503).end();
      return;
    }
    if (req.url === "/__mothership/diagnostic" && req.method === "GET") {
      let sync = resourceConfig.some(Boolean) ? "unknown" : "disabled";
      if (managed?.status) {
        try { sync = JSON.parse(await readFile(managed.status, "utf8")).sync; }
        catch { sync = "unknown"; }
      }
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ dsh: restarting ? "starting" : token ? "ready" : issue ? "failed" : "starting", sync }));
      return;
    }
    if (req.url === "/__mothership/restart" && req.method === "POST") {
      res.writeHead(await restart() ? 202 : 409).end();
      return;
    }
    if (!token) { res.writeHead(503).end(); return; }
    if (req.url === "/__mothership/session" && req.method === "POST") {
      const cookie = await exchangeDshSession(upstream, token, AbortSignal.timeout(4000));
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ cookie }));
      return;
    }
    const url = new URL(req.url, upstream);
    if (url.origin !== upstream || url.pathname.startsWith("/__mothership/") || url.searchParams.has("token")) {
      res.writeHead(404).end(); return;
    }
    restorePluginQuery(url);
    const controller = new AbortController();
    res.on("close", () => controller.abort());
    const body = ["GET", "HEAD"].includes(req.method) ? undefined : req;
    const response = await fetch(url, { method: req.method, headers: requestHeaders(req.headers), body,
      duplex: "half", redirect: "manual", signal: controller.signal });
    for (const [name, value] of response.headers) {
      if (!["content-encoding", "content-length", "transfer-encoding", "connection", "set-cookie"].includes(name))
        res.setHeader(name, value);
    }
    res.writeHead(response.status);
    if (response.body) for await (const chunk of response.body) {
      if (!res.write(chunk)) await new Promise((resolve) => {
        const finish = () => { res.off("drain", finish); res.off("close", finish); resolve(); };
        res.once("drain", finish); res.once("close", finish);
      });
    }
    res.end();
  } catch {
    if (res.headersSent) res.destroy(); else res.writeHead(502).end();
  }
});
const clients = new WebSocketServer({ noServer: true, maxPayload: websocketLimit });
server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url, upstream);
  if (!allowed(req.headers["x-mothership-relay-key"]) || !token || url.origin !== upstream || url.pathname !== "/api/remote.mux" ||
    typeof req.headers["x-mothership-dsh-cookie"] !== "string") {
    socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); return;
  }
  url.protocol = "ws:";
  const protocols = req.headers["sec-websocket-protocol"]?.split(",").map((value) => value.trim()) ?? [];
  let backend;
  try {
    backend = new WebSocket(url, protocols, { headers: { Cookie: req.headers["x-mothership-dsh-cookie"] },
      handshakeTimeout: 5000, maxPayload: websocketLimit });
  } catch { socket.destroy(); return; }
  let frontend;
  backend.on("error", () => frontend ? frontend.close(1011) : socket.destroy());
  socket.once("close", () => backend.terminate());
  backend.once("open", () => clients.handleUpgrade(req, socket, head, (client) => {
    frontend = client;
    const pipe = (to, data, binary) => {
      if (to.readyState !== WebSocket.OPEN || to.bufferedAmount > websocketLimit) {
        client.close(1013); backend.close(1013); return;
      }
      to.send(data, { binary }, (error) => { if (error) to.terminate(); });
    };
    client.on("message", (data, binary) => pipe(backend, data, binary));
    backend.on("message", (data, binary) => pipe(client, data, binary));
    client.on("error", () => backend.terminate());
    client.once("close", () => backend.close());
    backend.once("close", () => client.close());
  }));
});
server.listen(3080, address);
