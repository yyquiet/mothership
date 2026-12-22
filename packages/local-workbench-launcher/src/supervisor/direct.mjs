import { randomBytes } from "node:crypto";
import http from "node:http";
import https from "node:https";
import { once } from "node:events";
import { text } from "../messages.mjs";
import { bridgeMux } from "./direct-mux.mjs";
import { localHeaders, localTarget } from "../transport/channel.mjs";
import { encoded, platformOrigin, uuid } from "../transport/platform.mjs";
import { directSessions } from "./direct-sessions.mjs";

const loopback = "127.0.0.1";
const apiPrefix = "/api/v1/workbench/";
const rpc = /^\/api\/mothership(?:Plugin(?:Author|Install)|AppExport)\/invoke$/;
const bindings = ["x-mothership-resource-binding", "x-mothership-plugin-binding"];
const responseHeaders = ["content-type", "content-length", "content-range", "content-disposition",
  "content-encoding", "content-language", "accept-ranges", "last-modified", "etag", "expires", "vary", "pragma",
  "content-security-policy", "content-security-policy-report-only", "x-frame-options", "permissions-policy",
  "cross-origin-opener-policy", "cross-origin-embedder-policy", "retry-after", "x-request-id", ...bindings];
const noStore = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin", "X-Content-Type-Options": "nosniff" };

// Keep the independently shipped launcher confined to the browser methods of the workbench gateway.
function enterprise(method, path) {
  if (rpc.test(path)) return method === "POST";
  if (!path.startsWith(apiPrefix)) return false;
  const route = path.slice(apiPrefix.length).split("/").map(part => uuid(part) ? ":id" : part).join("/");
  if (path.includes(":")) return false;
  switch (method) {
    case "GET": return ["app-exports", "app-exports/:id", "app-exports/:id/download", "appearance", "connection", "dsh-update", "resources/account", "resources/catalog",
      "resources/usage", "resources/items/:id", "resources/items/:id/file", "plugins/catalog", "plugins/installed",
      "plugins/catalog/:id/versions", "plugins/catalog/:id/versions/:id", "plugins/author-targets", "plugins/submission-target",
      "plugins/upload-intents/:id", "plugins/submissions", "plugins/submissions/:id"].includes(route);
    case "POST": return ["app-exports", "app-exports/:id/cancel", "restart", "dsh-update", "resources/items/:id/run", "plugins/upload-intents",
      "plugins/upload-intents/:id/abandon", "plugins/submissions/:id/withdraw"].includes(route);
    case "PATCH": return route === "resources/items/:id/preference";
    default: return false;
  }
}

function route(path, origin, method) {
  if (!/^\/(?!\/)/.test(path) || /[\\#\s\p{Cc}]/u.test(path)) return;
  const url = new URL(path, origin);
  if (url.origin !== origin || url.pathname !== path.split("?", 1)[0] || url.searchParams.has("token")) return;
  if (enterprise(method, url.pathname)) return { url, proxy: true };
  const decoded = decodeURIComponent(url.pathname);
  if (/%[\da-f]{2}|\/\//i.test(decoded) || /^\/api\/mothership(?:Plugin(?:Author|Install)|AppExport)/i.test(decoded)) return;
  return { url: localTarget(origin, path), proxy: false };
}

function returnPath(value, origin) {
  if (!value || value.length > 4096 || /[\\\s\p{Cc}]/u.test(value)) return "/";
  try {
    const native = route(value.split("#", 1)[0], origin, "GET");
    if (native && !native.proxy) return value;
  } catch { /* A malformed navigation hint cannot choose a different destination. */ }
  return "/";
}

function handoffPage(destination, english, selector = "") {
  const lang = english ? "en" : "zh";
  const failures = { required: text("HANDOFF_REQUIRED", lang), 400: text("HANDOFF_INVALID", lang), 401: text("HANDOFF_AUTH", lang),
    403: text("HANDOFF_DENIED", lang), 503: text("HANDOFF_UNAVAILABLE", lang), fallback: text("HANDOFF_FAILED", lang) };
  return `<!doctype html><html lang="${english ? "en" : "zh-CN"}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${text("HANDOFF_TITLE", lang)}</title>
<p id="state" role="status">${text("HANDOFF_CONNECTING", lang)}</p>
<script>
const failures=${JSON.stringify(failures).replace(/</g, "\\u003c")};
function failed(status){document.getElementById("state").textContent=failures[status]??failures.fallback}
const selector=${JSON.stringify(selector)};
history.replaceState(null,"",location.pathname);
(async()=>{
  const post=(path,body,headers)=>fetch(path,{method:"POST",body,headers,redirect:"error"});
  if(!selector)return failed("required");
  const redeemed=await post("/_handoff",selector);
  if(!redeemed.ok)return failed(redeemed.status);
  const headers={"X-Mothership-Language":"${lang}","X-Mothership-Handoff":redeemed.headers.get("X-Mothership-Handoff")};
  const confirm=()=>post("/_handoff/confirm",undefined,headers);
  let response=await confirm().catch(()=>null);
  if(!response||response.status===503)response=await confirm();
  if(!response.ok)return failed(response.status);
  try{sessionStorage.setItem("mothership:handoff-language","${lang}");sessionStorage.setItem("mothership:workbench-context",response.headers.get("X-Mothership-Workbench-Context"))}catch{}
  location.replace(${JSON.stringify(destination).replace(/</g, "\\u003c")});
})().catch(()=>failed());
</script>`;
}

function browserKey(request) {
  const values = request.headers.cookie?.split(/;\s*/).filter(pair => pair.startsWith("mothership-local="));
  if (values?.length === 1) return values[0].slice("mothership-local=".length);
}

function browserScope(request, instanceId, port, handoff = false, formOrigin) {
  const { host, origin: from, "sec-fetch-site": site } = request.headers;
  const loginRef = host?.split(".")[1];
  if (!/^[0-9a-f]{32}$/.test(loginRef) || host !== "l-" + instanceId + "." + loginRef + ".localhost:" + port) return;
  const origin = "http://" + host;
  if (from !== undefined && from !== (formOrigin ?? origin)) return;
  if (request.rawHeaders.filter((value, i) => i % 2 === 0 && value.toLowerCase() === "host").length !== 1) return;
  if (!handoff && site && site !== "same-origin" && site !== "none") return;
  if (!["GET", "HEAD"].includes(request.method) && from !== (formOrigin ?? origin)) return;
  return { origin, loginRef };
}

function forwardHeaders(request, origin, permit) {
  const source = request.headers;
  const headers = { origin, authorization: "Bearer direct." + permit };
  for (const name of ["accept", "content-type", "x-mothership-extension-resources", ...bindings])
    if (source[name] !== undefined) headers[name] = source[name];
  return headers;
}

// Node does not resolve the reserved localhost suffix consistently across operating systems.
function localLookup(_hostname, options, done) {
  if (options.all) done(null, [{ address: loopback, family: 4 }]);
  else done(null, loopback, 4);
}

function forward(request, response, destination, headers, watch) {
  const client = destination.protocol === "https:" ? https : http;
  if (request.headers["content-length"] !== undefined) headers["content-length"] = request.headers["content-length"];
  const outbound = client.request(destination, { method: request.method, headers, agent: false,
    lookup: destination.hostname.endsWith(".localhost") ? localLookup : undefined });
  let incoming;
  const abort = () => { response.destroy(); outbound.destroy(); incoming?.destroy(); };
  const release = watch(abort);
  response.once("close", () => {
    release?.();
    request.unpipe(outbound);
    outbound.destroy();
    incoming?.destroy();
  });
  outbound.on("error", () => {
    if (response.headersSent) response.destroy();
    else if (!response.destroyed) response.writeHead(502, noStore).end();
  });
  if (!release) return abort();
  outbound.once("response", upstream => {
    incoming = upstream;
    upstream.on("error", abort);
    if (response.destroyed) return abort();
    const outgoing = { ...noStore };
    for (const name of responseHeaders)
      if (upstream.headers[name] !== undefined) outgoing[name] = upstream.headers[name];
    response.writeHead(upstream.statusCode, outgoing);
    response.flushHeaders();
    upstream.pipe(response);
  });
  outbound.flushHeaders();
  request.pipe(outbound);
}

/** One listener per binding. Target renewal keeps sockets alive, target withdrawal ends only native streams. */
export async function startDirect({ identity, request, target }) {
  if (!uuid(identity.instanceId) || !uuid(identity.workbenchId)) throw Error("Invalid local workbench identity.");
  const platform = platformOrigin(identity.platformOrigin);
  const sessions = directSessions(identity, request);
  // The first navigation is cross-site. Redeem on the next same-origin request so an existing
  // Strict session cookie survives reopening, including when two tabs launch concurrently.
  const pending = new Map();
  const random = () => randomBytes(24).toString("base64url");
  const handoffCookie = (selector, proof) =>
    `mothership-handoff-${selector}=${proof}; HttpOnly; SameSite=Strict; Path=/_handoff; Max-Age=${proof ? 60 : 0}`;
  const nativeStreams = new Set();
  let backend;
  function changed() {
    const next = target();
    const valid = next?.cookie && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(next.origin) ? next : undefined;
    if (backend?.origin !== valid?.origin) for (const abort of nativeStreams) abort();
    backend = valid;
  }
  function nativeWatch(grant) {
    return abort => {
      const release = grant.watch(abort);
      if (!release) return;
      nativeStreams.add(abort);
      return () => { nativeStreams.delete(abort); release(); };
    };
  }

  async function handle(req, res) {
    const end = status => res.writeHead(status, noStore).end();
    const key = browserKey(req);
    const handoff = req.url.split("?", 1)[0] === "/_handoff";
    const form = handoff && req.method === "POST" && req.headers.origin === platform;
    const page = handoff && (req.method === "GET" || form);
    const scope = browserScope(req, identity.instanceId, port, page, form ? platform : undefined);
    if (!scope) return end(403);
    const { origin, loginRef } = scope;
    const length = Number(req.headers["content-length"] ?? 0);
    const chunked = req.headers["transfer-encoding"] !== undefined;
    if (page) {
      const params = new URL(req.url, origin).searchParams;
      const path = returnPath(params.get("returnTo"), origin);
      let selector, proof;
      if (form) {
        if (length !== "ticket=".length + 32 || chunked || req.headers["content-type"]?.split(";")[0] !== "application/x-www-form-urlencoded")
          return end(400);
        let body = "";
        for await (const part of req) body += part.toString("latin1");
        const ticket = /^ticket=([\w-]{32})$/.exec(body)?.[1];
        if (!ticket) return end(400);
        const now = Date.now();
        for (const [id, entry] of pending) if (entry.until <= now) pending.delete(id);
        if (pending.size >= 128) return end(503);
        selector = random();
        proof = random();
        pending.set(selector, { ticket, proof, loginRef, until: now + 60_000 });
      }
      return res.writeHead(form ? 200 : 401, { ...noStore, "Content-Type": "text/html; charset=utf-8",
        ...(form && { "Set-Cookie": handoffCookie(selector, proof) }),
        "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'" })
        .end(handoffPage(path, params.get("lang") === "en", selector));
    }
    if (req.method === "POST" && req.url === "/_handoff") {
      if (length !== 32 || chunked) return end(400);
      if (!backend) return end(503);
      let selector = "";
      for await (const part of req) selector += part.toString("latin1");
      if (!encoded(selector, 24)) return end(400);
      const entry = pending.get(selector);
      const name = "mothership-handoff-" + selector + "=";
      const cookies = req.headers.cookie?.split(/;\s*/).filter(pair => pair.startsWith(name));
      if (!entry || entry.until <= Date.now() || entry.loginRef !== loginRef ||
          cookies?.length !== 1 || cookies[0] !== name + entry.proof) return end(401);
      pending.delete(selector);
      const grant = await sessions.redeem(loginRef, key, entry.ticket);
      if (grant.status !== 200) return end(grant.status);
      return res.writeHead(204, { ...noStore, "X-Mothership-Handoff": grant.nonce,
        "Set-Cookie": ["mothership-local=" + grant.key + "; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200",
          handoffCookie(selector, "")] }).end();
    }
    if (req.method === "POST" && req.url === "/_handoff/confirm") {
      if (length || chunked) return end(400);
      if (!backend) return end(503);
      const grant = await sessions.confirm(loginRef, key, req.headers["x-mothership-handoff"],
        req.headers["x-mothership-language"] === "en" ? "en" : "zh");
      if (grant.status !== 200) return end(grant.status);
      return res.writeHead(204, { ...noStore, "X-Mothership-Workbench-Context": JSON.stringify(grant.context) }).end();
    }
    if (!["GET", "HEAD", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"].includes(req.method)) return end(405);
    if (["GET", "HEAD"].includes(req.method) && (length || chunked)) return end(400);
    const selected = route(req.url, origin, req.method);
    if (!selected || selected.url.pathname === "/api/remote.mux") return end(404);
    const { proxy, url } = selected;
    // Export selections carry up to 50 plugin identifiers and the application description.
    const limitKiB = url.pathname === "/api/mothershipAppExport/invoke" ? 64 : rpc.test(url.pathname) ? 16 : 128;
    if (proxy && (chunked || length > limitKiB * 1024)) return end(413);
    const grant = await sessions.authorize(loginRef, key, proxy);
    if (res.destroyed) return;
    if (grant.status !== 200) return end(grant.status);
    if (proxy) {
      const remote = new URL(platformOrigin(grant.proxyOrigin));
      if (!remote.hostname.startsWith("l-" + identity.instanceId + ".") || !encoded(grant.permit, 24)) return end(503);
      const headers = forwardHeaders(req, remote.origin, grant.permit);
      return forward(req, res, new URL(req.url, remote), headers, grant.watch);
    }
    if (!backend) return end(503);
    const headers = localHeaders(Object.entries(req.headers), backend.cookie);
    forward(req, res, localTarget(backend.origin, req.url), headers, nativeWatch(grant));
  }

  async function upgrade(req, socket, head) {
    const reject = status => socket.end("HTTP/1.1 " + status + " " + http.STATUS_CODES[status] +
      "\r\nConnection: close\r\n\r\n", () => socket.destroy());
    const scope = browserScope(req, identity.instanceId, port);
    if (!scope || req.headers.origin !== scope.origin || req.method !== "GET" ||
        req.headers.upgrade?.toLowerCase() !== "websocket" || route(req.url, scope.origin, "GET")?.url.pathname !== "/api/remote.mux")
      return reject(403);
    const key = browserKey(req);
    const authorize = () => sessions.authorize(scope.loginRef, key, false);
    const grant = await authorize();
    if (socket.destroyed) return;
    if (grant.status !== 200) return reject(grant.status);
    if (!backend) return reject(503);
    bridgeMux(req, socket, head, localTarget(backend.origin, req.url), backend.cookie, nativeWatch(grant), authorize, grant.lang);
  }

  changed();
  const server = http.createServer((req, res) => {
    req.on("error", () => res.destroy());
    res.on("error", () => res.destroy());
    void handle(req, res).catch(() => {
      if (!res.headersSent && !res.destroyed) res.writeHead(400, noStore).end();
      else res.destroy();
    });
  });
  server.maxConnections = 256;
  // closeAllConnections excludes upgraded sockets, including those still waiting for authorization.
  const upgrades = new Set();
  server.on("upgrade", (req, socket, head) => {
    upgrades.add(socket);
    socket.once("close", () => upgrades.delete(socket));
    socket.on("error", () => socket.destroy());
    void upgrade(req, socket, head).catch(() => socket.destroy());
  });
  server.listen(0, loopback);
  await once(server, "listening");
  const { port } = server.address();
  return { port, changed, close() {
    sessions.close();
    return new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
      for (const socket of upgrades) socket.destroy();
    });
  } };
}
