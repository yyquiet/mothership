import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { devicePath, encoded, PlatformError, platformSocketUrl, proof, uuid } from "./platform.mjs";

const controlLimit = 16 * 1024;

/** Opens a fresh authenticated control connection after each transient disconnect. */
export async function runControl(options) {
  const { identity, call, signal, changed, failed } = options;
  const platform = identity.platformOrigin;
  let backoff = 1000;
  let invalidProofs = 0;
  while (!signal.aborted) {
    try {
      const { ticket, expiresAt } = await call("/control-tickets", await proof(platform, call, "control", identity));
      if (!encoded(ticket, 32) || !(Date.parse(expiresAt) > Date.now())) throw new Error("Invalid platform control ticket.");
      invalidProofs = 0;
      const outcome = await connect({ ...options, platform, ticket });
      if (outcome.reason === "revoked" || outcome.reason === "replaced") {
        changed({ revoked: outcome.reason === "revoked", connected: false });
        return;
      }
      if (outcome.code === 1008 && outcome.reason === "dsh_version_mismatch") {
        // Preserve the binding and the specific diagnostic across retries.
        changed({ connected: false, controlError: { key: "DSH_VERSION_MISMATCH" } });
        backoff = 25_000;
      } else {
        if (!signal.aborted) failed?.();
        if (outcome.ready) backoff = 1000;
      }
    } catch (error) {
      if (error instanceof PlatformError && (error.status === 403 || error.code === "GENERATION_CHANGED")) {
        changed({ revoked: true, connected: false }, error);
        return;
      }
      // A machine replaced while offline receives INVALID_PROOF on a fresh login.
      // Allow a challenge to expire, but don't leave an unattended process retrying a stale key.
      invalidProofs = error instanceof PlatformError && error.status === 401 && error.code === "INVALID_PROOF" ? invalidProofs + 1 : 0;
      if (!signal.aborted) failed?.(error);
      if (options.login && invalidProofs >= 3) {
        changed({ revoked: true, connected: false }, error);
        return;
      }
    }
    changed({ connected: false });
    if (signal.aborted) break;
    await sleep(backoff * (0.8 + Math.random() * 0.4), undefined, { signal }).catch(() => {});
    backoff = Math.min(backoff * 2, 25_000);
  }
}

function connect({ WebSocket, platform, ticket, identity, dsh, launcherVersion, dshVersion, signal,
  changed, subscribe, restart, directPort }) {
  return new Promise((resolve) => {
    const url = platformSocketUrl(platform, devicePath + "/control");
    const ws = new WebSocket(url, { headers: { Authorization: "Bearer " + ticket }, handshakeTimeout: 5000, maxPayload: controlLimit });
    let connectionId;
    let heartbeatTimer;
    let pingTimer;
    let pongTimer;
    let expectedPong;
    let heartbeatSeconds = 15;
    let lastState;
    let lastPort;
    let directEnabled = false;
    const pending = new Map();
    let unsubscribe;
    let lastTick = 0;
    const stop = () => ws.terminate();
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    const watchdog = setTimeout(stop, 8000);
    const send = (type, value, sent) => {
      if (ws.readyState !== 1 || ws.bufferedAmount > controlLimit) { stop(); return; }
      ws.send(JSON.stringify({ v: 1, type, connectionId, ...value }), error => { if (error) stop(); else sent?.(); });
    };
    // Requests are never replayed on reconnect. Keep room for heartbeat and relay traffic.
    async function request(action, token) {
      if (!directEnabled || signal.aborted || ws.readyState !== 1 || ws.bufferedAmount > controlLimit - 512 ||
          pending.size >= 128 || !["redeem", "confirm", "check", "proxy"].includes(action) || !encoded(token, 24))
        return { status: 503 };
      const nonce = randomUUID();
      return new Promise(resolve => {
        const finish = (reply = { status: 503 }) => {
          clearTimeout(timer);
          pending.delete(nonce);
          resolve(reply);
        };
        const timer = setTimeout(finish, 3000);
        pending.set(nonce, finish);
        try { send("direct", { nonce, action, token }); }
        catch { finish(); }
      });
    }
    function ping() {
      if (ws.readyState !== 1) { stop(); return; }
      expectedPong = randomBytes(12);
      pongTimer = setTimeout(stop, Math.min(10_000, heartbeatSeconds * 1000));
      ws.ping(expectedPong, error => { if (error) stop(); });
    }
    function heartbeat() {
      const dshState = dsh.state();
      const port = directEnabled && dshState === "ready" && dsh.target?.() &&
        Number.isInteger(directPort) && directPort >= 1024 && directPort <= 65535 ? directPort : undefined;
      if (lastState === dshState && lastPort === port && Date.now() - lastTick < heartbeatSeconds * 1000 - 100) return;
      lastState = dshState;
      lastPort = port;
      lastTick = Date.now();
      send("heartbeat", { dshState, launcherVersion, dshVersion, runtimeApi: 1, runtimeSigned: !!dsh.signed,
        ...(directEnabled ? { directApi: 2, directPort: port, directUnavailable: !directPort } : {}) }, () => {
        if (ws.readyState === 1) changed({ connected: true, dshState });
      });
    }
    ws.on("pong", value => {
      if (!expectedPong?.equals(value)) return;
      expectedPong = undefined;
      clearTimeout(pongTimer);
      pingTimer = setTimeout(ping, Math.min(15_000, heartbeatSeconds * 1000));
    });
    ws.on("error", () => {});
    ws.on("close", (code, reason) => {
      clearTimeout(watchdog);
      clearInterval(heartbeatTimer);
      clearTimeout(pingTimer);
      clearTimeout(pongTimer);
      directEnabled = false;
      for (const finish of pending.values()) finish();
      unsubscribe?.();
      signal.removeEventListener("abort", stop);
      dsh.reset?.();
      changed({ connected: false });
      resolve({ code, reason: reason.toString("utf8"), ready: !!connectionId });
    });
    ws.on("message", (data, binary) => {
      try {
        if (binary || data.byteLength > controlLimit) throw new Error("Invalid control frame.");
        const message = JSON.parse(data.toString("utf8"));
        if (message?.v !== 1) throw new Error("Invalid control version.");
        if (!connectionId) {
          if (message.type !== "welcome" || !uuid(message.connectionId) || message.workbenchId !== identity.workbenchId ||
              message.bindingGeneration !== identity.bindingGeneration || !Number.isSafeInteger(message.heartbeatSeconds) ||
              message.heartbeatSeconds < 1 || message.heartbeatSeconds > 30) throw new Error("Unexpected control greeting.");
          connectionId = message.connectionId;
          heartbeatSeconds = message.heartbeatSeconds;
          clearTimeout(watchdog);
          directEnabled = message.directApi === 2;
          unsubscribe = subscribe(heartbeat, request);
          heartbeat();
          heartbeatTimer = setInterval(heartbeat, 500);
          ping();
          return;
        }
        if (message.type === "cancel" && uuid(message.channelId)) {
          dsh.cancel(message.channelId);
          return;
        }
        if (message.connectionId !== connectionId) throw new Error("Control source mismatch.");
        if (directEnabled && message.type === "direct-result" && uuid(message.nonce)) {
          const finish = pending.get(message.nonce);
          if (!finish) return; // Late timeout or duplicate.
          const { status, session, loginRef, expiresAt, context, proxyOrigin, permit } = message;
          if (!Number.isInteger(status) || status < 200 || status > 599) finish();
          else if (status !== 200) finish({ status });
          else if ([session, loginRef, permit].some(value => value !== undefined && !encoded(value, 24))) finish();
          else finish({ status, session, loginRef, expiresAt, context, proxyOrigin, permit });
          return;
        }
        if (message.type === "open" && uuid(message.channelId) && encoded(message.ticket, 32) &&
            ["http", "native-ws"].includes(message.kind) && Date.parse(message.expiresAt) > Date.now()) {
          dsh.open(message);
          return;
        }
        if (message.type === "runtime" && uuid(message.nonce) && message.bindingGeneration === identity.bindingGeneration &&
            ["diagnostic", "update", "restart"].includes(message.action) && !signal.aborted) {
          const reply = ({ status, body }) => send("runtime-result", { nonce: message.nonce, status, body });
          void dsh.command(message.action, message.body).then(reply, () => reply({ status: 503, body: { code: "START_FAILED" } }));
          return;
        }
        if (message.type === "restart" && uuid(message.operationId) && message.bindingGeneration === identity.bindingGeneration) {
          const reply = (result, diagnosticCode) => {
            if (ws.readyState !== 1) return;
            send("restart-result", { operationId: message.operationId, result, ...(diagnosticCode ? { diagnosticCode } : {}) });
          };
          void restart(message.operationId, reply).catch(() => reply("failed", "NATIVE_RESTART_FAILED"));
          return;
        }
        throw new Error("Unexpected control operation.");
      } catch { stop(); }
    });
  });
}
