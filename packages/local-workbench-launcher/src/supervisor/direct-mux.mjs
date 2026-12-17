import { WebSocket, WebSocketServer } from "ws";
import { text } from "../messages.mjs";
import { receive, send } from "../transport/channel.mjs";

const limit = 100 * 1024 * 1024;

// One DSH socket multiplexes many logical streams. Only continuations can use
// the outage grace. Keep each new stream's uplink ordered without stalling other terminals.
function forwardClient(browser, native, authorize, abort, lang) {
  const pending = new Map();
  let queued = 0;

  async function start(streamId, queue) {
    try {
      const grant = await authorize();
      if (queue.cancelled || browser.readyState !== WebSocket.OPEN || native.readyState !== WebSocket.OPEN) return;
      if (grant.status !== 200) {
        if (grant.status !== 503) return abort();
        await send(browser, JSON.stringify({ type: "error", streamId, error: {
          code: "gateway/service-unavailable", message: text("STREAM_UNAVAILABLE", lang), details: {},
        } }));
        return;
      }
      queue.started = true;
      while (queue.frames.length) {
        const data = queue.frames.shift();
        await send(native, data);
        queue.bytes -= data.byteLength;
        queued -= data.byteLength;
      }
    } finally {
      queued -= queue.bytes;
      pending.delete(streamId);
    }
  }

  receive(browser, async (data, binary) => {
    // The current native mux emits JSON text. Never give an opaque future message
    // the grace reserved for known continuation types.
    if (binary) {
      if ((await authorize()).status !== 200) return abort();
      return send(native, data, true);
    }
    const { type, streamId } = JSON.parse(data.toString("utf8"));
    if (typeof streamId !== "string" || !streamId) return abort();
    let queue = pending.get(streamId);
    if (type === "open") {
      if (queue || pending.size >= 128) return abort();
      queue = { frames: [], bytes: 0, started: false, cancelled: false };
      pending.set(streamId, queue);
    } else if (!["item", "end", "cancel"].includes(type)) return abort();
    if (!queue) return send(native, data);
    if (type === "cancel" && !queue.started) queue.cancelled = true;
    if (queue.cancelled) return;
    if (queued + data.byteLength > limit || queue.frames.length >= 1024) return abort();
    queued += data.byteLength;
    queue.bytes += data.byteLength;
    queue.frames.push(data);
    if (type === "open") void start(streamId, queue).catch(abort);
  }, abort);
}

/** Validate the native handshake before accepting the browser, then authorize complete mux messages. */
export function bridgeMux(request, socket, head, url, cookie, watch, authorize, lang) {
  const key = request.headers["sec-websocket-key"];
  const protocols = request.headers["sec-websocket-protocol"]?.split(",").map(value => value.trim()) ?? [];
  if (!/^[a-zA-Z0-9+/]{22}==$/.test(key) || request.headers["sec-websocket-version"] !== "13" ||
      protocols.length > 32 || !protocols.every(value => /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/.test(value)))
    return socket.destroy();

  url.protocol = "ws:";
  const native = new WebSocket(url, protocols, {
    headers: { cookie }, perMessageDeflate: false, handshakeTimeout: 5000, maxPayload: limit,
  });
  const abort = () => { socket.destroy(); native.terminate(); };
  native.on("error", abort);
  native.once("close", abort);
  const release = watch(abort);
  socket.once("close", () => { release?.(); native.terminate(); });
  if (!release) return abort();
  native.once("open", () => {
    if (socket.destroyed) return abort();
    const server = new WebSocketServer({ noServer: true, clientTracking: false, maxPayload: limit,
      handleProtocols: () => native.protocol || false });
    server.handleUpgrade(request, socket, head, browser => {
      browser.on("error", abort);
      browser.once("close", abort);
      receive(native, (data, binary) => send(browser, data, binary), abort);
      forwardClient(browser, native, authorize, abort, lang);
    });
  });
}
