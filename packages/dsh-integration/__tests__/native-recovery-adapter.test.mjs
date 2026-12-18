import { expect, test } from "bun:test";
import { installWorkbenchConnection } from "../image/appearance/connection.mjs";
import { installLocale } from "../image/locale.mjs";
import zh from "../image/locales/zh.json" with { type: "json" };
import en from "../image/locales/en.json" with { type: "json" };

/** Models only the documented Connection start/stop, state and generation contracts. */
function nativeConnection() {
  const loops = [];
  const state = { getSnapshot: () => undefined, subscribe: () => () => {} };
  const connection = { state,
    start(sinks, config) {
      const loop = { sinks, config, stopped: false, stop() { this.stopped = true; } };
      loops.push(loop);
      return loop;
    },
    reconnect() { throw Error("native infinite retry must not run beside the workbench policy"); },
  };
  return { connection, loops };
}

test("the adapter owns the native loop through public lifecycle controls and preserves readiness callbacks", async () => {
  const f = nativeConnection();
  let resets = 0, navigations = 0;
  const adapter = installWorkbenchConnection(f.connection, {
    check: async () => ({ status: 200 }), reconnect: () => navigations++, available: () => true,
  });
  const owner = f.connection.start({ onConnected: () => resets++ });
  expect(f.loops[0].config.generationReadyTimeoutMs).toBe(5000);
  f.loops[0].sinks.onConnected({ home: "/data/home" });
  expect(f.connection.state.getSnapshot()).toBe("connected");
  expect(resets).toBe(1);
  f.loops[0].sinks.onStateChange("connecting");
  expect(f.loops[0].stopped).toBe(false);
  f.loops[0].sinks.onReconnectRequested();
  expect(f.loops[0].stopped).toBe(true);
  expect(adapter.recovery.getSnapshot().status).toBe("connecting");
  f.connection.reconnect();
  expect(navigations).toBe(1);
  owner.stop();
  adapter.dispose();
});

test("workbench authorization failure stops the native loop instead of retrying an expired cookie", async () => {
  const f = nativeConnection();
  const adapter = installWorkbenchConnection(f.connection, {
    check: async () => ({ status: 401 }), reconnect() {}, available: () => true,
  });
  f.connection.start({});
  f.loops[0].sinks.onConnected({ home: "/data/home" });
  await adapter.refresh();
  expect(f.loops[0].stopped).toBe(true);
  expect(adapter.recovery.getSnapshot().status).toBe("denied");
  expect(f.connection.state.getSnapshot()).toBe("disconnected");
  adapter.dispose();
});

test("a stopped owner can be replaced and the old stop handle cannot stop the replacement", () => {
  const f = nativeConnection();
  const adapter = installWorkbenchConnection(f.connection, { check: async () => ({ status: 200 }), reconnect() {} });
  const first = f.connection.start({});
  first.stop();
  const second = f.connection.start({});
  expect(f.loops).toHaveLength(2);
  first.stop();
  expect(f.loops[1].stopped).toBe(false);
  second.stop();
  adapter.dispose();
});

test("direct mux failures follow live Locale on one socket and leave native frames untouched", () => {
  const { connection } = nativeConnection();
  const socket = new EventTarget(), sent = [], received = [];
  let language = "en", dispose, opens = 0;
  installLocale({ effect: fn => { dispose = fn(); }, locale: {
    register: () => () => {}, bind: () => key => ({ zh, en })[language][key],
  } }, "mothership.appearance");
  socket.send = data => sent.push(data);
  socket.readyState = 1;
  connection.openWebSocket = () => { opens++; return socket; };
  const adapter = installWorkbenchConnection(connection, { direct: true, check: async () => ({ status: 200 }), reconnect() {} });
  try {
    const client = connection.openWebSocket("/api/remote.mux");
    const listen = event => received.push(event.data);
    client.addEventListener("message", listen);
    const emit = data => socket.dispatchEvent(Object.assign(new Event("message"), { data }));
    const frame = (message, details = {}) => JSON.stringify({ type: "error", streamId: "first",
      error: { code: "gateway/service-unavailable", details, message } });
    client.send("original");
    emit(frame(zh.directStreamUnavailable));
    language = "zh";
    emit(frame(en.directStreamUnavailable));
    expect(received).toEqual([frame(en.directStreamUnavailable), frame(zh.directStreamUnavailable)]);
    const untouched = [frame("native failure"), frame(en.directStreamUnavailable, { endpoint: "native" }),
      JSON.stringify({ type: "item", value: frame(en.directStreamUnavailable) }), "gateway/service-unavailable", new Uint8Array(1)];
    for (const data of untouched) emit(data);
    client.removeEventListener("message", listen);
    emit(frame(en.directStreamUnavailable));
    expect(received.slice(2)).toEqual(untouched);
    expect(opens).toBe(1);
    expect(sent).toEqual(["original"]);
    socket.readyState = 3;
    expect(client.readyState).toBe(3);
  } finally { adapter.dispose(); dispose(); }
});

test("a ready frame delivered after its carrier closed cannot clear the outage deadline", () => {
  const f = nativeConnection();
  const socket = new EventTarget();
  socket.readyState = 1;
  f.connection.openWebSocket = () => socket;
  let resets = 0;
  const adapter = installWorkbenchConnection(f.connection, { check: async () => ({ status: 200 }), reconnect() {} });
  const owner = f.connection.start({ onConnected: () => resets++ });
  f.connection.openWebSocket("/api/remote.mux");
  socket.readyState = 3;
  socket.dispatchEvent(new Event("close"));
  f.loops[0].sinks.onConnected({ home: "/data/home" });
  expect(adapter.recovery.getSnapshot().status).toBe("connecting");
  expect(resets).toBe(0);
  owner.stop();
  adapter.dispose();
});
