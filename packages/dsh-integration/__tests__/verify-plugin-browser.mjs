import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
const run = promisify(execFile),
  container = process.argv[2];
assert(container, "pass the disposable native probe container name");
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
    const stream=require("node:net").connect(3081,"127.0.0.1");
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
try {
  const { stdout } = await run("docker", ["exec", container, "cat", "/tmp/b1-probe-session"]);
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
  await browser(
    "wait",
    "--fn",
    "document.documentElement.dataset.mothershipNativeProbe === 'Mothership native JSX chunk'",
  );
  const proof = await browser(
    "--json",
    "eval",
    "({jsx:document.documentElement.dataset.mothershipNativeProbe,chunk:performance.getEntriesByType('resource').some(e=>e.name.includes('/client.notes.js?'))})",
  );
  const actual = JSON.parse(proof.stdout);
  assert.deepEqual(actual.data?.result, { jsx: "Mothership native JSX chunk", chunk: true });
  console.log("PASS: real Chrome materialized the native async chunk and JSX runtime.");
  await run("docker", ["exec", container, "touch", "/tmp/b1-browser-verified"]);
} finally {
  await browser("close").catch(() => {});
  for (const socket of sockets) socket.destroy();
  forward.close();
}
