import type { ServerWebSocket } from "bun";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { dshDirectoryPickerPath } from "@mothership/dsh-integration/contracts";
import type { ActiveDevice, LocalBinding } from "@mothership/workbenches";

const base = "/api/v1/local-workbenches";
const metadataLimit = 16 * 1024;
const blockSize = 64 * 1024;
const nativeLimit = 100 * 1024 * 1024;
const nativeGlobalLimit = 3 * nativeLimit;
const httpBufferLimit = 4 * 1024 * 1024;
const deadlineMs = 10_000;
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/;
const runtimeStatuses = new Set([200, 202, 400, 409, 503]);
const noBody = new Set([204, 205, 304]);
const deniedHeaders = new Set(["authorization", "connection", "content-length", "cookie", "keep-alive", "proxy-authenticate",
  "proxy-authorization", "server", "set-cookie", "te", "trailer", "transfer-encoding", "upgrade"]);
type Json = Record<string, unknown>;
type Frame = string | Buffer;
type Cancel = "client_closed" | "timeout" | "replaced" | "revoked";
type Send = (frame: string) => void;

type Connections = {
  current(workspaceId: string): ActiveDevice | null;
  attach(binding: LocalBinding, peer: { send: Send; close(code: number, reason: string): void }): ActiveDevice;
  detach(device: ActiveDevice): void;
  heartbeat(device: ActiveDevice, state: "starting" | "ready" | "failed", runtimeApi?: 1, runtimeSigned?: boolean, direct?: ActiveDevice["direct"], launcherVersion?: string): Promise<boolean>;
};
type Acknowledgement = { operationId: string; result: "accepted" | "ready" | "failed"; diagnosticCode?: string };
export type LocalDeviceTransportOptions = {
  expectedDsh?: string;
  connections: Pick<Connections, "current"> & Partial<Omit<Connections, "current">>;
  authorizeControl(request: Request): Promise<LocalBinding | null>;
  verifyControl(binding: LocalBinding): Promise<boolean>;
  direct?(device: ActiveDevice, action: "redeem" | "confirm" | "check" | "proxy", token: string): Promise<{ status: number }>;
  acknowledgeRestart?(device: ActiveDevice, result: Acknowledgement): Promise<void>;
};
type DeviceSocket = Pick<ServerWebSocket<DeviceSocketState>, "readyState" | "sendText" | "sendBinary" | "close">;
export type DeviceSocketState =
  | { kind: "device-control"; binding: LocalBinding; active?: ActiveDevice; queue?: Promise<void>; pending?: number; pendingDirect?: number }
  | { kind: "device-data"; channel: Channel };

type Channel = {
  id: string; device: ActiveDevice; token: Buffer; expires: number; consumed: boolean; closed: boolean;
  socket?: DeviceSocket; timer: ReturnType<typeof setTimeout>;
  receive(frame: Frame): void;
  ended(error: RelayError): void;
  opened?: (socket: DeviceSocket) => void;
  drain?: () => void;
  cleanup(): void;
};

/** Maps relay admission, expiry and upstream failures to browser responses. */
export class RelayError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** Compare the authorization period as well as the stable browser origin. */
export function sameLocalBinding(a: LocalBinding, b: LocalBinding) {
  return a.workspaceId === b.workspaceId && a.organizationId === b.organizationId && a.memberId === b.memberId &&
    a.userId === b.userId && a.membershipGeneration === b.membershipGeneration && a.originId === b.originId &&
    a.bindingGeneration === b.bindingGeneration && a.credentialEpoch === b.credentialEpoch;
}

function readJson(frame: Frame): Json {
  if (typeof frame !== "string" || Buffer.byteLength(frame) > metadataLimit) throw new RelayError(502, "Invalid metadata frame");
  const value: unknown = JSON.parse(frame);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new RelayError(502, "Invalid metadata frame");
  return value as Json;
}

function closeFrame(code: unknown, reason: unknown) {
  const valid = typeof code === "number" && Number.isInteger(code) &&
    (code >= 3000 && code <= 4999 || code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code));
  return { code: valid ? code : 1001, reason: typeof reason === "string" && Buffer.byteLength(reason) <= 123 ? reason : "" };
}

function responseHeaders(headers: unknown) {
  if (!Array.isArray(headers)) throw new RelayError(502, "Invalid response headers");
  const output = new Headers();
  const pairs: [string, string][] = [];
  for (const pair of headers) {
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string" || typeof pair[1] !== "string")
      throw new RelayError(502, "Invalid response header");
    pairs.push([pair[0].toLowerCase(), pair[1]]);
  }
  const hopHeaders = new Set(pairs.filter(([name]) => name === "connection").flatMap(([, value]) =>
    value.split(",").map(part => part.trim().toLowerCase())));
  for (const [name, value] of pairs) {
    if (!deniedHeaders.has(name) && !hopHeaders.has(name) && !name.startsWith("x-mothership-")) output.append(name, value);
  }
  return output;
}

/** Inbound device sockets can service only authorized browser requests on a current local binding. */
export function createLocalTransport(options: LocalDeviceTransportOptions, platformOrigin: URL) {
  const channels = new Map<string, Channel>();
  const controls = new Set<DeviceSocket>();
  const runtimeCalls = new Map<string, { device: ActiveDevice; finish(response?: Response): void }>();
  let stopping = false;
  let nativeBytes = 0;

  function reserveNative(bytes: number) {
    const cost = Math.max(bytes, 64);
    if (nativeBytes + cost > nativeGlobalLimit) throw new RelayError(429, "Native data channels are busy");
    nativeBytes += cost;
    return () => { nativeBytes -= cost; };
  }
  const current = (device: ActiveDevice) => {
    const candidate = options.connections.current(device.workspaceId);
    return !device.signal.aborted && candidate?.connectionId === device.connectionId && sameLocalBinding(candidate, device);
  };

  function finish(channel: Channel, error?: RelayError, cancel?: Cancel) {
    if (channel.closed) return;
    channel.closed = true;
    channels.delete(channel.id);
    clearTimeout(channel.timer);
    channel.cleanup();
    // Unblock any producer paused on Bun's WebSocket drain event.
    channel.drain?.();
    channel.socket?.close(error ? 1011 : 1000);
    if (cancel && current(channel.device)) {
      try { channel.device.send(JSON.stringify({ v: 1, type: "cancel", channelId: channel.id, reason: cancel })); }
      catch { /* The controller may have stopped between the registry check and the send. */ }
    }
    if (error) channel.ended(error);
  }

  function reserve(device: ActiveDevice, kind: "http" | "native-ws", hooks: Pick<Channel, "receive" | "ended" | "opened">, signal: AbortSignal) {
    if (stopping || !current(device)) throw new RelayError(503, "Local device is offline");
    if (signal.aborted) throw new RelayError(499, "Request cancelled");
    const own = [...channels.values()].filter(channel => channel.device.connectionId === device.connectionId);
    if (own.filter(channel => !channel.consumed).length >= 32 || own.length >= 64 || channels.size >= 512)
      throw new RelayError(429, "Local device is busy");
    const id = crypto.randomUUID(), token = randomBytes(32), expires = Date.now() + deadlineMs;
    const abort = () => finish(channel, new RelayError(499, "Request cancelled"), "client_closed");
    const revoke = () => finish(channel, new RelayError(503, "Local device disconnected"), "revoked");
    const channel: Channel = { ...hooks, id, token, expires, device, consumed: false, closed: false,
      timer: setTimeout(() => finish(channel, new RelayError(504, "Local transport handshake timed out"), "timeout"), deadlineMs),
      cleanup() { signal.removeEventListener("abort", abort); device.signal.removeEventListener("abort", revoke); },
    };
    channels.set(id, channel);
    signal.addEventListener("abort", abort, { once: true });
    device.signal.addEventListener("abort", revoke, { once: true });
    try {
      device.send(JSON.stringify({ v: 1, type: "open", kind, channelId: id, connectionId: device.connectionId,
        ticket: token.toString("base64url"), expiresAt: new Date(expires).toISOString() }));
    } catch { finish(channel, new RelayError(503, "Local device is offline")); }
    return channel;
  }

  async function send(channel: Channel, frame: string | Uint8Array) {
    if (channel.closed || !current(channel.device) || !channel.socket) throw new RelayError(503, "Local device disconnected");
    if (typeof frame === "string" && Buffer.byteLength(frame) > metadataLimit) throw new RelayError(400, "Request metadata is too large");
    const written = typeof frame === "string" ? channel.socket.sendText(frame) : channel.socket.sendBinary(frame);
    if (written === 0) throw new RelayError(502, "Local transport write failed");
    if (written === -1) await new Promise<void>(resolve => { channel.drain = resolve; });
  }

  async function sendBytes(channel: Channel, bytes: Uint8Array) {
    for (let offset = 0; offset < bytes.length; offset += blockSize) {
      await send(channel, bytes.subarray(offset, offset + blockSize));
    }
  }

  return {
    /** One nonce per delivery. A late reply can never satisfy another request, including a retry of the same operation. */
    async runtime(device: ActiveDevice, action: "diagnostic" | "update" | "restart", timeout: number, signal: AbortSignal, body?: unknown) {
      if (stopping || !current(device) || device.runtimeApi !== 1 || signal.aborted)
        throw new RelayError(503, "Device runtime unavailable");
      if (runtimeCalls.size >= 512 || [...runtimeCalls.values()].filter(call => call.device === device).length >= 8)
        throw new RelayError(429, "Device runtime busy");
      const nonce = crypto.randomUUID();
      const result = Promise.withResolvers<Response>();
      const abort = () => finish();
      const timer = setTimeout(abort, timeout);
      function finish(response?: Response) {
        if (!runtimeCalls.delete(nonce)) return;
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        device.signal.removeEventListener("abort", abort);
        if (response) result.resolve(response);
        else result.reject(new RelayError(503, "Device runtime unavailable"));
      }
      runtimeCalls.set(nonce, { device, finish });
      signal.addEventListener("abort", abort, { once: true });
      device.signal.addEventListener("abort", abort, { once: true });
      try {
        device.send(JSON.stringify({ v: 1, type: "runtime", connectionId: device.connectionId,
          bindingGeneration: device.bindingGeneration, nonce, action, body }));
      } catch { finish(); }
      return result.promise;
    },
    matches(path: string) { return path === base + "/control" || path.startsWith(base + "/data/"); },
    async upgrade(request: Request, server: { upgrade(request: Request, options: { data: DeviceSocketState }): boolean }) {
      const url = new URL(request.url);
      if (stopping || request.headers.get("host") !== platformOrigin.host || request.headers.has("origin") ||
          request.method !== "GET" || request.headers.get("upgrade")?.toLowerCase() !== "websocket" || url.search)
        return new Response(null, { status: 404 });
      if (url.pathname === base + "/control") {
        try {
          const binding = await options.authorizeControl(request);
          if (!binding) return new Response(null, { status: 401 });
          return server.upgrade(request, { data: { kind: "device-control", binding } }) ? undefined : new Response(null, { status: 400 });
        } catch { return new Response(null, { status: 503 }); }
      }
      const id = url.pathname.slice((base + "/data/").length);
      if (!url.pathname.startsWith(base + "/data/") || !uuid.test(id)) return new Response(null, { status: 404 });
      const token = request.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
      const channel = channels.get(id);
      const decoded = token ? Buffer.from(token, "base64url") : null;
      if (!channel || !decoded || decoded.toString("base64url") !== token || channel.consumed || channel.expires <= Date.now() ||
          !timingSafeEqual(decoded, channel.token) || !current(channel.device))
        return new Response(null, { status: 401 });
      channel.consumed = true;
      if (server.upgrade(request, { data: { kind: "device-data", channel } })) return;
      finish(channel, new RelayError(502, "Invalid local data upgrade"));
      return new Response(null, { status: 400 });
    },
    open(socket: DeviceSocket & { data: DeviceSocketState }) {
      const state = socket.data;
      if (state.kind === "device-data") {
        if (state.channel.closed || !current(state.channel.device)) { socket.close(1008); return; }
        state.channel.socket = socket;
        state.channel.opened?.(socket);
        return;
      }
      const attach = options.connections.attach;
      if (stopping || !attach) { socket.close(1008); return; }
      const original = options.connections.current(state.binding.workspaceId);
      controls.add(socket);
      const stillOpen = () => !stopping && controls.has(socket) && socket.readyState === WebSocket.OPEN;
      // The HTTP ticket check can finish before a new pairing commits. Recheck
      // after the upgrade and prevent a stale answer from evicting a newer source.
      void options.verifyControl(state.binding).then(valid => {
        if (!stillOpen()) return;
        const latest = options.connections.current(state.binding.workspaceId);
        if (!valid || latest && (latest.bindingGeneration > state.binding.bindingGeneration ||
          latest !== original && !sameLocalBinding(latest, state.binding))) {
          socket.close(1008, "revoked");
          return;
        }
        const peer = {
          send(frame: string) { if (socket.sendText(frame) === 0) throw new Error("Device socket closed"); },
          close(code: number, reason: string) { socket.close(code, reason); },
        };
        const active = attach(state.binding, peer);
        state.active = active;
        peer.send(JSON.stringify({ v: 1, type: "welcome", connectionId: active.connectionId,
          workbenchId: active.workspaceId, bindingGeneration: active.bindingGeneration, heartbeatSeconds: 15,
          ...(options.direct ? { directApi: 2 } : {}) }));
      }).catch(() => { if (stillOpen()) socket.close(1011); });
    },
    message(socket: DeviceSocket & { data: DeviceSocketState }, frame: Frame) {
      const state = socket.data;
      if (state.kind === "device-data") {
        if (state.channel.closed) return;
        try {
          if (!current(state.channel.device)) throw new RelayError(503, "Local device disconnected");
          state.channel.receive(frame);
        } catch (error) { finish(state.channel, error instanceof RelayError ? error : new RelayError(502, "Invalid local data frame")); }
        return;
      }
      const active = state.active;
      if (!active || !current(active) || (state.pending ?? 0) >= 16) { socket.close(1008); return; }
      let task: () => Promise<boolean | void>;
      try {
        const input = readJson(frame);
        if (input.v !== 1 || input.connectionId !== active.connectionId) { socket.close(1008); return; }
        if (input.type === "heartbeat" && options.connections.heartbeat &&
            (input.dshState === "starting" || input.dshState === "ready" || input.dshState === "failed") &&
            typeof input.launcherVersion === "string" && typeof input.dshVersion === "string") {
          if (options.expectedDsh && input.dshVersion !== options.expectedDsh) {
            socket.close(1008, "dsh_version_mismatch");
            return;
          }
          const dshState = input.dshState;
          const launcherVersion = input.launcherVersion.length <= 256 ? input.launcherVersion : undefined;
          const port = input.directPort;
          if (port !== undefined && (typeof port !== "number" || !Number.isInteger(port) || port < 1024 || port > 65535)) {
            socket.close(1008);
            return;
          }
          const direct = options.direct && input.directApi === 2 ? { port, unavailable: input.directUnavailable === true } : undefined;
          task = () => options.connections.heartbeat!(active, dshState, input.runtimeApi === 1 ? 1 : undefined,
            input.runtimeSigned === undefined ? undefined : input.runtimeSigned === true, direct, launcherVersion);
        } else if (input.type === "direct" && options.direct && typeof input.nonce === "string" && uuid.test(input.nonce) &&
            typeof input.token === "string" && /^[A-Za-z0-9_-]{32}$/.test(input.token) &&
            (input.action === "redeem" || input.action === "confirm" || input.action === "check" || input.action === "proxy")) {
          // A page can load many resources concurrently. Keep their checks outside the ordered heartbeat queue.
          const reply = (result: { status: number }) => {
            if (current(active)) active.send(JSON.stringify({ v: 1, type: "direct-result",
              connectionId: active.connectionId, nonce: input.nonce, ...result }));
          };
          if ((state.pendingDirect ?? 0) >= 128) { reply({ status: 503 }); return; }
          state.pendingDirect = (state.pendingDirect ?? 0) + 1;
          void options.direct(active, input.action, input.token)
            .then(reply, () => reply({ status: 503 }))
            .catch(() => socket.close(1011))
            .finally(() => { state.pendingDirect!--; });
          return;
        } else if (input.type === "runtime-result" && typeof input.nonce === "string" && uuid.test(input.nonce)) {
          const call = runtimeCalls.get(input.nonce);
          // The request may already have timed out while the device prepared its reply.
          if (!call || call.device !== active) return;
          const { status, body } = input;
          task = async () => {
            if (active.runtimeApi !== 1 || typeof status !== "number" || !runtimeStatuses.has(status) ||
                !body || typeof body !== "object" || Array.isArray(body)) call.finish();
            else call.finish(Response.json(body, { status }));
          };
        } else if (input.type === "restart-result" && options.acknowledgeRestart &&
            typeof input.operationId === "string" && uuid.test(input.operationId) &&
            (input.result === "accepted" || input.result === "ready" || input.result === "failed") &&
            (input.diagnosticCode === undefined || typeof input.diagnosticCode === "string" && /^[A-Z0-9_]{1,64}$/.test(input.diagnosticCode))) {
          const result = { operationId: input.operationId, result: input.result, diagnosticCode: input.diagnosticCode } satisfies Acknowledgement;
          task = () => options.acknowledgeRestart!(active, result);
        } else { socket.close(1008); return; }
      } catch { socket.close(1008); return; }
      state.pending = (state.pending ?? 0) + 1;
      state.queue = (state.queue ?? Promise.resolve()).then(async () => {
        if (current(active) && await task() === false) socket.close(1008);
      }).catch(() => { socket.close(1011); }).finally(() => { state.pending!--; });
    },
    drain(socket: { data: DeviceSocketState }) {
      if (socket.data.kind !== "device-data") return;
      const channel = socket.data.channel;
      const resolve = channel.drain;
      channel.drain = undefined;
      resolve?.();
    },
    close(socket: DeviceSocket & { data: DeviceSocketState }) {
      const state = socket.data;
      if (state.kind === "device-data") finish(state.channel, new RelayError(502, "Local data channel closed"));
      else {
        controls.delete(socket);
        if (state.active) options.connections.detach?.(state.active);
      }
    },
    async request(device: ActiveDevice, request: Request, headers: Headers, payload: string | ReadableStream<Uint8Array> | null = request.body) {
      const url = new URL(request.url);
      if (!["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"].includes(request.method))
        return new Response(null, { status: 405 });
      let channel: Channel;
      let output: ReadableStreamDefaultController<Uint8Array> | undefined;
      let responseStarted = false, responseBodyAllowed = false;
      let credit: number | undefined;
      let bodyReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      const head = Promise.withResolvers<Response>();
      const body = new ReadableStream<Uint8Array>({
        start(controller) { output = controller; },
        pull(controller) {
          if (credit === undefined || channel.closed) return;
          // Free queue space also covers frames still in flight. Only return consumed bytes, in batches.
          const bytes = (controller.desiredSize ?? 0) - credit;
          if (bytes < httpBufferLimit / 2) return;
          credit += bytes;
          // An early HTTP response can overlap upload. Leave the socket drain waiter to the uploader.
          if (!current(device) || !channel.socket?.sendText(JSON.stringify({ type: "responseCredit", bytes })))
            finish(channel, new RelayError(502, "Local response credit delivery failed"));
        },
        cancel() { finish(channel, new RelayError(499, "Request cancelled"), "client_closed"); },
      }, { highWaterMark: httpBufferLimit, size: bytes => bytes?.byteLength ?? 0 });
      try {
        channel = reserve(device, "http", {
          opened() {
            const upload = async () => {
              await send(channel, JSON.stringify({ type: "requestHead", method: request.method, pathAndQuery: url.pathname + url.search,
                headers: Array.from(headers), responseWindow: httpBufferLimit }));
              if (typeof payload === "string") await sendBytes(channel, new TextEncoder().encode(payload));
              else if (payload) {
                bodyReader = payload.getReader();
                try {
                  for (;;) {
                    const part = await bodyReader.read();
                    if (part.done) break;
                    await sendBytes(channel, part.value);
                  }
                } finally { bodyReader.releaseLock(); bodyReader = undefined; }
              }
              if (channel.closed) return;
              // The native chooser sends no response headers while the user is choosing a folder.
              if (request.method === "POST" && url.pathname === dshDirectoryPickerPath) clearTimeout(channel.timer);
              await send(channel, JSON.stringify({ type: "requestEnd" }));
            };
            void upload().catch(error => {
              if (!channel.closed) finish(channel, error instanceof RelayError ? error : new RelayError(502, "Local upload failed"));
            });
          },
          receive(frame) {
            if (typeof frame !== "string") {
              if (!responseBodyAllowed || !frame.byteLength || frame.byteLength > blockSize ||
                  (output?.desiredSize ?? 0) < frame.byteLength || credit !== undefined && frame.byteLength > credit)
                throw new RelayError(502, "Local HTTP response exceeded its buffer budget or sent invalid data");
              if (credit !== undefined) credit -= frame.byteLength;
              output!.enqueue(Uint8Array.from(frame));
              return;
            }
            const input = readJson(frame);
            if (!responseStarted && input.type === "responseHead" && typeof input.status === "number" &&
                Number.isInteger(input.status) && input.status >= 200 && input.status <= 599) {
              const headers = responseHeaders(input.headers);
              // Older runtimes ignore the offer and cannot accept additional control frames.
              if (input.responseWindow !== undefined && input.responseWindow !== httpBufferLimit)
                throw new RelayError(502, "Invalid local HTTP response window");
              if (input.responseWindow === httpBufferLimit) credit = httpBufferLimit;
              responseBodyAllowed = request.method !== "HEAD" && !noBody.has(input.status);
              const response = new Response(responseBodyAllowed ? body : null, { status: input.status, headers });
              responseStarted = true;
              clearTimeout(channel.timer);
              head.resolve(response);
            } else if (responseStarted && input.type === "responseEnd") {
              output?.close();
              void bodyReader?.cancel().catch(() => {});
              finish(channel);
            } else throw new RelayError(502, "Unexpected local HTTP frame");
          },
          ended(error) {
            void bodyReader?.cancel().catch(() => {});
            if (!responseStarted) head.reject(error);
            output?.error(error);
          },
        }, request.signal);
        return await head.promise;
      } catch (error) {
        return new Response("Local workspace connection unavailable", { status: error instanceof RelayError ? error.status : 502 });
      }
    },
    async stream(device: ActiveDevice, url: URL, protocols: string[], signal: AbortSignal) {
      type Listener = (frame: string | Uint8Array) => void;
      const result = Promise.withResolvers<{ protocol: string; attach(receive: Listener, close: (code: number, reason: string) => void): void;
        send(frame: Frame): void; close(code?: number, reason?: string): void }>();
      let receiveMessage: Listener | undefined, onClose: ((code: number, reason: string) => void) | undefined;
      let channel: Channel;
      let ready = false;
      let inbound: { kind: "text" | "binary"; bytes: Uint8Array; offset: number; release(): void } | undefined;
      const beforeAttach: { data: string | Uint8Array; release(): void }[] = [];
      let pendingSize = 0, queueSize = 0;
      let sends = Promise.resolve();
      function releaseIncoming() {
        inbound?.release();
        inbound = undefined;
        for (const buffered of beforeAttach) buffered.release();
        beforeAttach.length = 0;
      }
      const end = () => finish(channel, new RelayError(499, "Native socket closed"), "client_closed");
      channel = reserve(device, "native-ws", {
        opened() {
          void send(channel, JSON.stringify({ type: "wsOpen", pathAndQuery: url.pathname + url.search, subprotocols: protocols }))
            .catch(() => finish(channel, new RelayError(502, "Local socket open failed")));
        },
        receive(frame) {
          if (typeof frame !== "string") {
            if (!inbound || frame.byteLength > blockSize || inbound.offset + frame.byteLength > inbound.bytes.length)
              throw new RelayError(502, "Invalid local native data");
            inbound.bytes.set(frame, inbound.offset);
            inbound.offset += frame.byteLength;
            return;
          }
          const input = readJson(frame);
          if (!ready && input.type === "wsReady" && (input.selectedProtocol === null ||
              typeof input.selectedProtocol === "string" && protocols.includes(input.selectedProtocol))) {
            ready = true;
            clearTimeout(channel.timer);
            result.resolve({
              protocol: typeof input.selectedProtocol === "string" ? input.selectedProtocol : "",
              attach(listener, close) {
                if (channel.closed) { close(1001, ""); return; }
                receiveMessage = listener;
                onClose = close;
                try { for (const queued of beforeAttach) listener(queued.data); }
                finally {
                  for (const queued of beforeAttach) queued.release();
                  beforeAttach.length = 0;
                }
              },
              send(frame) {
                const byteLength = typeof frame === "string" ? Buffer.byteLength(frame) : frame.byteLength;
                const cost = Math.max(byteLength, 64);
                if (byteLength > nativeLimit || queueSize + cost > nativeLimit) { end(); return; }
                let release: () => void;
                try { release = reserveNative(byteLength); } catch { end(); return; }
                const bytes = typeof frame === "string" ? new TextEncoder().encode(frame) : Uint8Array.from(frame);
                queueSize += cost;
                sends = sends.then(async () => {
                  await send(channel, JSON.stringify({ type: "wsMessage", kind: typeof frame === "string" ? "text" : "binary", byteLength: bytes.byteLength }));
                  await sendBytes(channel, bytes);
                  await send(channel, JSON.stringify({ type: "wsMessageEnd" }));
                }).catch(() => end()).finally(() => { queueSize -= cost; release(); });
              },
              close(code, reason) {
                if (channel.closed || !code) { end(); return; }
                // Close notifications are best-effort; closing the tunnel also terminates the local native socket.
                try { channel.socket?.sendText(JSON.stringify({ type: "wsClose", ...closeFrame(code, reason) })); }
                finally { end(); }
              },
            });
          } else if (ready && !inbound && input.type === "wsMessage" && (input.kind === "text" || input.kind === "binary") &&
              typeof input.byteLength === "number" && Number.isInteger(input.byteLength) && input.byteLength >= 0 && input.byteLength <= nativeLimit) {
            const release = reserveNative(input.byteLength);
            inbound = { kind: input.kind, bytes: new Uint8Array(input.byteLength), offset: 0, release };
          } else if (inbound && input.type === "wsMessageEnd" && inbound.offset === inbound.bytes.length) {
            const output = inbound.kind === "text" ? new TextDecoder("utf-8", { fatal: true }).decode(inbound.bytes) : inbound.bytes;
            const cost = Math.max(inbound.bytes.length, 64);
            const release = inbound.release;
            inbound = undefined;
            if (receiveMessage) {
              try { receiveMessage(output); } finally { release(); }
            } else if (pendingSize + cost > nativeLimit) {
              release();
              throw new RelayError(502, "Native response exceeded its buffer budget");
            } else { pendingSize += cost; beforeAttach.push({ data: output, release }); }
          } else if (ready && input.type === "wsClose") {
            finish(channel);
            releaseIncoming();
            const close = closeFrame(input.code, input.reason);
            onClose?.(close.code, close.reason);
          } else throw new RelayError(502, "Unexpected local native message");
        },
        ended(error) { releaseIncoming(); if (!ready) result.reject(error); else onClose?.(error.status === 503 ? 1008 : 1001, ""); },
      }, signal);
      return result.promise;
    },
    stop() {
      stopping = true;
      for (const call of runtimeCalls.values()) call.finish();
      for (const channel of channels.values()) finish(channel, new RelayError(503, "Local gateway stopped"));
      for (const socket of controls) socket.close(1001);
    },
  };
}
