import { expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { platformClient } from "../transport/platform.mjs";
import { statusText } from "../diagnostics.mjs";
import { runControl } from "../transport/control.mjs";

async function withControl(test) {
  const opened = new EventEmitter();
  class ControlSocket extends EventEmitter {
    readyState = 1;
    frames = [];
    bufferedAmount = 0;
    constructor(url) {
      super();
      this.url = url;
      queueMicrotask(() => opened.emit("socket", this));
    }
    send(frame, flushed) { this.frames.push({ message: JSON.parse(frame), flushed }); }
    ping(data, flushed) { flushed(); queueMicrotask(() => this.emit("pong", data)); }
    terminate() { this.readyState = 3; this.emit("close", 1006, Buffer.alloc(0)); }
  }
  const { privateKey, publicKey } = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "der" },
  });
  const workbenchId = "59091217-5ad5-4a7a-8826-9ac4bc44dfd6";
  const identity = { platformOrigin: "https://platform.example", workbenchId, bindingGeneration: 1,
    publicKey: publicKey.toString("base64url"), privateKey: privateKey.toString("base64url") };
  const expiresAt = "2099-01-01T00:00:00Z";
  const connectionId = "8073c272-0a90-4143-93bc-214d812830d8";
  const changes = [];
  let state = "starting";
  let notify;
  let request;
  let target;
  const lifecycle = new AbortController();
  const run = runControl({ WebSocket: ControlSocket, identity, signal: lifecycle.signal,
    launcherVersion: "1.0.0", dshVersion: "0.2.2-rc.5", directPort: 45678,
    dsh: { state: () => state, target: () => target, command: async action => ({ status: 200, body: { action } }) },
    call: async (path) => path === "/challenges" ?
      { challengeId: "24416e24-c324-4676-bf39-4575155f4b85", nonce: "n".repeat(42) + "A", expiresAt } :
      { ticket: "t".repeat(42) + "A", expiresAt },
    changed: change => changes.push(change),
    subscribe: (callback, send) => { notify = callback; request = send; return () => {}; },
  });
  try {
    const [socket] = await once(opened, "socket");
    expect(socket.url.href).toBe("wss://platform.example/api/v1/local-workbenches/control");
    const welcome = { v: 1, type: "welcome", connectionId, workbenchId, bindingGeneration: 1, heartbeatSeconds: 15 };
    const receive = value => socket.emit("message", Buffer.from(JSON.stringify(value)), false);
    await test({ socket, welcome, receive, connectionId, changes,
      request: (...args) => request(...args),
      update(next, value) { state = next; target = value; notify(); },
    });
  } finally {
    lifecycle.abort();
    await run;
  }
}

test("legacy control greetings only allow relay and local status follows the send callback", () =>
  withControl(async ({ socket, welcome, receive, connectionId, changes, request, update }) => {
    receive({ ...welcome, directApi: 1 });
    expect(socket.frames[0].message).toMatchObject({ type: "heartbeat", dshState: "starting", runtimeApi: 1 });
    socket.frames[0].flushed();
    update("ready", { origin: "http://127.0.0.1:56789", cookie: "dsh-auth-fixture=secret" });
    expect(socket.frames[1].message.directApi).toBeUndefined();
    expect(socket.frames[1].message.directPort).toBeUndefined();
    expect(await request("check", "x".repeat(32))).toEqual({ status: 503 });
    expect(socket.frames[1].message).toMatchObject({ type: "heartbeat", dshState: "ready" });
    expect(changes.at(-1)).toEqual({ connected: true, dshState: "starting" });
    socket.frames[1].flushed();
    expect(changes.at(-1)).toEqual({ connected: true, dshState: "ready" });
    const nonce = crypto.randomUUID();
    socket.emit("message", Buffer.from(JSON.stringify({ v: 1, type: "runtime", nonce,
      bindingGeneration: 1, connectionId, action: "diagnostic" })), false);
    await Bun.sleep(0);
    expect(socket.frames[2].message).toEqual({ v: 1, connectionId, type: "runtime-result", nonce,
      status: 200, body: { action: "diagnostic" } });
    socket.emit("message", Buffer.from(JSON.stringify({ v: 1, type: "runtime", nonce,
      bindingGeneration: 2, connectionId, action: "restart" })), false);
    await Bun.sleep(0);
    expect(socket.frames).toHaveLength(3);
  }));

test("direct requests require a negotiated channel, bounded capacity and matching replies", () =>
  withControl(async ({ socket, welcome, receive, connectionId, request, update }) => {
    receive({ ...welcome, directApi: 2 });
    const last = () => socket.frames.at(-1).message;
    const target = { origin: "http://127.0.0.1:56789", cookie: "dsh-auth-fixture=secret" };
    expect(last()).toMatchObject({ dshState: "starting", directApi: 2 });
    expect(last().directPort).toBeUndefined();
    update("ready"); // Legacy runtime.
    expect(last().directPort).toBeUndefined();
    update("ready", target);
    expect(last().directPort).toBe(45678);
    expect(JSON.stringify(socket.frames)).not.toContain("secret");
    expect(JSON.stringify(socket.frames)).not.toContain("56789");
    update("starting");
    expect(last().directPort).toBeUndefined();
    update("ready", target);
    expect(last().directPort).toBe(45678);

    const token = "x".repeat(32);
    const session = "s".repeat(32);
    const loginRef = "l".repeat(32);
    const reply = (nonce, status, fields) => receive({ v: 1, type: "direct-result", connectionId, nonce, status, ...fields });
    const redeem = request("redeem", token);
    const first = last().nonce;
    expect(last()).toEqual({ v: 1, connectionId, type: "direct", nonce: first, action: "redeem", token });
    const check = request("check", session);
    expect(last().nonce).not.toBe(first);
    reply(last().nonce, 403);
    reply(last().nonce, 200);
    reply(first, 200, { session, loginRef, extra: "discard" });
    expect(await check).toEqual({ status: 403 });
    expect(await redeem).toEqual({ status: 200, session, loginRef });
    const proxy = request("proxy", session);
    reply(last().nonce, 200, { permit: "bad" });
    expect(await proxy).toEqual({ status: 503 });
    expect(await request("unknown", token)).toEqual({ status: 503 });
    expect(await request("confirm", "truncated")).toEqual({ status: 503 });
    const baseline = socket.frames.length;
    const calls = Array.from({ length: 128 }, () => request("check", session));
    expect(await request("check", session)).toEqual({ status: 503 });
    expect(socket.frames.length).toBe(baseline + 128);
    expect(socket.readyState).toBe(1);
    socket.terminate();
    expect((await Promise.all(calls)).every(({ status }) => status === 503)).toBe(true);
    expect(await request("check", session)).toEqual({ status: 503 });
  }));

test("direct timeouts ignore late replies and wrong connections fail closed", () =>
  withControl(async ({ socket, welcome, receive, connectionId, request }) => {
    receive({ ...welcome, directApi: 2 });
    const token = "x".repeat(32);
    const confirm = request("confirm", token);
    const nonce = socket.frames.at(-1).message.nonce;
    expect(await confirm).toEqual({ status: 503 });
    receive({ v: 1, type: "direct-result", connectionId, nonce, status: 200 });
    expect(socket.readyState).toBe(1);
    const check = request("check", token);
    receive({ v: 1, type: "direct-result", connectionId: crypto.randomUUID(), nonce: socket.frames.at(-1).message.nonce, status: 200 });
    expect(await check).toEqual({ status: 503 });
    expect(socket.readyState).toBe(3);
  }));

test("a half-open control socket is closed and reconnects with a freshly signed ticket", async () => {
  const opened = new EventEmitter();
  const identities = [];
  class ControlSocket extends EventEmitter {
    readyState = 1;
    bufferedAmount = 0;
    constructor() {
      super();
      queueMicrotask(() => opened.emit("socket", this));
    }
    send(_frame, flushed) { flushed(); }
    ping(data, flushed) {
      flushed();
      // An unsolicited or stale pong must not keep a half-open session alive.
      queueMicrotask(() => this.emit("pong", Buffer.alloc(data.length)));
    }
    terminate() { this.readyState = 3; this.emit("close", 1006, Buffer.alloc(0)); }
  }
  const { privateKey, publicKey } = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "der" },
  });
  const workbenchId = "59091217-5ad5-4a7a-8826-9ac4bc44dfd6";
  const identity = { platformOrigin: "https://platform.example", workbenchId, bindingGeneration: 1,
    publicKey: publicKey.toString("base64url"), privateKey: privateKey.toString("base64url") };
  const expiresAt = "2099-01-01T00:00:00Z";
  const lifecycle = new AbortController();
  const run = runControl({ WebSocket: ControlSocket, identity, signal: lifecycle.signal,
    launcherVersion: "1.0.0", dshVersion: "0.2.2-rc.5", dsh: { state: () => "ready" },
    call: async (path, body) => {
      if (path === "/challenges") return { challengeId: crypto.randomUUID(), nonce: "n".repeat(42) + "A", expiresAt };
      identities.push(body.challengeId);
      return { ticket: "t".repeat(42) + "A", expiresAt };
    },
    changed: () => {},
    subscribe: () => () => {},
  });
  try {
    const [first] = await once(opened, "socket");
    const next = once(opened, "socket", { signal: AbortSignal.timeout(4000) });
    const welcome = { v: 1, type: "welcome", connectionId: crypto.randomUUID(), workbenchId, bindingGeneration: 1, heartbeatSeconds: 1 };
    first.emit("message", Buffer.from(JSON.stringify(welcome)), false);
    const [second] = await next;
    expect(first.readyState).toBe(3);
    expect(second).not.toBe(first);
    expect(new Set(identities).size).toBe(2);
  } finally {
    lifecycle.abort();
    await run;
  }
}, 6000);

test("generation conflicts stop the control loop before another challenge", async () => {
  const changes = [];
  let attempts = 0;
  const call = platformClient("https://platform.example", async () => {
    attempts++;
    return Response.json({
      requestId: crypto.randomUUID(), error: { code: "GENERATION_CHANGED", message: "Binding changed" },
    }, { status: 409 });
  });
  await runControl({ identity: { platformOrigin: "https://platform.example" }, call,
    signal: AbortSignal.timeout(150), changed: change => changes.push(change) });
  expect(attempts).toBe(1);
  expect(changes).toEqual([{ connected: false, revoked: true }]);
});

test("device responses require a trace and mutually exclusive data and error", async () => {
  const requestId = crypto.randomUUID();
  const error = { code: "GENERATION_CHANGED", message: "Changed" };
  for (const body of [{ ticket: "legacy" }, { data: {} }, { requestId, data: {}, error }]) {
    const call = platformClient("https://platform.example", async () => Response.json(body));
    await expect(call("/control-tickets", {})).rejects.toThrow("Invalid response");
  }
  for (const body of [error, { requestId, data: null, error }, { requestId, error: { code: error.code } }]) {
    const call = platformClient("https://platform.example", async () => Response.json(body, { status: 409 }));
    await expect(call("/control-tickets", {})).rejects.toMatchObject({ status: 409, code: undefined });
  }
});

test("automatic sign-in tolerates one expired challenge but exits after repeated invalid proofs", async () => {
  const origin = "https://platform.example";
  let attempts = 0;
  const call = platformClient(origin, async () => {
    attempts++;
    return Response.json({ requestId: crypto.randomUUID(), error: { code: "INVALID_PROOF", message: "Invalid proof" } },
      { status: 401 });
  });
  const signal = AbortSignal.timeout(5000);
  await runControl({ identity: { platformOrigin: origin }, call, signal, login: true, changed: () => {} });
  expect(signal.aborted).toBe(false);
  expect(attempts).toBe(3);
}, 6500);

test("a mismatched DSH reports the matching launcher without revoking device credentials", () =>
  withControl(async ({ socket, welcome, receive, changes }) => {
    receive(welcome);
    socket.emit("close", 1008, Buffer.from("dsh_version_mismatch"));
    await Bun.sleep(0);
    const status = Object.assign({}, ...changes);
    expect(status.connected).toBe(false);
    expect(status.revoked).toBeUndefined();
    expect(statusText(status, "zh")).toContain("匹配的本地启动器");
    expect(statusText(status, "en")).toContain("matching local launcher");
  }));
