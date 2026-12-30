import { expect, jest, test } from "bun:test";
import { createLocalTransport, type DeviceSocketState } from "../local-transport";
import type { ActiveDevice } from "@mothership/workbenches";

test("local HTTP relays only selected request headers and terminates a rotated channel", async () => {
  const origin = new URL("https://console.localhost");
  const controller = new AbortController();
  const Client = WebSocket as typeof WebSocket & (new (url: URL, options: { headers: Record<string, string> }) => WebSocket);
  let deviceSocket: WebSocket | undefined;
  let active: ActiveDevice;
  const local = createLocalTransport({
    connections: { current: id => id === active.workspaceId ? active : null },
    authorizeControl: async () => null,
    verifyControl: async () => true,
  }, origin);
  const gateway = Bun.serve<DeviceSocketState>({
    hostname: "127.0.0.1", port: 0,
    fetch: (request, server) => local.upgrade(request, server),
    websocket: { maxPayloadLength: 65536, open: local.open, message: local.message, close: local.close, drain: local.drain },
  });
  active = {
    workspaceId: crypto.randomUUID(), organizationId: crypto.randomUUID(), memberId: crypto.randomUUID(), userId: crypto.randomUUID(),
    workbenchName: "ly-mac", membershipGeneration: crypto.randomUUID(), bindingGeneration: 1, credentialEpoch: crypto.randomUUID(), originId: crypto.randomUUID(),
    connectionId: crypto.randomUUID(), signal: controller.signal, dshState: "ready",
    send: frame => {
      const open = JSON.parse(frame);
      if (open.type !== "open") return;
      const url = new URL("/api/v1/local-workbenches/data/" + open.channelId, gateway.url);
      url.protocol = "ws:";
      deviceSocket = new Client(url, { headers: { Host: origin.host, Authorization: "Bearer " + open.ticket } });
      deviceSocket.addEventListener("message", ({ data }) => {
        const message = JSON.parse(String(data));
        if (message.type !== "requestHead") return;
        expect(message.method).toBe("GET");
        expect(message.pathAndQuery).toBe("/plugins/events");
        expect(message.headers).toEqual([["accept", "text/event-stream"]]);
        deviceSocket!.send(JSON.stringify({ type: "responseHead", status: 200, headers: [["Content-Type", "text/event-stream"], ["Set-Cookie", "native-secret=1"]] }));
        deviceSocket!.send(new TextEncoder().encode("data: connected\n\n"));
      });
    },
  };
  try {
    const response = await local.request(active, new Request("https://workbench.test/plugins/events", { headers: {
      Accept: "text/event-stream", Cookie: "platform-secret=1", Authorization: "Bearer secret", Host: "platform.test",
    } }), new Headers({ Accept: "text/event-stream" }));
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toBeNull();
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: connected\n\n");
    controller.abort();
    await expect(reader.read()).rejects.toThrow();
  } finally {
    deviceSocket?.close();
    local.stop();
    await gateway.stop(true);
  }
});

test("a connected native directory picker can wait for the user past the handshake deadline", async () => {
  const origin = new URL("https://console.localhost");
  const opened = Promise.withResolvers<{ channelId: string; ticket: string }>();
  const delivered = Promise.withResolvers<void>();
  const device: ActiveDevice = {
    workspaceId: crypto.randomUUID(), organizationId: crypto.randomUUID(), memberId: crypto.randomUUID(), userId: crypto.randomUUID(),
    workbenchName: "ly-mac", membershipGeneration: crypto.randomUUID(), bindingGeneration: 1, credentialEpoch: crypto.randomUUID(),
    originId: crypto.randomUUID(), connectionId: crypto.randomUUID(), signal: new AbortController().signal, dshState: "ready",
    send(frame) { const message = JSON.parse(frame); if (message.type === "open") opened.resolve(message); },
  };
  const relay = createLocalTransport({
    connections: { current: () => device }, authorizeControl: async () => null, verifyControl: async () => true,
  }, origin);
  const pick = () => relay.request(device, new Request("https://workbench.test/api/directoryPicker/pick", {
    method: "POST", body: "{}",
  }), new Headers());
  jest.useFakeTimers();
  try {
    const response = pick();
    const { channelId, ticket } = await opened.promise;
    let state!: DeviceSocketState;
    await relay.upgrade(new Request(new URL("/api/v1/local-workbenches/data/" + channelId, origin), {
      headers: { Host: origin.host, Upgrade: "websocket", Authorization: "Bearer " + ticket },
    }), { upgrade(_request, { data }) { state = data; return true; } });
    const socket = { data: state, readyState: WebSocket.OPEN, close() {}, sendBinary: () => 1,
      sendText(frame: string) { if (JSON.parse(frame).type === "requestEnd") delivered.resolve(); return frame.length; },
    };
    relay.open(socket);
    await delivered.promise;
    const unconnected = pick();
    jest.advanceTimersByTime(15_000);
    expect((await unconnected).status).toBe(504);
    relay.message(socket, JSON.stringify({ type: "responseHead", status: 200, headers: [] }));
    relay.message(socket, Buffer.from("/selected"));
    relay.message(socket, JSON.stringify({ type: "responseEnd" }));
    const result = await response;
    expect(result.status).toBe(200);
    expect(await result.text()).toBe("/selected");
  } finally {
    relay.stop();
    jest.useRealTimers();
  }
});

test.each(["binding", "epoch"])("a stale control cannot attach after rotation of the %s or socket close", async rotation => {
  const original = {
    workspaceId: crypto.randomUUID(), organizationId: crypto.randomUUID(), memberId: crypto.randomUUID(), userId: crypto.randomUUID(),
    workbenchName: "ly-mac", membershipGeneration: crypto.randomUUID(), bindingGeneration: 1, credentialEpoch: crypto.randomUUID(), originId: crypto.randomUUID(),
  };
  const replacement = { ...original, ...(rotation === "binding" ? { bindingGeneration: 2, originId: crypto.randomUUID() } : {}),
    credentialEpoch: crypto.randomUUID() };
  const oldVerification = Promise.withResolvers<boolean>();
  const closeVerification = Promise.withResolvers<boolean>();
  let active: ActiveDevice | null = null;
  const attachOrder: string[] = [];
  const relay = createLocalTransport({
    authorizeControl: async () => null,
    verifyControl: binding => binding === original ? oldVerification.promise : binding === replacement ? Promise.resolve(true) : closeVerification.promise,
    connections: {
      current: () => active,
      attach(binding, peer) {
        attachOrder.push(binding.credentialEpoch);
        active = { ...binding, dshState: "unknown", send: peer.send, signal: new AbortController().signal, connectionId: crypto.randomUUID() };
        return active;
      },
    },
  }, new URL("https://console.example.test"));
  function socket(binding: typeof original) {
    const closed: { code?: number } = {};
    const data: DeviceSocketState = { kind: "device-control", binding };
    return { data, closed, readyState: WebSocket.OPEN as 1, sendText: (text: string) => text.length, sendBinary: () => 1,
      close(code?: number) { closed.code = code; } };
  }
  const stale = socket(original), fresh = socket(replacement);
  relay.open(stale);
  relay.open(fresh);
  await Bun.sleep(0);
  expect(attachOrder).toEqual([replacement.credentialEpoch]);
  oldVerification.resolve(true);
  await Bun.sleep(0);
  expect(attachOrder).toEqual([replacement.credentialEpoch]);
  expect(stale.closed.code).toBe(1008);
  const closed = socket({ ...replacement });
  relay.open(closed);
  relay.close(closed);
  closeVerification.resolve(true);
  await Bun.sleep(0);
  expect(attachOrder).toEqual([replacement.credentialEpoch]);
  relay.stop();
});

test("runtime responses are bound to one active control and expire on timeout or disconnect", async () => {
  const controller = new AbortController();
  let nonce = "";
  const active: ActiveDevice = {
    workspaceId: crypto.randomUUID(), organizationId: crypto.randomUUID(), memberId: crypto.randomUUID(), userId: crypto.randomUUID(),
    workbenchName: "ly-mac", membershipGeneration: crypto.randomUUID(), bindingGeneration: 1, credentialEpoch: crypto.randomUUID(),
    originId: crypto.randomUUID(), connectionId: crypto.randomUUID(), signal: controller.signal, dshState: "ready",
    send(frame) { nonce = JSON.parse(frame).nonce; },
  };
  const local = createLocalTransport({
    authorizeControl: async () => null, verifyControl: async () => true, connections: { current: () => active },
  }, new URL("https://example.test"));
  const data: DeviceSocketState = { kind: "device-control", binding: active, active };
  const socket = { data, readyState: WebSocket.OPEN as 1, sendText: () => 1, sendBinary: () => 1, close() {} };
  const send = () => local.runtime(active, "diagnostic", 50, new AbortController().signal);
  const respond = (id: string, body: string) => local.message(socket, JSON.stringify({ v: 1, type: "runtime-result",
    connectionId: active.connectionId, nonce: id, status: 200, body: { value: body } }));
  try {
    await expect(send()).rejects.toThrow();
    expect(nonce).toBe("");
    active.runtimeApi = 1;
    const late = send();
    const stale = nonce;
    await expect(late).rejects.toThrow();
    const fresh = send();
    expect(nonce).not.toBe(stale);
    respond(stale, "stale");
    respond(nonce, "fresh");
    respond(nonce, "replay");
    expect(await (await fresh).json()).toEqual({ value: "fresh" });
    const last = send();
    controller.abort();
    await expect(last).rejects.toThrow();
  } finally { local.stop(); }
});

test("a returning device with another DSH cannot publish readiness or a direct port", async () => {
  const binding = {
    workspaceId: crypto.randomUUID(), organizationId: crypto.randomUUID(), memberId: crypto.randomUUID(), userId: crypto.randomUUID(),
    workbenchName: "review", membershipGeneration: crypto.randomUUID(), bindingGeneration: 1, credentialEpoch: crypto.randomUUID(),
    originId: crypto.randomUUID(),
  };
  let active: ActiveDevice | null = null;
  let beats = 0;
  const relay = createLocalTransport({
    expectedDsh: "1.0.0", authorizeControl: async () => null, verifyControl: async () => true,
    connections: {
      current: () => active,
      attach(value, peer) {
        active = { ...value, dshState: "unknown", send: peer.send, signal: new AbortController().signal, connectionId: crypto.randomUUID() };
        return active;
      },
      heartbeat: async () => { beats++; return true; },
    },
  }, new URL("https://console.example.test"));
  try {
    for (const dshVersion of ["9.0.0", "1.0.0"]) {
      const closed: unknown[] = [];
      const data: DeviceSocketState = { kind: "device-control", binding };
      const socket = { data, readyState: WebSocket.OPEN as 1, sendText: (text: string) => text.length, sendBinary: () => 1,
        close(code?: number, reason?: string) { closed.push(code, reason); } };
      relay.open(socket);
      await Bun.sleep(0);
      relay.message(socket, JSON.stringify({ v: 1, type: "heartbeat", connectionId: data.active!.connectionId,
        launcherVersion: "1.0.0", dshState: "ready", dshVersion, directApi: 2, directPort: 4444 }));
      await Bun.sleep(0);
      expect(closed).toEqual(dshVersion === "1.0.0" ? [] : [1008, "dsh_version_mismatch"]);
      expect(beats).toBe(dshVersion === "1.0.0" ? 1 : 0);
      relay.close(socket);
    }
  } finally { relay.stop(); }
});
