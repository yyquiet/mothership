import { expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { platformClient } from "../transport/platform.mjs";
import { runControl } from "../transport/control.mjs";

test("readiness reaches the control socket immediately and local status follows the send callback", async () => {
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
  const lifecycle = new AbortController();
  const run = runControl({ WebSocket: ControlSocket, identity, signal: lifecycle.signal,
    launcherVersion: "1.0.0", dshVersion: "0.2.2-rc.5", dsh: { state: () => state, command: async action => ({ status: 200, body: { action } }) },
    call: async (path) => path === "/challenges" ?
      { challengeId: "24416e24-c324-4676-bf39-4575155f4b85", nonce: "n".repeat(42) + "A", expiresAt } :
      { ticket: "t".repeat(42) + "A", expiresAt },
    changed: change => changes.push(change),
    subscribe: callback => { notify = callback; return () => {}; },
  });
  try {
    const [socket] = await once(opened, "socket");
    expect(socket.url.href).toBe("wss://platform.example/api/v1/local-workbenches/control");
    const welcome = { v: 1, type: "welcome", connectionId, workbenchId, bindingGeneration: 1, heartbeatSeconds: 15 };
    socket.emit("message", Buffer.from(JSON.stringify(welcome)), false);
    expect(socket.frames[0].message).toMatchObject({ type: "heartbeat", dshState: "starting", runtimeApi: 1 });
    socket.frames[0].flushed();
    state = "ready";
    notify();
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
  } finally {
    lifecycle.abort();
    await run;
  }
});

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
