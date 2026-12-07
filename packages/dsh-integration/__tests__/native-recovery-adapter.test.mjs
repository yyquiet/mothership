import { expect, test } from "bun:test";
import { installWorkbenchConnection } from "../image/appearance/connection.mjs";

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
