import { expect, test } from "bun:test";
import { WebSocket } from "ws";
import { openChannel } from "../../../../packages/local-workbench-launcher/src/transport/channel.mjs";
import { devicePath } from "../../../../packages/local-workbench-launcher/src/transport/platform.mjs";
import { createLocalTransport } from "../local-transport";

const limit = 4 * 1024 * 1024;
const cases = [
  ...[3_600_000, limit, limit + 1, 6_512_115, 3 * limit].map(size => ["resume", size]),
  ["cancel", limit + 1], ["disconnect", limit + 1], ["overrun", limit + 1],
];

test.each(cases)("local HTTP with a slow reader: %s (%i bytes)", async (action, size) => {
  const file = Buffer.alloc(size);
  for (let i = 0; i < file.length; i++) file[i] = i % 251;
  const dsh = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(file) });
  const initial = Promise.withResolvers();
  const closed = Promise.withResolvers();
  const controller = new AbortController();
  let peer;
  const device = {
    workspaceId: crypto.randomUUID(), connectionId: crypto.randomUUID(), signal: controller.signal,
    send(frame) {
      const channel = JSON.parse(frame);
      if (channel.type !== "open") return;
      peer = openChannel({ WebSocket, platform: gateway.url.origin, devicePath, channel, target: {
        origin: dsh.url.origin, cookie: "fixture",
      } });
      peer.once("close", closed.resolve);
    },
  };
  let received = 0;
  const gateway = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: (request, server) => relay.upgrade(request, server),
    websocket: {
      open: socket => relay.open(socket),
      close: socket => relay.close(socket),
      message(socket, frame) {
        if (typeof frame !== "string") {
          received += frame.byteLength;
          if (received >= Math.min(limit, size)) initial.resolve();
        }
        relay.message(socket, frame);
      },
    },
  });
  const relay = createLocalTransport({ connections: { current: () => device } }, gateway.url);
  try {
    const response = await relay.request(device, new Request("https://workbench.test/plugins/??a.js,ds-bot/client.js"), new Headers());
    expect(response.status).toBe(200);
    await initial.promise;
    if (action === "cancel") await response.body.cancel();
    if (action === "disconnect") controller.abort();
    if (action === "overrun") peer.send(Buffer.from([1]));
    if (action !== "resume") {
      await closed.promise;
      if (action !== "cancel") await expect(response.bytes()).rejects.toThrow();
      expect(received).toBe(limit + (action === "overrun" ? 1 : 0));
      return;
    }
    await Bun.sleep(50);
    expect(received).toBe(Math.min(limit, size));
    const reader = response.body.getReader();
    let offset = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      expect(file.subarray(offset, offset + value.length).equals(value)).toBe(true);
      offset += value.length;
      await Bun.sleep(1);
    }
    expect(offset).toBe(file.length);
    await closed.promise;
  } finally {
    relay.stop();
    await gateway.stop(true);
    await dsh.stop(true);
  }
});
