import { spawn } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { discardManagedOverlay, prepareManagedOverlay } from "./managed-overlay.mjs";
import { restorePluginQuery } from "./plugin-query.mjs";
import { exchangeDshSession } from "./web-session.mjs";
import { WebSocket, WebSocketServer } from "ws";

const upstream = "http://127.0.0.1:3081";
// Native DSH uses ws's 100 MiB default; the relay must also admit its history snapshots.
const websocketLimit = 100 * 1024 * 1024;

function requestHeaders(headers) {
  const result = new Headers();
  for (const name of ["accept", "content-type", "range", "if-none-match", "if-modified-since"]) {
    if (typeof headers[name] === "string") result.set(name, headers[name]);
  }
  if (typeof headers["x-mothership-dsh-cookie"] === "string")
    result.set("cookie", headers["x-mothership-dsh-cookie"]);
  return result;
}

function json(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}

async function verifiesNative(token, markers, signal) {
  try {
    const cookie = await exchangeDshSession(upstream, token, signal);
    const page = await fetch(upstream, { headers: { Cookie: cookie }, redirect: "error", signal });
    const html = page.ok && page.headers.get("content-type")?.includes("text/html");
    if (html && markers.length && page.body) {
      // Read a bounded portion of the index, including markers split across response chunks.
      const remaining = new Set(markers);
      const width = Math.max(...markers.map(item => item.length));
      let tail = Buffer.alloc(0);
      let bytes = 0;
      for await (const chunk of page.body) {
        bytes += chunk.byteLength;
        if (bytes > 8 * 1024 * 1024) return false;
        const data = Buffer.concat([tail, chunk]);
        for (const marker of remaining) if (data.includes(marker)) remaining.delete(marker);
        if (!remaining.size) return true;
        tail = data.subarray(-(width - 1));
      }
      return false;
    }
    await page.body?.cancel();
    return html;
  } catch { return false; }
}

/** Prepare the patch without binding any ports or interrupting the serving runtime. */
export async function prepareRelay({ relayKey, bundle, manifest, environment, scratch, verify = true, restartProbe,
  dsh = "/usr/local/bin/dsh" }) {
  const allowed = key => typeof key === "string" && Buffer.byteLength(key) === Buffer.byteLength(relayKey) &&
    timingSafeEqual(Buffer.from(key), Buffer.from(relayKey));
  const resourceConfig = {
    origin: environment.MOTHERSHIP_RESOURCE_ORIGIN, credential: environment.MOTHERSHIP_RESOURCE_TOKEN,
    consoleUrl: environment.MOTHERSHIP_CONSOLE_URL, appearance: environment.MOTHERSHIP_DSH_APPEARANCE !== "false",
  };
  let token;
  let managed;
  let worker;
  let terminating = false;

  async function stop() {
    if (worker) {
      const old = worker;
      old.child.kill("SIGTERM");
      if (!await Promise.race([old.exited.then(() => true), sleep(6000, false, { ref: false })])) {
        old.child.kill("SIGKILL");
        if (!await Promise.race([old.exited.then(() => true), sleep(2000, false, { ref: false })]))
          throw new Error("DSH did not exit");
      }
    }
    if (managed) {
      const previous = managed;
      managed = undefined;
      await discardManagedOverlay(previous.root).catch(() => undefined);
    }
  }

  async function launch(overlay) {
    managed = overlay;
    if (terminating || worker) throw new Error("DSH cannot start");
    token = undefined;

    // Linux session locking reads glibc from a Node report. Skip synchronous reverse DNS only in the Web host.
    const child = spawn(process.execPath, ["--report-exclude-network", dsh, "web",
      "--patch", overlay.overlay, "--no-open", "--host", "127.0.0.1", "--port", "3081"], {
      stdio: ["ignore", "pipe", "inherit"], env: environment,
    });
    let reportExit;
    const exited = new Promise(resolve => { reportExit = resolve; });
    const current = { child, exited };
    worker = current;
    const finish = () => {
      if (worker !== current) return;
      const tokenWasReady = Boolean(token);
      worker = undefined;
      token = undefined;
      reportExit();
      if (tokenWasReady && !terminating) process.exit(1);
    };
    child.once("error", finish).once("exit", finish);
    const reader = createInterface({ input: child.stdout });
    let resolveToken;
    const announced = new Promise(resolve => { resolveToken = resolve; });
    reader.on("line", line => {
      if (!line.startsWith("dsh web: http")) return;
      try {
        const launchToken = new URL(line.slice(9)).searchParams.get("token");
        if (launchToken) resolveToken(launchToken);
      } catch { /* Native startup has not provided a valid local launch token yet. */ }
    });
    const deadline = AbortSignal.timeout(45_000);
    const startup = async () => {
      const launchToken = await announced;
      if (overlay.status) {
        const resourceDeadline = Date.now() + 10_000;
        while (worker === current && Date.now() < resourceDeadline && !deadline.aborted) {
          if (await readFile(overlay.status, "utf8").catch(() => null)) break;
          await sleep(100);
        }
      }
      if (verify) {
        while (worker === current && !deadline.aborted && !terminating) {
          if (await verifiesNative(launchToken, overlay.markers,
            AbortSignal.any([deadline, AbortSignal.timeout(4000)]))) break;
          await sleep(100);
        }
      }
      if (worker !== current || terminating || deadline.aborted) throw new Error("DSH exited during startup");
      token = launchToken;
      return true;
    };
    const expired = new Promise(resolve => { deadline.addEventListener("abort", () => resolve(false), { once: true }); });
    try {
      if (!await Promise.race([startup(), exited.then(() => false), expired])) throw new Error("DSH startup failed");
    } catch {
      await stop();
      throw new Error("DSH startup failed");
    }
  }

  const server = createServer(async (req, res) => {
    try {
      if (!allowed(req.headers["x-mothership-relay-key"])) { res.writeHead(403).end(); return; }
      if (req.url === "/__mothership/ready") {
        res.writeHead(token ? 204 : 503).end();
        return;
      }
      if (req.url === "/__mothership/diagnostic" && req.method === "GET") {
        let sync = resourceConfig.origin || resourceConfig.credential ? "unknown" : "disabled";
        if (managed?.status) {
          try {
            const value = JSON.parse(await readFile(managed.status, "utf8")).sync;
            sync = ["current", "pending"].includes(value) ? value : "unknown";
          }
          catch { sync = "unknown"; }
        }
        json(res, 200, { dsh: token ? "ready" : "starting", sync });
        return;
      }
      if (req.url === "/__mothership/restart" && restartProbe && req.method === "POST") {
        token = undefined;
        res.writeHead(202).end();
        await restartProbe();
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

  const overlay = await prepareManagedOverlay({ ...resourceConfig, bundle, manifest, scratch });
  managed = overlay;
  return {
    async start(address, port) {
      await launch(overlay);
      server.listen(port, address);
      await once(server, "listening");
      return server.address().port;
    },
    async close() {
      terminating = true;
      token = undefined;
      server.close();
      for (const client of clients.clients) client.terminate();
      await stop();
    },
  };
}

// Only the supervisor starts a release. The IPC channel and per-launch key never reach native DSH.
if (process.send && pathToFileURL(process.argv[1]).href === import.meta.url) {
  let runtime;
  let stopping = false;
  const close = async () => {
    if (stopping) return;
    stopping = true;
    try { await runtime?.close(); } finally { process.exit(0); }
  };
  for (const event of ["SIGTERM", "SIGINT", "disconnect"]) process.once(event, close);
  try {
    const [options] = await once(process, "message");
    runtime = await prepareRelay({ ...options, environment: process.env });
    const start = once(process, "message");
    process.send({ phase: "prepared" });
    if ((await start)[0] !== "start") throw new Error("Unexpected supervisor command");
    const port = await runtime.start("127.0.0.1", 0);
    process.send({ phase: "ready", port });
  } catch {
    await close();
  }
}
