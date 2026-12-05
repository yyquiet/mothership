import { createServer, request } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";
import { once } from "node:events";

/** Maps Cluster's transport URLs to this preview's loopback-only native relay ports. */
export async function previewTransport(key: string, ports: Map<string, number>) {
  function target(path: string | undefined, authorization: string | undefined) {
    const match = /^\/api\/v1\/sandboxes\/([\w-]+)(?:\/proxy\/v1\/sandboxes\/([^/]+))?\/(proxy|ws)\/3080(\/.*)$/.exec(
      path ?? "",
    );
    const port = match && ports.get(match[1]!);
    if (authorization === "Bearer " + key && port && (!match![2] || match![1] === match![2]))
      return { port, path: match![4]! };
  }
  const sockets = new Set<Socket>();
  const server = createServer((req, res) => {
    const dest = target(req.url, req.headers.authorization);
    if (!dest) {
      res.writeHead(404).end();
      return;
    }
    const { authorization: _, ...headers } = req.headers;
    const upstream = request({ ...dest, host: "127.0.0.1", headers, method: req.method }, (reply) => {
      res.writeHead(reply.statusCode ?? 502, reply.headers);
      reply.pipe(res);
    });
    upstream.on("error", () => res.destroy());
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  });
  server.on("connection", (sock) => {
    sockets.add(sock);
    sock.on("close", () => sockets.delete(sock));
  });
  server.on("upgrade", (req, sock, head) => {
    const dest = target(req.url, req.headers.authorization);
    if (!dest) {
      sock.destroy();
      return;
    }
    const upstream = connect(dest.port, "127.0.0.1", () => {
      const lines = [`GET ${dest.path} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        if (req.rawHeaders[i]!.toLowerCase() !== "authorization")
          lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      }
      upstream.write(lines.join("\r\n") + "\r\n\r\n");
      if (head.length) upstream.write(head);
      sock.pipe(upstream).pipe(sock);
    });
    upstream.on("error", () => sock.destroy());
    sock.on("error", () => upstream.destroy());
    sock.on("close", () => upstream.destroy());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    async [Symbol.asyncDispose]() {
      for (const sock of sockets) sock.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
