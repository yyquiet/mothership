import { request as sendRequest } from "node:http";
import { platformSocketUrl } from "./platform.mjs";

const metadataLimit = 16 * 1024;
const blockLimit = 64 * 1024;
const responseWindowLimit = 4 * 1024 * 1024;
const messageLimit = 100 * 1024 * 1024;
const requestHeaders = new Set(["accept", "content-type", "range", "if-none-match", "if-modified-since"]);
const excludedHeaders = new Set(["connection", "transfer-encoding", "upgrade", "set-cookie", "keep-alive",
  "proxy-authorization", "proxy-authenticate", "te", "trailer"]);

function parseMetadata(data) {
  if (data.byteLength > metadataLimit) throw new Error("Metadata too large.");
  const result = JSON.parse(data.toString("utf8"));
  if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("Invalid metadata.");
  return result;
}

/** Confines the data protocol to relative user-facing paths on the supervised DSH. */
export function localTarget(origin, path) {
  // oxlint-disable-next-line no-control-regex -- 在 URL 解析器规范化前拒绝控制字符。
  if (typeof path !== "string" || !/^\/(?!\/)/.test(path) || /[\\#\s\u0000-\u001f\u007f]/u.test(path))
    throw new Error("Invalid native route.");
  const url = new URL(path, origin);
  const pathname = decodeURIComponent(url.pathname);
  // oxlint-disable-next-line no-control-regex -- 再次检查百分号解码后的路径。
  if (url.origin !== origin || /%(?:25)*(?:2f|5c)/i.test(url.pathname) || /[\\\u0000-\u001f\u007f]/u.test(pathname) || url.searchParams.has("token") ||
    /^\/(?:__mothership|_mothership|_handoff|api\/v1\/workbench)(?:\/|$)/i.test(pathname))
    throw new Error("Reserved native route.");
  return url;
}

/** Drops untrusted browser cookies, peer headers and connection metadata. */
export function localHeaders(headers, cookie) {
  if (!Array.isArray(headers)) throw new Error("Invalid request headers.");
  const result = { cookie };
  for (const pair of headers) {
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string" || typeof pair[1] !== "string")
      throw new Error("Invalid request headers.");
    const name = pair[0].toLowerCase();
    if (requestHeaders.has(name)) result[name] = pair[1];
  }
  return result;
}

function responseHeaders(raw) {
  const pairs = [];
  const dynamic = new Set(raw.flatMap((name, index) => index % 2 === 0 && name.toLowerCase() === "connection" ?
    raw[index + 1].toLowerCase().split(",").map(value => value.trim()) : []));
  for (let i = 0; i < raw.length; i += 2) {
    const name = raw[i].toLowerCase();
    if (!excludedHeaders.has(name) && !dynamic.has(name)) pairs.push([name, raw[i + 1]]);
  }
  return pairs;
}

export function send(ws, data, binary = false) {
  return new Promise((resolve, reject) => {
    if (ws.readyState !== 1) { reject(new Error("Data connection closed.")); return; }
    ws.send(data, { binary }, (error) => error ? reject(error) : resolve());
  });
}

function sendMetadata(ws, value) {
  const data = JSON.stringify(value);
  if (Buffer.byteLength(data) > metadataLimit) throw new Error("Metadata too large.");
  return send(ws, data);
}

async function sendBlocks(ws, buffer) {
  for (let start = 0; start < buffer.length; start += blockLimit)
    await send(ws, buffer.subarray(start, start + blockLimit), true);
}

/** Processes socket frames in order and pauses reads while the destination is backpressured. */
export function receive(ws, handle, fail, limit = messageLimit) {
  let chain = Promise.resolve();
  let queued = 0;
  ws.on("message", (data, binary) => {
    if (queued + data.byteLength > limit) { fail(); return; }
    queued += data.byteLength;
    ws.pause();
    chain = chain.then(() => ws.readyState === 1 && handle(data, binary)).then(() => {
      queued -= data.byteLength;
      if (queued === 0) ws.resume();
    }).catch(fail);
  });
}

function httpChannel(peer, target, close) {
  let outbound;
  let response;
  let ended = false;
  let replied = false;
  let hasBody = false;
  let responseWindow;
  let credit = Infinity;
  let waiting;
  const stopWaiting = () => waiting?.reject(new Error("Local response interrupted."));
  const fail = () => {
    if (replied || peer.readyState !== 1) { close(); return; }
    replied = true;
    sendMetadata(peer, { type: "responseHead", status: 502, headers: [] })
      .then(() => sendMetadata(peer, { type: "responseEnd" })).then(close, close);
  };
  peer.once("close", () => { stopWaiting(); outbound?.destroy(); response?.destroy(); });
  receive(peer, async (data, binary) => {
    if (binary) {
      if (!outbound || ended || !hasBody || data.byteLength > blockLimit) throw new Error("Invalid request body frame.");
      await new Promise((resolve, reject) => outbound.write(data, (error) => error ? reject(error) : resolve()));
      return;
    }
    const frame = parseMetadata(data);
    if (frame.type === "responseCredit") {
      if (!response || !responseWindow || !Number.isSafeInteger(frame.bytes) ||
          frame.bytes <= 0 || frame.bytes > responseWindow - credit) throw new Error("Invalid response credit.");
      credit += frame.bytes;
      waiting?.resolve();
      return;
    }
    if (frame.type === "requestEnd" && outbound && !ended) {
      ended = true;
      outbound.end();
      return;
    }
    if (frame.type !== "requestHead" || outbound ||
        !["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"].includes(frame.method))
      throw new Error("Invalid request metadata.");
    if (frame.responseWindow !== undefined) {
      if (!Number.isSafeInteger(frame.responseWindow) || frame.responseWindow <= 0 || frame.responseWindow > responseWindowLimit)
        throw new Error("Invalid response window.");
      credit = responseWindow = frame.responseWindow;
    }
    hasBody = frame.method !== "GET" && frame.method !== "HEAD";
    outbound = sendRequest(localTarget(target.origin, frame.pathAndQuery), {
      method: frame.method, headers: localHeaders(frame.headers, target.cookie), agent: false,
    });
    // DSH needs headers before requestEnd to support streamed request bodies.
    outbound.flushHeaders();
    outbound.on("error", fail);
    outbound.once("response", async (incoming) => {
      response = incoming;
      replied = true;
      incoming.once("error", stopWaiting);
      try {
        await sendMetadata(peer, { type: "responseHead", status: incoming.statusCode, headers: responseHeaders(incoming.rawHeaders), responseWindow });
        for await (const chunk of incoming) {
          for (let start = 0; start < chunk.length;) {
            // A WebSocket send callback only confirms a local write, not gateway consumption.
            if (!credit) {
              if (peer.readyState !== 1 || incoming.errored) throw new Error("Local response interrupted.");
              waiting = Promise.withResolvers();
              await waiting.promise;
              waiting = undefined;
            }
            const part = chunk.subarray(start, start + Math.min(credit, blockLimit));
            credit -= part.length;
            await send(peer, part, true);
            start += part.length;
          }
        }
        await sendMetadata(peer, { type: "responseEnd" });
        close();
      } catch { close(); }
    });
  }, fail, 2 * 1024 * 1024);
}

function closeInfo(code, reason) {
  const legal = Number.isInteger(code) && (code >= 3000 && code <= 4999 ||
    code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code));
  return { code: legal ? code : 1011, reason: typeof reason === "string" && Buffer.byteLength(reason) <= 123 ? reason : "" };
}

function nativeChannel(peer, target, WebSocket, close, budget) {
  let native;
  let opened = false;
  let frame;
  let finishing = false;
  const end = async (code, reason) => {
    if (finishing) return;
    finishing = true;
    try { await sendMetadata(peer, { type: "wsClose", ...closeInfo(code, reason) }); }
    finally { close(); }
  };
  const fail = () => { void end(1011, "").catch(close); };
  peer.once("close", () => {
    if (frame) budget.used -= frame.length;
    frame = undefined;
    native?.terminate();
  });
  receive(peer, async (data, binary) => {
    if (binary) {
      if (!frame || data.byteLength > blockLimit || data.byteLength > frame.length - frame.used)
        throw new Error("Invalid WS body frame.");
      data.copy(frame.buffer, frame.used);
      frame.used += data.byteLength;
      return;
    }
    const metadata = parseMetadata(data);
    if (metadata.type === "wsOpen" && !native) {
      const url = localTarget(target.origin, metadata.pathAndQuery);
      if (url.pathname !== "/api/remote.mux" || !Array.isArray(metadata.subprotocols) ||
        metadata.subprotocols.length > 32 || !metadata.subprotocols.every(value => typeof value === "string" &&
          /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/.test(value)))
        throw new Error("Invalid native WS handshake.");
      url.protocol = "ws:";
      native = new WebSocket(url, metadata.subprotocols, {
        headers: { Cookie: target.cookie }, handshakeTimeout: 5000, maxPayload: messageLimit,
      });
      native.on("error", fail);
      native.once("open", () => {
        opened = true;
        void sendMetadata(peer, { type: "wsReady", selectedProtocol: native.protocol || null }).catch(fail);
      });
      native.once("close", (code, reason) => { void end(code, reason.toString("utf8")).catch(close); });
      receive(native, async (payload, isBinary) => {
        await sendMetadata(peer, { type: "wsMessage", kind: isBinary ? "binary" : "text", byteLength: payload.byteLength });
        await sendBlocks(peer, payload);
        await sendMetadata(peer, { type: "wsMessageEnd" });
      }, fail);
      return;
    }
    if (!opened) throw new Error("Data before native upgrade.");
    if (metadata.type === "wsClose") {
      const result = closeInfo(metadata.code, metadata.reason);
      native.close(result.code, result.reason);
      return;
    }
    if (metadata.type === "wsMessage" && !frame && ["text", "binary"].includes(metadata.kind) &&
        Number.isSafeInteger(metadata.byteLength) && metadata.byteLength >= 0 && metadata.byteLength <= messageLimit &&
        budget.used + metadata.byteLength <= budget.max) {
      budget.used += metadata.byteLength;
      frame = { length: metadata.byteLength, used: 0, buffer: Buffer.allocUnsafe(metadata.byteLength),
        binary: metadata.kind === "binary" };
      return;
    }
    if (metadata.type === "wsMessageEnd" && frame && frame.used === frame.length) {
      const complete = frame;
      frame = undefined;
      try {
        if (!complete.binary) new TextDecoder("utf-8", { fatal: true }).decode(complete.buffer);
        await send(native, complete.buffer, complete.binary);
      } finally { budget.used -= complete.length; }
      return;
    }
    throw new Error("Invalid data frame.");
  }, fail, 2 * 1024 * 1024);
}

/** Opens one platform-authorized exchange and binds it to the current native loopback listener. */
export function openChannel({ WebSocket, platform, devicePath, channel, target, budget }) {
  const url = platformSocketUrl(platform, devicePath + "/data/" + channel.channelId);
  const peer = new WebSocket(url, {
    headers: { Authorization: "Bearer " + channel.ticket }, handshakeTimeout: 5000, maxPayload: blockLimit,
  });
  const close = () => {
    if (peer.readyState === 1) peer.close();
    else if (peer.readyState === 0) peer.terminate();
  };
  peer.on("error", close);
  if (channel.kind === "http") httpChannel(peer, target, close);
  else nativeChannel(peer, target, WebSocket, close, budget);
  return peer;
}
