import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { setImmediate as flush } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { text } from "../messages.mjs";
import { promisify } from "node:util";
import { directSessions } from "../supervisor/direct-sessions.mjs";
import { startDirect } from "../supervisor/direct.mjs";

const platform = "https://console.example.test";
const identity = { workbenchId: randomUUID(), instanceId: randomUUID() };
const context = { workspaceId: identity.workbenchId, originId: identity.instanceId, userId: randomUUID(), organizationId: randomUUID() };
const token = () => randomBytes(24).toString("base64url");
const grant = (loginRef = randomBytes(16).toString("hex")) => ({ status: 200, session: token(), loginRef, expiresAt: Date.now() + 60_000, context });

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

async function setup(t, binding = identity) {
  const scope = { ...context, workspaceId: binding.workbenchId, originId: binding.instanceId };
  const nativeCalls = [], enterpriseCalls = [];
  const native = http.createServer(async (req, res) => {
    nativeCalls.push({ path: req.url, headers: req.headers });
    if (req.url === "/stream") return res.write("started");
    res.setHeader("Set-Cookie", "never=expose");
    if (req.url === "/attachment.svg") {
      res.writeHead(200, { "Content-Security-Policy": "sandbox; default-src 'none'", "Content-Disposition": "attachment",
        "Content-Type": "image/svg+xml", ETag: '"fixture"', Vary: "accept", "X-Frame-Options": "DENY" });
      return res.end("<svg/>");
    }
    if (req.headers.range) {
      res.writeHead(206, { "Content-Range": "bytes 0-2/100" });
      return res.end("abc");
    }
    req.pipe(res);
  });
  const remote = http.createServer(async (req, res) => {
    enterpriseCalls.push({ path: req.url, headers: req.headers });
    res.writeHead(200, { "X-Mothership-Resource-Binding": "bound", "X-Request-Id": "trace", "Set-Cookie": "never=expose" });
    req.pipe(res);
  });
  const label = "l-" + binding.instanceId + ".localhost";
  const proxyOrigin = "http://" + label + ":" + await listen(remote);
  const state = { grant: { ...grant(), context: scope }, status: 200, permit: token(), proxyOrigin,
    target: { origin: "http://127.0.0.1:" + await listen(native), cookie: "dsh-auth-fixture=native" } };
  const direct = await startDirect({ identity: { ...binding, platformOrigin: platform }, target: () => state.target, request: async (action, value) => {
    if (action === "redeem") return state.grant;
    if (action === "confirm" && value === state.grant.session) {
      state.active ??= state.grant.session;
      return { status: state.status, session: state.active, expiresAt: state.grant.expiresAt };
    }
    if (value !== state.active) return { status: 401 };
    if (action === "check" && state.hold) return state.hold;
    return { status: state.status, proxyOrigin: state.proxyOrigin, permit: state.permit };
  } });
  t.after(async () => {
    await direct.close();
    for (const server of [native, remote]) { server.close(); server.closeAllConnections(); }
  });
  const host = "l-" + binding.instanceId + "." + state.grant.loginRef + ".localhost:" + direct.port;
  const origin = "http://" + host;
  const send = (path, headers = {}, method = "GET", body) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port: direct.port, path, method, headers: { host, ...headers } });
    req.on("error", reject);
    req.once("response", resolve);
    req.once("upgrade", (response, socket) => resolve({ response, socket }));
    req.end(body);
  });
  async function prepare(path = "/_handoff") {
    const ticket = token();
    const response = await send(path, { origin: platform, "content-type": "application/x-www-form-urlencoded",
      "sec-fetch-site": "cross-site" }, "POST", "ticket=" + ticket);
    assert.equal(response.statusCode, 200);
    const html = (await body(response)).toString();
    assert.ok(!html.includes(ticket) && !html.includes("location.hash"));
    const selector = html.match(/const selector\s*=\s*"([\w-]{32})"/)[1];
    const cookie = response.headers["set-cookie"][0].split(";")[0];
    return { html, selector, cookie };
  }
  async function redeem(cookie) {
    const pending = await prepare();
    return send("/_handoff", { origin, cookie: [pending.cookie, cookie].filter(Boolean).join("; ") }, "POST", pending.selector);
  }
  async function open(cookie) {
    const redemption = await redeem(cookie);
    assert.equal(redemption.statusCode, 204);
    state.nonce = redemption.headers["x-mothership-handoff"];
    assert.match(state.nonce, /^[\w-]{32}$/);
    const [set] = redemption.headers["set-cookie"];
    assert.match(set, /^mothership-local=[\w-]{32}; HttpOnly; SameSite=Strict; Path=\/; Max-Age=43200$/);
    assert.ok(!set.includes(state.grant.session));
    return set.split(";")[0];
  }
  async function confirm(cookie, lang) {
    const response = await send("/_handoff/confirm", { cookie, origin, "x-mothership-handoff": state.nonce,
      ...(lang && { "x-mothership-language": lang }) }, "POST");
    assert.equal(response.statusCode, 204);
    assert.deepEqual(JSON.parse(response.headers["x-mothership-workbench-context"]), { ...scope, mode: "local" });
  }
  return { send, origin, state, direct, open, prepare, redeem, confirm, native, nativeCalls, enterpriseCalls };
}

async function body(response) {
  const chunks = [];
  for await (const chunk of response) chunks.push(chunk);
  return Buffer.concat(chunks);
}

// The launcher runs on Node. Exercise its actual HTTP upgrade, socket cancellation and timer implementations in Bun CI too.
if (process.versions.bun) {
  const { test } = await import("bun:test");
  test("Node loopback listener, streaming, enterprise routing and lease deadlines", async () => {
    await promisify(execFile)("node", ["--test", fileURLToPath(import.meta.url)], { timeout: 15_000 });
  }, 20_000);
} else {
  const { test } = await import("node:test");

  test("host, origin, browser-bound handoff, confirmation, binding and login isolation", async t => {
    const { send, open, prepare, redeem, confirm, origin, state } = await setup(t);
    for (const [lang, expected] of [["zh", /无法通过此链接登录.*在本机打开/], ["en", /You can’t sign in with this link.*Open locally/]]) {
      const response = await send("/_handoff?lang=" + lang);
      assert.equal(response.statusCode, 401);
      const script = (await body(response)).toString().match(/<script>([\s\S]+)<\/script>/)[1];
      const node = {};
      await runInNewContext(script, { location: { pathname: "/_handoff" }, history: { replaceState() {} },
        document: { getElementById: () => node } });
      assert.match(node.textContent, expected);
    }
    assert.equal((await send("/_handoff", { origin: "https://other.test" }, "POST", "ticket=" + token())).statusCode, 403);
    const page = await prepare("/_handoff?returnTo=%2Fhistory%23anchor");
    assert.match(page.html, /history.replaceState.*[\s\S]*post\("\/_handoff",selector\).*?[\s\S]*location.replace\("\/history#anchor"\)/);
    assert.ok(page.html.includes('sessionStorage.setItem("mothership:handoff-language","zh")'));
    assert.equal((await send("/_handoff", { origin }, "POST", page.selector)).statusCode, 401);
    const english = (await prepare("/_handoff?lang=en&returnTo=%2Fhistory%23anchor")).html;
    assert.ok(english.includes('sessionStorage.setItem("mothership:handoff-language","en")'));
    assert.ok(english.includes('location.replace("/history#anchor")'));
    assert.match(english, /Could not connect to the local workspace/);
    for (const value of ["//elsewhere.test", "/%2felsewhere.test", "/api/v1/workbench/connection", "/?token=bad", "/_handoff"]) {
      assert.match((await prepare("/_handoff?returnTo=" + encodeURIComponent(value))).html, /location.replace\("\/"\)/);
    }
    assert.equal((await send("/", { host: "wrong" })).statusCode, 403);
    assert.equal((await send("/_handoff", {}, "POST", token())).statusCode, 403);
    assert.equal((await send("/_handoff", { origin }, "POST", "bad")).statusCode, 400);
    const cookie = await open();
    assert.equal((await send("/", { cookie })).statusCode, 401);
    assert.equal((await send("/_handoff/confirm", { origin }, "POST")).statusCode, 401);
    await confirm(cookie);
    await confirm(cookie);
    const original = state.grant.session;
    state.grant = grant(state.grant.loginRef);
    assert.equal(await open(cookie), cookie);
    await confirm(cookie);
    assert.equal((await send("/", { cookie, origin: "https://wrong.test" })).statusCode, 403);
    assert.equal((await send("/", { cookie, "sec-fetch-site": "same-site" })).statusCode, 403);
    assert.equal((await send("/", { cookie }, "POST")).statusCode, 403);
    assert.equal(state.active, original);
    assert.equal((await send("/", { cookie })).statusCode, 200);
    const wrongHost = new URL(origin).host.replace(state.grant.loginRef, randomBytes(16).toString("hex"));
    const wrong = { host: wrongHost, origin: "http://" + wrongHost, cookie };
    assert.equal((await send("/", wrong)).statusCode, 401);
    assert.equal((await send("/_handoff/confirm", wrong, "POST")).statusCode, 401);
    assert.equal((await send("/_handoff", wrong, "POST", token())).statusCode, 401);
    state.grant.context = { ...context, originId: randomUUID() };
    assert.equal((await redeem()).statusCode, 401);
    state.status = 403;
    assert.equal((await send("/", { cookie })).statusCode, 403);
    state.status = 200;
    assert.equal((await send("/", { cookie })).statusCode, 401);
  });

  test("concurrent handoffs require their own cookie and can only be redeemed once", async t => {
    const { send, prepare, origin } = await setup(t);
    const first = await prepare(), second = await prepare();
    const exchange = cookie => send("/_handoff", { origin, cookie }, "POST", first.selector);
    assert.equal((await exchange(second.cookie)).statusCode, 401);
    assert.equal((await exchange(first.cookie + "; " + first.cookie)).statusCode, 401);
    const cookies = first.cookie + "; " + second.cookie;
    const result = await exchange(cookies);
    assert.equal(result.statusCode, 204);
    assert.ok(result.headers["set-cookie"].some(value =>
      value.startsWith("mothership-handoff-" + first.selector + "=;") && value.includes("Max-Age=0")));
    assert.equal((await exchange(cookies)).statusCode, 401);
  });

  test("handoff executes in the hinted language, retries only confirmation once and never echoes protocol data", async t => {
    const { prepare } = await setup(t);
    for (const hint of ["en", "zh", "unknown"]) {
      const lang = hint === "en" ? "en" : "zh";
      const { html: page, selector } = await prepare("/_handoff?lang=" + hint);
      const script = page.match(/<script>([\s\S]+)<\/script>/)[1];
      for (const [replies, key] of [
        [[400], "HANDOFF_INVALID"], [[401], "HANDOFF_AUTH"], [[403], "HANDOFF_DENIED"],
        [[503], "HANDOFF_UNAVAILABLE"], [[500], "HANDOFF_FAILED"], [[0], "HANDOFF_FAILED"],
        [[204, 401], "HANDOFF_AUTH"], [[204, 503, 503], "HANDOFF_UNAVAILABLE"],
        [[204, 0, 204], null], [[204, 503, 204], null],
      ]) {
        const node = {}, ticket = token(), storage = new Map(), calls = [];
        let cleared = false;
        let destination;
        await runInNewContext(script, {
          location: { hash: "#" + ticket, pathname: "/_handoff", replace(url) { destination = url; } },
          document: { getElementById: () => node },
          history: { replaceState(_state, _title, path) { cleared = path === "/_handoff"; } },
          sessionStorage: { setItem: (name, value) => storage.set(name, value) },
          async fetch(path, init) {
            calls.push({ path, init, cleared });
            const status = replies[calls.length - 1];
            if (!status) throw new Error(ticket);
            return new Response(status === 204 ? null : ticket, { status, headers: { "X-Mothership-Handoff": "nonce" } });
          },
        });
        assert.equal(calls.length, replies.length);
        assert.equal(calls[0].init.body, selector);
        assert.equal(calls[0].cleared, true);
        for (const { path, init } of calls.slice(1)) {
          assert.equal(path, "/_handoff/confirm");
          assert.equal(init.headers["X-Mothership-Language"], lang);
          assert.equal(init.headers["X-Mothership-Handoff"], "nonce");
        }
        assert.equal(node.textContent, key ? text(key, lang) : undefined);
        assert.equal(destination, key ? undefined : "/");
        assert.equal(storage.get("mothership:handoff-language"), key ? undefined : lang);
      }
    }
  });

  test("lost confirmations can retry, superseded pages cannot confirm a fresh handoff or disrupt live streams", async t => {
    const { open, confirm, state, send, origin } = await setup(t);
    const cookie = await open();
    const retry = nonce => send("/_handoff/confirm", { origin, cookie, "x-mothership-handoff": nonce }, "POST");
    state.status = 503;
    assert.equal((await retry(state.nonce)).statusCode, 503);
    state.status = 200;
    await confirm(cookie);
    const stream = await send("/stream", { cookie });
    stream.on("error", () => {});
    assert.equal(await open(cookie), cookie);
    state.status = 503;
    const lost = state.nonce;
    assert.equal((await retry(lost)).statusCode, 503);
    state.status = 200;
    state.grant = grant(state.grant.loginRef);
    assert.equal(await open(cookie), cookie);
    assert.equal((await retry(lost)).statusCode, 401);
    await confirm(cookie);
    assert.equal((await retry(lost)).statusCode, 401);
    assert.equal((await send("/", { cookie })).statusCode, 200);
    assert.ok(!stream.destroyed);
    stream.destroy();
  });

  test("two loopback bindings cannot exchange cookies, hostnames or grants", async t => {
    const a = await setup(t);
    const b = await setup(t, { workbenchId: randomUUID(), instanceId: randomUUID() });
    assert.notEqual(a.direct.port, b.direct.port);
    const first = await a.open(), second = await b.open();
    await Promise.all([a.confirm(first), b.confirm(second)]);
    assert.equal((await b.send("/", { cookie: first })).statusCode, 401);
    assert.equal((await a.send("/", { cookie: second })).statusCode, 401);
    assert.equal((await a.send("/", { cookie: first, host: new URL(b.origin).host })).statusCode, 403);
    assert.equal((await b.send("/", { cookie: second, origin: a.origin })).statusCode, 403);
    a.state.status = 401;
    assert.equal((await a.send("/", { cookie: first })).statusCode, 401);
    assert.equal((await b.send("/", { cookie: second })).statusCode, 200);
    assert.equal(a.nativeCalls.length, 0);
    assert.equal(b.nativeCalls.length, 1);
  });

  test("native HTTP relays bytes and Range, strips credentials, and cancels either direction", async t => {
    const { send, state, direct, open, confirm, origin, nativeCalls, native } = await setup(t);
    const cookie = await open();
    await confirm(cookie);
    const headers = { cookie: "foreign=x; " + cookie, origin, authorization: "Bearer untrusted", "X-Mothership-Relay-Key": "bad" };
    const download = await send("/api/file?q=1", { ...headers, range: "bytes=0-2" });
    assert.equal(download.statusCode, 206);
    assert.equal(download.headers["content-range"], "bytes 0-2/100");
    assert.equal(download.headers["set-cookie"], undefined);
    assert.equal((await body(download)).toString(), "abc");
    assert.equal(nativeCalls[0].headers.cookie, state.target.cookie);
    for (const name of ["authorization", "origin", "x-mothership-relay-key"]) assert.equal(nativeCalls[0].headers[name], undefined);
    const svg = await send("/attachment.svg", headers);
    assert.equal(svg.headers["content-security-policy"], "sandbox; default-src 'none'");
    assert.equal(svg.headers["content-disposition"], "attachment");
    assert.equal(svg.headers["x-frame-options"], "DENY");
    assert.equal(svg.headers.vary, "accept");
    assert.equal(svg.headers.etag, '"fixture"');
    assert.equal(svg.headers["cache-control"], "no-store");
    const sample = randomBytes(2 * 1024 * 1024);
    assert.deepEqual(await body(await send("/upload", headers, "PUT", sample)), sample);
    const pending = once(native, "request");
    const stream = await send("/stream", headers);
    const [, upstream] = await pending;
    const cancelled = once(upstream, "close");
    stream.destroy();
    await cancelled;
    const previous = await send("/stream", headers);
    previous.on("error", () => {});
    state.target = { ...state.target, cookie: "dsh-auth-fixture=renewed" };
    direct.changed();
    await body(await send("/", headers));
    assert.equal(nativeCalls.at(-1).headers.cookie, state.target.cookie);
    assert.ok(!previous.destroyed);
    const closed = new Promise(resolve => previous.once("close", resolve));
    state.target = undefined;
    direct.changed();
    await closed;
    assert.equal((await send("/", headers)).statusCode, 503);
  });

  test("only approved enterprise routes receive single-use platform permits and binding headers", async t => {
    const { send, open, confirm, origin, nativeCalls, enterpriseCalls, state } = await setup(t);
    const cookie = await open();
    await confirm(cookie);
    const headers = { cookie, origin, "x-mothership-resource-binding": "bound", "x-mothership-plugin-binding": "plugin",
      "x-mothership-extension-resources": "1", authorization: "Bearer foreign", "x-mothership-relay-key": "bad" };
    for (const path of ["/api/v1/workbench/not-here", "/api/v1/%77orkbench/connection", "/api/v1/workbench%2Fappearance",
      "/api/%6dothershipAppExport/invoke", "/api/mothershipAppExport/invoke", "/api/v1/workbench/app-exports/invalid/download",
      "/api/%6dothershipPluginAuthor/invoke", "/api/mothershipPluginAuthor/invoke", "/api/mothershipPluginInstall/invoke/",
      "/%255fmothership/session", "/__mothership/status", "//evil.test", "/a/../b", "/?token=never", "/?%74oken=never",
      "/%61pi/v1/workbench/connection", "/%61pi/mothershipPluginAuthor/invoke", "/%5Fhandoff", "/_mothership/viewer",
      "/a/%2E%2e/api/v1/workbench/connection", "/api/v1/workbench%252fappearance", "/x%2f..%2f__mothership/session"]) {
      assert.ok([400, 404].includes((await send(path, headers)).statusCode), path);
    }
    assert.equal(enterpriseCalls.length, 0);
    const account = await send("/api/v1/workbench/resources/account", headers);
    assert.equal(account.headers["x-mothership-resource-binding"], "bound");
    assert.equal(account.headers["x-request-id"], "trace");
    assert.equal(account.headers["set-cookie"], undefined);
    for (const path of ["/api/mothershipPluginAuthor/invoke", "/api/mothershipPluginInstall/invoke", "/api/mothershipAppExport/invoke",
      "/api/v1/workbench/app-exports", "/api/v1/workbench/app-exports/" + randomUUID() + "/cancel", "/api/v1/workbench/restart"]) {
      assert.equal((await body(await send(path, headers, "POST", "{}"))).toString(), "{}");
      assert.equal(enterpriseCalls.at(-1).path, path);
    }
    const selection = " ".repeat(64 * 1024 - 2) + "{}";
    const exportRpc = "/api/mothershipAppExport/invoke";
    assert.equal((await send(exportRpc, headers, "POST", selection)).statusCode, 200);
    assert.equal((await send(exportRpc, headers, "POST", selection + " ")).statusCode, 413);
    assert.equal((await send("/api/mothershipPluginAuthor/invoke", headers, "POST", selection)).statusCode, 413);
    for (const call of enterpriseCalls) {
      assert.equal(call.headers.origin, state.proxyOrigin);
      assert.equal(call.headers.authorization, "Bearer direct." + state.permit);
      assert.equal(call.headers["x-mothership-extension-resources"], "1");
      assert.equal(call.headers["x-mothership-plugin-binding"], "plugin");
      assert.equal(call.headers.cookie, undefined);
      assert.equal(call.headers["x-mothership-relay-key"], undefined);
    }
    const id = randomUUID();
    for (const route of ["resources/items/" + id + "/file?versionId=" + randomUUID() + "&path=guide%2Fone.md",
      "app-exports", "app-exports/" + id, "app-exports/" + id + "/download?binding=tag",
      "plugins/catalog", "plugins/catalog/" + id + "/versions/" + randomUUID(), "plugins/submission-target?packageName=%40a%2Fb"]) {
      const path = "/api/v1/workbench/" + route;
      assert.equal((await send(path, headers)).statusCode, 200);
      assert.equal(enterpriseCalls.at(-1).path, path);
    }
    assert.equal((await send("/api/v1/workbench/resources/items/" + id + "/preference", headers, "PATCH", "{}")).statusCode, 200);
    state.proxyOrigin = "http://evil.test";
    assert.equal((await send("/api/v1/workbench/appearance", headers)).statusCode, 503);
    assert.equal(nativeCalls.length, 0);
  });

  test("WebSocket upgrade restricts origin and routes, preserves subprotocol and binary data, and terminates on revocation", async t => {
    const { send, open, confirm, origin, native, state } = await setup(t);
    const cookie = await open();
    await confirm(cookie);
    const headers = { origin, cookie, connection: "upgrade", upgrade: "websocket", "sec-websocket-key": randomBytes(16).toString("base64"),
      "sec-websocket-version": "13", "sec-websocket-protocol": "one, two" };
    assert.equal((await send("/api/remote.mux", { ...headers, origin: "https://evil.test" })).statusCode, 403);
    assert.equal((await send("/api/other", headers)).statusCode, 403);
    const host = new URL(origin).host.replace(state.grant.loginRef, randomBytes(16).toString("hex"));
    assert.equal((await send("/api/remote.mux", { ...headers, host, origin: "http://" + host })).statusCode, 401);
    const opened = once(native, "upgrade");
    const client = send("/api/remote.mux", headers);
    const [upgraded, upstream] = await opened;
    assert.equal(upgraded.headers.cookie, state.target.cookie);
    assert.deepEqual(upgraded.headers["sec-websocket-protocol"].split(/,\s*/), ["one", "two"]);
    const accept = createHash("sha1").update(upgraded.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    upstream.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: " + accept + "\r\nSec-WebSocket-Protocol: two\r\n\r\n");
    const { response, socket } = await client;
    assert.equal(response.headers["sec-websocket-protocol"], "two");
    const frame = Buffer.from([0x82, 0x02, 0xff, 0x00]);
    upstream.write(frame);
    assert.deepEqual((await once(socket, "data"))[0], frame);
    upstream.once("end", () => upstream.end());
    const closed = Promise.all([once(socket, "close"), once(upstream, "close")]);
    upstream.resume();
    state.status = 401;
    assert.equal((await send("/", { cookie })).statusCode, 401);
    await closed;
  });

  for (const lang of ["en", "zh"]) test("each mux open requires fresh authorization and preserves streams in " + lang, { timeout: 5000 }, async t => {
    const { native, direct, origin, state, open, confirm } = await setup(t);
    const cookie = await open();
    await confirm(cookie, lang);
    const server = new WebSocketServer({ server: native });
    const received = [];
    server.on("connection", peer => peer.on("message", (data, binary) => {
      received.push(binary ? "binary" : JSON.parse(data).streamId);
      peer.send(data, { binary });
    }));
    const client = new WebSocket("ws://127.0.0.1:" + direct.port + "/api/remote.mux", {
      headers: { origin, cookie, host: new URL(origin).host },
    });
    t.after(() => { client.terminate(); server.close(); });
    await once(client, "open");
    const send = async message => {
      const reply = once(client, "message");
      client.send(JSON.stringify(message));
      return JSON.parse((await reply)[0]);
    };
    const start = streamId => ({ type: "open", streamId, endpoint: "terminal", payload: {} });
    assert.deepEqual(await send(start("first")), start("first"));
    state.status = 503;
    const rejected = once(client, "message");
    const frame = JSON.stringify(start("offline"));
    client.send(frame.slice(0, 10), { fin: false });
    client.send(frame.slice(10));
    const error = JSON.parse((await rejected)[0]);
    assert.equal(error.type, "error");
    assert.equal(error.streamId, "offline");
    // Independently upgraded appearance plugins recognize only these approved launcher fallbacks.
    const message = lang === "en" ? "Workspace access could not be verified. Retry when the platform connection is restored."
      : "暂时无法确认工作台权限，请在平台连接恢复后重试。";
    assert.deepEqual(error.error, { code: "gateway/service-unavailable", details: {}, message });
    const existing = { type: "item", streamId: "first", value: "text" };
    assert.deepEqual(await send(existing), existing);
    assert.deepEqual(received, ["first", "first"]);
    state.status = 200;
    assert.deepEqual(await send(start("recovered")), start("recovered"));
    const echo = once(client, "message");
    const bytes = randomBytes(65536);
    client.send(bytes);
    const [data, binary] = await echo;
    assert.ok(binary);
    assert.deepEqual(data, bytes);
    // One slow check must not block existing terminals or replay an abandoned open.
    const held = Promise.withResolvers();
    state.hold = held.promise;
    client.send(JSON.stringify(start("abandoned")));
    client.send(JSON.stringify({ type: "cancel", streamId: "abandoned" }));
    client.send(JSON.stringify(start("waiting")));
    client.send(JSON.stringify({ type: "item", streamId: "waiting", value: "queued" }));
    assert.deepEqual(await send(existing), existing);
    assert.equal(received.at(-1), "first");
    const replies = [];
    const delivered = Promise.withResolvers();
    client.on("message", data => {
      replies.push(JSON.parse(data));
      if (replies.length === 2) delivered.resolve();
    });
    state.hold = undefined;
    held.resolve({ status: 200 });
    await delivered.promise;
    assert.deepEqual(replies, [start("waiting"), { type: "item", streamId: "waiting", value: "queued" }]);
    state.status = 403;
    const closed = once(client, "close");
    client.send(JSON.stringify(start("revoked")));
    await closed;
    assert.deepEqual(received, ["first", "first", "recovered", "binary", "first", "waiting", "waiting"]);
  });

  test("wall clock corrections cannot extend the 30 second control outage grace", async t => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    let elapsed = 0;
    const wall = Date.now();
    t.mock.method(Date, "now", () => wall + elapsed - (elapsed >= 12_000 ? 10_000 : 0));
    const initial = grant();
    let online = true, closed = false;
    const sessions = directSessions(identity, async () => online ? initial : { status: 503 }, () => elapsed);
    const { key, nonce } = await sessions.redeem(initial.loginRef, undefined, token());
    await sessions.confirm(initial.loginRef, key, nonce);
    (await sessions.authorize(initial.loginRef, key, false)).watch(() => { closed = true; });
    online = false;
    elapsed = 29_999;
    t.mock.timers.tick(elapsed);
    await flush();
    assert.equal(closed, false);
    elapsed++;
    t.mock.timers.tick(1);
    assert.equal(closed, true);
    sessions.close();
  });

  test("one periodic check per browser session, grace measured from last success, expiry and stale responses", async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1_000_000 });
    const tick = async ms => { t.mock.timers.tick(ms); await flush(); };
    const initial = { ...grant(), expiresAt: Date.now() + 120_000 };
    let checks = 0, closed = 0, reply = { status: 200 };
    const sessions = directSessions(identity, async action => {
      if (action === "redeem" || action === "confirm") return initial;
      if (action === "check") checks++;
      if (!reply) throw Error("Control link interrupted.");
      return reply;
    }, () => Date.now());
    const { key, nonce } = await sessions.redeem(initial.loginRef, undefined, token());
    await sessions.confirm(initial.loginRef, key, nonce);
    await tick(1000);
    assert.equal(checks, 0);
    const watch = async () => (await sessions.authorize(initial.loginRef, key, false)).watch(() => { closed++; });
    await watch();
    await watch();
    reply = undefined;
    await tick(2000);
    assert.equal(checks, 3);
    assert.equal((await sessions.authorize(initial.loginRef, key, false)).status, 503);
    await tick(27_000);
    assert.equal(closed, 0);
    reply = { status: 200 };
    await watch();
    let resolve;
    reply = new Promise(done => { resolve = done; });
    await tick(2000);
    await tick(27_999);
    assert.equal(closed, 0);
    await tick(1);
    assert.equal(closed, 3);
    resolve({ status: 200 });
    await flush();
    assert.equal(closed, 3);
    reply = { status: 200 };
    await watch();
    await tick(20_000);
    await tick(20_000);
    await tick(19_999);
    assert.equal(closed, 3);
    await tick(1);
    assert.equal(closed, 4);
    assert.equal((await sessions.authorize(initial.loginRef, key, false)).status, 401);
    sessions.close();
  });
}
