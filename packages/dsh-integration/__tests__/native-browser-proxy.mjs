import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
const run = promisify(execFile);

/** Forward one isolated DSH listener and authenticate a private browser session bound to its native origin. */
export async function nativeBrowserProxy(container, port, sessionPath) {
  assert(Number.isInteger(port) && port > 0 && port <= 65535);
  const session = "mothership-plugin-" + randomUUID();
  const browser = (...args) => run("agent-browser", ["--session", session, ...args], { timeout: 60000 });
  const sockets = new Set();
  // Docker internal networks have no host port mapping. Forward only this test's native localhost TCP socket.
  const forward = createServer((socket) => {
    sockets.add(socket);
    const relay = spawn(
      "docker",
      [
        "exec",
        "-i",
        container,
        "node",
        "-e",
        `
    const stream=require("node:net").connect(${port},"127.0.0.1");
    process.stdin.pipe(stream).pipe(process.stdout);
    stream.on("error",()=>process.exit(1)); stream.on("close",()=>process.exit());
  `,
      ],
      { stdio: ["pipe", "pipe", "ignore"] },
    );
    relay.stdin.on("error", () => socket.destroy());
    relay.on("exit", () => socket.destroy());
    socket.on("error", () => relay.kill());
    socket.once("close", () => {
      sockets.delete(socket);
      relay.kill();
    });
    socket.pipe(relay.stdin);
    relay.stdout.pipe(socket);
  });
  forward.listen(3081, "127.0.0.1");
  await once(forward, "listening");
  const url = "http://127.0.0.1:" + forward.address().port;
  const close = async () => {
    for (const socket of sockets) socket.destroy();
    forward.close();
    await browser("close").catch(() => {});
  };
  try {
    const { stdout } = await run("docker", ["exec", container, "cat", sessionPath]);
    await browser("open", url);
    const commands = stdout
      .trim()
      .split("; ")
      .map((pair) => {
        const i = pair.indexOf("=");
        assert(i > 0);
        return ["cookies", "set", pair.slice(0, i), pair.slice(i + 1), "--url", url, "--httpOnly"];
      });
    const credentials = spawn("agent-browser", ["--session", session, "batch", "--bail"], {
      stdio: ["pipe", "ignore", "ignore"],
    });
    credentials.stdin.end(JSON.stringify(commands));
    assert.equal((await once(credentials, "exit"))[0], 0, "set ephemeral browser session");
    await browser("open", url);
    return { session, browser, url, close };
  } catch (error) {
    await close();
    throw error;
  }
}
