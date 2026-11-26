import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { text } from "node:stream/consumers";
import { pathToFileURL } from "node:url";

const require = createRequire("/usr/local/lib/node_modules/@deepseek-ai/dsh/package.json");
const load = (name) => import(pathToFileURL(require.resolve(name)));
const { Context } = await load("@deepseek-ai/cordis");
const { LocalSubprocessRuntime } = await load("@deepseek-ai/dsh-subprocess-local");
assert.equal(process.getuid(), 1000);
const libc = require("koffi").load("libc.so.6");
assert.equal(libc.func("unsigned int getuid(void)")(), 1000);
const context = new Context();
const plugin = await context.plugin(LocalSubprocessRuntime);
try {
  const argv = ["/bin/sh", "-c", "printf 'uid=%s' \"$(id -u)\""];
  const options = { argv, cwd: "/tmp", graceMs: 1000, signal: AbortSignal.timeout(8000) };
  const child = context.subprocess.spawn({ ...options, stdio: { stdin: "ignore", stdout: "pipe", stderr: "pipe" } });
  const [stdout, exit] = await Promise.all([text(child.stdout), child.done]);
  assert.equal(exit.exitCode, 0);
  assert.equal(stdout, "uid=1000");
  const tty = await context.subprocess.spawnTerminal({ ...options, rows: 24, cols: 80, terminalType: "xterm" });
  const [output, terminalExit] = await Promise.all([text(tty.output), tty.done]);
  assert.equal(terminalExit.exitCode, 0);
  assert.equal(output.trim(), "uid=1000");
  console.log("DSH subprocess, terminal and native libc calls completed as UID 1000.");
} finally {
  await plugin.dispose();
}
