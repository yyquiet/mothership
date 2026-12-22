import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocket, WebSocketServer } from "/opt/mothership/node_modules/ws/wrapper.mjs";

const cookie = "dsh-auth-fixture=fixture";
const limit = 100 * 1024 * 1024;

// Exercise the real relay against a local carrier fixture without invoking a model or member workspace.
if (process.env.MOTHERSHIP_RELAY_NATIVE_FIXTURE === "true") {
  assert.equal(process.report.excludeNetwork, true, "native DSH diagnostics must skip reverse DNS");
  assert.ok(process.report.getReport().header.glibcVersionRuntime, "Linux lock detection still sees glibc");
  assert(!process.env.NODE_OPTIONS?.includes("--report-exclude-network"));
  const server = createServer((request, response) => {
    if (request.url === "/?token=fixture") response.writeHead(303, { "Set-Cookie": cookie, Location: "/" }).end();
    else response.writeHead(404).end();
  });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: limit });
  server.on("upgrade", (request, socket, head) => {
    assert.equal(request.headers.cookie, cookie);
    sockets.handleUpgrade(request, socket, head, ws => {
      ws.on("message", (data, binary) => ws.send(data, { binary }));
    });
  });
  await new Promise(resolve => server.listen(3081, "127.0.0.1", resolve));
  console.log("dsh web: http://127.0.0.1:3081/?token=fixture");
} else {
  const home = await mkdtemp(join(tmpdir(), "mothership-relay-frames-"));
  const key = "w".repeat(43);
  const address = Object.values(networkInterfaces()).flat().find(item => item?.family === "IPv4" && !item.internal)?.address;
  assert(address, "The relay needs a non-loopback IPv4 address");
  const relay = spawn("node", ["/opt/mothership/relay.mjs"], {
    env: { ...process.env, HOME: home, DSH_HOME: home,
      MOTHERSHIP_RELAY_NATIVE_FIXTURE: "true", MOTHERSHIP_RELAY_FIXTURE_SCRIPT: process.argv[1],
      MOTHERSHIP_RELAY_KEY: key, MOTHERSHIP_DSH_APPEARANCE: "false",
      MOTHERSHIP_RESOURCE_ORIGIN: "", MOTHERSHIP_RESOURCE_TOKEN: "" },
    stdio: ["ignore", "ignore", "inherit"],
  });
  const local = (path, method = "GET") => fetch(`http://${address}:3080${path}`, {
    method, headers: { "X-Mothership-Relay-Key": key }, signal: AbortSignal.timeout(2000),
  });
  let ws;
  try {
    const deadline = Date.now() + 10_000;
    let ready = false;
    while (!ready && Date.now() < deadline) {
      assert.equal(relay.exitCode, null, "relay stays running");
      ready = (await local("/__mothership/ready").catch(() => null))?.status === 204;
      if (!ready) await sleep(50);
    }
    assert(ready, "relay starts the native carrier fixture");
    assert.equal((await local("/__mothership/session", "POST")).status, 200);
    ws = new WebSocket(`ws://${address}:3080/api/remote.mux`, {
      headers: { "X-Mothership-Relay-Key": key, "X-Mothership-DSH-Cookie": cookie }, maxPayload: limit,
    });
    await once(ws, "open");
    for (const frame of ["x".repeat(8 * 1024 * 1024), "x".repeat(32 * 1024 * 1024),
      Buffer.alloc(8 * 1024 * 1024, 7), "after-snapshot"]) {
      const result = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => finish(new Error("relay frame timed out")), 10_000);
        const received = (data, binary) => finish(null, { data, binary });
        const closed = code => finish(new Error(`relay closed during snapshot delivery: ${code}`));
        const failed = error => finish(error);
        const finish = (error, value) => {
          clearTimeout(timer);
          ws.off("message", received); ws.off("close", closed); ws.off("error", failed);
          if (error) reject(error); else resolve(value);
        };
        ws.once("message", received); ws.once("close", closed); ws.once("error", failed);
        ws.send(frame);
      });
      assert.equal(result.binary, Buffer.isBuffer(frame));
      assert.deepEqual(result.data, Buffer.isBuffer(frame) ? frame : Buffer.from(frame));
    }
    console.log("Relay preserves 8 MiB and 32 MiB messages, binary data, and subsequent messages.");
  } finally {
    ws?.terminate();
    if (relay.exitCode === null && relay.signalCode === null) {
      const exited = once(relay, "exit");
      relay.kill("SIGTERM");
      await exited;
    }
    await rm(home, { recursive: true, force: true });
  }
}
