import { request } from "node:http";

/** Limit update commands before decoding JSON. */
export async function readUpdateBody(req) {
  req.setTimeout(5000, () => req.destroy());
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 4096) return null;
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { return null; }
}

/** Each upstream connection belongs to one launch. Never forward the management credential. */
function upstream(runtime, req) {
  const headers = { ...req.headers, "x-mothership-relay-key": runtime.relayKey };
  delete headers.authorization;
  return request(runtime.endpoint, { path: req.url, method: req.method, headers, agent: false });
}

/** Stream responses without buffering upload bodies, range replies or long-lived connections. */
export function forward(runtime, req, res) {
  const client = upstream(runtime, req);
  res.once("close", () => client.destroy());
  client.on("error", () => res.headersSent ? res.destroy() : res.writeHead(502).end());
  client.on("response", response => {
    res.writeHead(response.statusCode, response.headers);
    response.on("error", () => res.destroy());
    response.pipe(res);
  });
  req.pipe(client);
}

/** Tunnel the upgraded connection, including frame bytes received with either handshake. */
export function upgrade(runtime, req, socket, head) {
  const client = upstream(runtime, req);
  socket.on("error", () => socket.destroy());
  socket.once("close", () => client.destroy());
  client.on("error", () => socket.destroy());
  client.on("response", response => {
    response.resume();
    socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
  });
  client.on("upgrade", (response, backend, extra) => {
    backend.on("error", () => backend.destroy());
    if (socket.destroyed) { backend.destroy(); return; }
    socket.once("close", () => backend.destroy());
    backend.once("close", () => socket.destroy());
    socket.write("HTTP/1.1 101 Switching Protocols\r\n");
    for (const [name, value] of Object.entries(response.headers)) socket.write(name + ": " + value + "\r\n");
    socket.write("\r\n");
    if (extra.length) socket.write(extra);
    if (head.length) backend.write(head);
    socket.pipe(backend).pipe(socket);
  });
  client.end();
}
