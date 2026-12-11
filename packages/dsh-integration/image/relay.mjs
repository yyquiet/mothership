import { spawn } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { discardManagedOverlay, prepareManagedOverlay } from "./managed-overlay.mjs";
import { restorePluginQuery } from "./plugin-query.mjs";
import { exchangeDshSession } from "./web-session.mjs";
import { WebSocket, WebSocketServer } from "./node_modules/ws/wrapper.mjs";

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

async function readUpdateBody(req) {
  req.setTimeout(5000, () => req.destroy());
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 4096) return null;
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { return null; }
}

async function verifiesNative(token, expectsAppearance, signal) {
  try {
    const cookie = await exchangeDshSession(upstream, token, signal);
    const page = await fetch(upstream, { headers: { Cookie: cookie }, redirect: "error", signal });
    const html = page.ok && page.headers.get("content-type")?.includes("text/html");
    if (html && expectsAppearance && page.body) {
      // Read a bounded portion of the index, including markers split across response chunks.
      const marker = Buffer.from("__MOTHERSHIP_APPEARANCE__");
      let tail = Buffer.alloc(0);
      let bytes = 0;
      for await (const chunk of page.body) {
        bytes += chunk.byteLength;
        if (bytes > 8 * 1024 * 1024) return false;
        const data = Buffer.concat([tail, chunk]);
        if (data.includes(marker)) return true;
        tail = data.subarray(-(marker.length - 1));
      }
      return false;
    }
    await page.body?.cancel();
    return html;
  } catch { return false; }
}

/** Starts the sandbox relay; a failed native DSH child does not stop its recovery API. */
export async function startRelay(release) {
  const address = Object.values(networkInterfaces()).flat().find((entry) => entry?.family === "IPv4" && !entry.internal)?.address;
  if (!address) throw new Error("No sandbox IPv4 address");
  const {
    MOTHERSHIP_RELAY_KEY: relayKey,
    MOTHERSHIP_DSH_RELEASE_ORIGIN: _releaseOrigin, MOTHERSHIP_DSH_INITIAL_RELEASE: _initialRelease,
    MOTHERSHIP_DSH_INSTANCE_ID: _instanceId, ...environment
  } = process.env;
  if (!relayKey || relayKey.length !== 43) throw new Error("Missing relay credential");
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
  let issue = false;
  let legacyRestarting = false;

  function prepareOverlay(bundle, manifest) {
    return prepareManagedOverlay({ ...resourceConfig, bundle, manifest });
  }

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
    issue = false;
    const child = spawn("dsh", ["web", "--patch", overlay.overlay, "--no-open", "--host", "127.0.0.1", "--port", "3081"], {
      stdio: ["ignore", "pipe", "inherit"], env: environment,
    });
    let reportExit;
    const exited = new Promise(resolve => { reportExit = resolve; });
    const current = { child, exited };
    worker = current;
    const finish = () => {
      if (worker !== current) return;
      worker = undefined;
      token = undefined;
      issue = true;
      reportExit();
      if (terminating) process.exit(0);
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
      if (release) {
        while (worker === current && !deadline.aborted && !terminating) {
          if (await verifiesNative(launchToken, overlay.expectsAppearance,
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
      issue = true;
      await stop();
      throw new Error("DSH startup failed");
    }
  }

  async function legacyStart() {
    legacyRestarting = true;
    let next;
    try {
      next = await prepareOverlay();
      await stop();
      await launch(next);
    } catch {
      issue = true;
      if (next && managed !== next) await discardManagedOverlay(next.root).catch(() => undefined);
      console.error("Mothership workspace could not load managed configuration");
    } finally { legacyRestarting = false; }
  }

  function report(code, operation) {
    if (!token) issue = true;
    console.error(JSON.stringify({
      event: "dsh_extension_update", instanceId: release.instanceId, code,
      ...(operation ? { requestId: operation.requestId, targetSha256: operation.targetSha256, phase: operation.phase } : {}),
    }));
  }

  const update = release ? (await import("./cloud-release-update.mjs")).createReleaseUpdate(release, {
    prepareOverlay, discardOverlay: discardManagedOverlay, stop, start: launch, ready: () => Boolean(token), report,
  }) : null;

  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
    terminating = true;
    if (worker) { worker.child.kill(signal); setTimeout(() => process.exit(0), 8000).unref(); }
    else process.exit(0);
  });

  const server = createServer(async (req, res) => {
    try {
      if (!allowed(req.headers["x-mothership-relay-key"])) { res.writeHead(403).end(); return; }
      if (req.url === "/__mothership/ready") {
        const restartingCurrent = legacyRestarting || update?.active() && !update.status().operation;
        res.writeHead(token && !restartingCurrent ? 204 : 503).end();
        return;
      }
      if (req.url === "/__mothership/diagnostic" && req.method === "GET") {
        let sync = resourceConfig.origin || resourceConfig.credential ? "unknown" : "disabled";
        if (managed?.status) {
          try { sync = JSON.parse(await readFile(managed.status, "utf8")).sync; }
          catch { sync = "unknown"; }
        }
        const dsh = token ? "ready" : update?.active() || legacyRestarting ? "starting" : issue ? "failed" : "starting";
        json(res, 200, { dsh, sync, ...(update ? { extensionUpdate: update.status() } : {}) });
        return;
      }
      if (req.url === "/__mothership/restart" && req.method === "POST") {
        if (terminating || legacyRestarting || update && !update.startSelected()) { res.writeHead(409).end(); return; }
        if (!update) void legacyStart();
        res.writeHead(202).end();
        return;
      }
      if (req.url === "/__mothership/dsh-update" && req.method === "POST") {
        if (!update) { json(res, 409, { code: "LEGACY_BASE", error: "LEGACY_BASE" }); return; }
        if (terminating) { json(res, 409, { code: "BUSY", error: "BUSY" }); return; }
        const { status, body } = update.apply(await readUpdateBody(req));
        json(res, status, body);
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
  server.listen(3080, address, () => {
    if (update) update.startSelected(true);
    else void legacyStart();
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await startRelay();
