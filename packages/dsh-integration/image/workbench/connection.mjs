import { createWorkbenchRecovery } from "./recovery.mjs";
import { msg } from "../locale.mjs";
import zh from "../locales/zh.json" with { type: "json" };
import en from "../locales/en.json" with { type: "json" };

// Native Gateway also uses this code. Only localize the launcher's two public
// fallback messages, at delivery time, without changing the carrier or sending a locale frame.
function directMessage(event) {
  const data = event.data;
  if (typeof data !== "string" || data.length > 4096 || !data.includes("gateway/service-unavailable")) return event;
  let frame;
  try { frame = JSON.parse(data); } catch { return event; }
  const error = frame?.error;
  if (frame?.type !== "error" || typeof frame.streamId !== "string" || error?.code !== "gateway/service-unavailable" ||
      ![zh.directStreamUnavailable, en.directStreamUnavailable].includes(error.message) ||
      !error.details || typeof error.details !== "object" || Array.isArray(error.details) || Object.keys(error.details).length) return event;
  const message = msg("directStreamUnavailable");
  if (message === error.message) return event;
  error.message = message;
  return { data: JSON.stringify(frame) };
}

/** Preserve the public ConnectionWebSocket listener contract, including removal by the original callback. */
function directSocket(socket) {
  const listeners = new WeakMap();
  return {
    get readyState() { return socket.readyState; },
    send: data => socket.send(data),
    close: (...args) => socket.close(...args),
    addEventListener(type, listener, options) {
      if (type !== "message") return socket.addEventListener(type, listener, options);
      if (!listeners.has(listener)) listeners.set(listener, event => listener(directMessage(event)));
      socket.addEventListener(type, listeners.get(listener), options);
    },
    removeEventListener(type, listener) {
      socket.removeEventListener(type, type === "message" ? listeners.get(listener) ?? listener : listener);
    },
  };
}

/** Adapts the public Connection lifecycle before Gateway starts after loader readiness; native transport and generations stay intact. */
export function installWorkbenchConnection(connection, { check, reconnect, direct = false, ...timing }) {
  const originalStart = connection.start, originalReconnect = connection.reconnect, originalOpen = connection.openWebSocket;
  const state = connection.state;
  const originalSnapshot = state.getSnapshot, originalSubscribe = state.subscribe;
  let sinks, config, owner, disposed = false, refreshing, activeSocket;
  let stopRefresh;
  const recovery = createWorkbenchRecovery({ ...timing, check,
    connect(events) {
      let active = true, loop;
      // Also replace Gateway's pre-loader socket, so every owned carrier has the loss observer below.
      sinks.onReconnectRequested?.();
      loop = originalStart({
        onConnected(host) {
          if (!active) return;
          if (activeSocket && activeSocket.readyState !== 1) { recovery.interrupted(); return; }
          events.ready();
          if (recovery.getSnapshot().status !== "connected") return;
          sinks.onConnected?.(host);
          void refresh();
        },
        onStateChange(value) {
          if (active && value !== "connected") recovery.interrupted();
        },
        onReconnectRequested() {
          // Unlike network-state notifications, this public callback runs after source cleanup.
          // Stop before the native loop opens another generation; the platform supplies the delay.
          if (active) events.lost();
        },
      }, { ...config, backoffBaseMs: 1, backoffFactor: 1, backoffMaxMs: 1, generationReadyTimeoutMs: 5000 });
      return () => { active = false; loop.stop(); };
    },
  });
  if (originalOpen) connection.openWebSocket = path => {
    const socket = originalOpen(path);
    if (path !== "/api/remote.mux") return socket;
    activeSocket = socket;
    const lost = () => { if (owner && !disposed && socket === activeSocket) recovery.interrupted(); };
    socket.addEventListener("close", lost);
    socket.addEventListener("error", lost);
    return direct ? directSocket(socket) : socket;
  };
  const connectionState = () => {
    const status = recovery.getSnapshot().status;
    return status === undefined ? undefined : status === "connected" ? "connected" : status === "connecting" ? "connecting" : "disconnected";
  };
  // Keep the same observable object: native Settings has already captured it during client assembly.
  state.getSnapshot = connectionState;
  state.subscribe = recovery.subscribe;
  let lastState;
  const unsubscribe = recovery.subscribe(() => {
    const next = connectionState();
    if (next !== "connected") { stopRefresh?.abort(); refreshing = undefined; }
    if (next !== lastState) { lastState = next; if (next !== undefined) sinks?.onStateChange?.(next); }
  });
  connection.start = (callbacks, overrides) => {
    if (owner) throw Error("Workbench connection loop is already owned");
    const token = owner = {};
    sinks = callbacks;
    config = overrides;
    recovery.start();
    return { stop() {
      if (owner !== token) return;
      owner = undefined;
      recovery.stop();
      sinks = undefined;
    } };
  };
  connection.reconnect = reconnect;
  async function refresh() {
    if (disposed || recovery.getSnapshot().status !== "connected") return;
    if (refreshing) return refreshing;
    const controller = stopRefresh = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
    const request = Promise.resolve().then(() => check(signal)).then(result => {
      if (!signal.aborted && result.status === 401) recovery.deny();
    }, () => {}).finally(() => { if (refreshing === request) refreshing = undefined; });
    return refreshing = request;
  }
  return { recovery, refresh,
    dispose() {
      disposed = true;
      stopRefresh?.abort();
      unsubscribe();
      recovery.dispose();
      connection.start = originalStart;
      connection.reconnect = originalReconnect;
      if (originalOpen) connection.openWebSocket = originalOpen;
      state.getSnapshot = originalSnapshot;
      state.subscribe = originalSubscribe;
    },
  };
}
