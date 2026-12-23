import { createServer, request } from "node:http";
import { connect } from "node:net";
import { writeFile } from "node:fs/promises";

/** Forward all native DSH traffic unchanged, replacing only explicitly handled fixture endpoints. */
export async function marketBrowserProxy(cookie, handle) {
  const proxy = createServer(async (req, res) => {
    if (await handle(req, res)) return;
    const upstream = request(
      { host: "127.0.0.1", port: 3081, path: req.url, method: req.method, headers: req.headers },
      (reply) => {
        res.writeHead(reply.statusCode, reply.headers);
        reply.pipe(res);
      },
    );
    req.on("aborted", () => upstream.destroy());
    res.on("close", () => upstream.destroy());
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
  proxy.on("upgrade", (req, socket, head) => {
    const upstream = connect(3081, "127.0.0.1", () => {
      upstream.write(
        req.method +
          " " +
          req.url +
          " HTTP/1.1\r\n" +
          req.rawHeaders.reduce((s, v, i) => s + v + (i % 2 ? "\r\n" : ": "), "") +
          "\r\n",
      );
      upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    socket.on("error", () => upstream.destroy());
    upstream.on("error", () => socket.destroy());
    socket.on("close", () => upstream.destroy());
  });
  await new Promise((resolve) => proxy.listen(3091, "127.0.0.1", resolve));
  await writeFile("/tmp/d1-probe-session", cookie, { mode: 0o600 });
  console.log("READY browser proxy, native DSH and controlled member API.");
  return proxy;
}
