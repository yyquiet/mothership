// Run against a freshly extracted, trusted signed launcher with dependencies installed.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { verify } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { nativeCli } from "../supervisor/native-cli.mjs";
import { checkFiles, sha256, signedFields } from "../install/runtime-format.mjs";

const root = resolve(process.argv[2]);
const read = async name => JSON.parse(await readFile(join(root, name), "utf8"));
const { release, publicKey } = await read("runtime-base.json");
assert(verify(null, signedFields(release), publicKey, Buffer.from(release.signature, "base64url")));
const bytes = await readFile(join(root, "runtime.json.gz"));
assert.equal(sha256(bytes), release.sha256);
const { files } = JSON.parse(gunzipSync(bytes));
checkFiles(files);
for (const [name, data] of files) assert((await readFile(join(root, name))).equals(Buffer.from(data, "base64")));
assert.equal((await read("node_modules/@deepseek-ai/dsh/package.json")).version, release.dshVersion);
const definition = await read("managed/injection.json");
assert.equal(definition.dshVersion, release.dshVersion);
const path = await mkdtemp(join(tmpdir(), "dsh-native-"));
try {
  for (const directory of ["home", "agents", "run", "project"]) await mkdir(join(path, directory));
  const child = fork(join(root, "src/supervisor/runtime.mjs"), [], { cwd: root, stdio: ["ignore", "ignore", "ignore", "ipc"] });
  const exited = once(child, "exit");
  try {
    const ready = new Promise((accept, reject) => {
      child.on("message", message => {
        if (message.state === "failed") reject(Error(message.startupFailure));
        if (message.state === "ready") accept(message.target);
      });
      child.once("exit", () => reject(Error("Runtime exited before readiness")));
      AbortSignal.timeout(55_000).addEventListener("abort", () => reject(Error("Runtime timed out")));
    });
    child.send({ type: "start", path, directApi: 1, projectDirectory: join(path, "project"),
      entry: await nativeCli(join(root, "node_modules/@deepseek-ai/dsh"), release.dshVersion), credentialFile: join(path, "offline"),
      identity: { platformOrigin: "http://127.0.0.1:1", workbenchId: crypto.randomUUID(), instanceId: crypto.randomUUID() } });
    const { origin, cookie } = await ready;
    assert.equal(new URL(origin).hostname, "127.0.0.1");
    const response = await fetch(origin, { headers: { cookie }, redirect: "error" });
    assert(response.ok);
    const html = await response.text();
    for (const row of definition.entries) if (row.marker) assert(html.includes(row.marker));
    const patch = JSON.parse(await readFile(join(path, "run/managed.patch.json"), "utf8"));
    assert.deepEqual(patch[1].insert.map(row => row.id), ["directory-picker-browse", "ui-directory-picker-browse",
      ...definition.entries.map(row => row.id)]);
    assert.deepEqual(patch.slice(2), definition.disabledNativeIds.map(id => ({ id, disabled: true })));
    child.disconnect();
    await exited;
    await assert.rejects(fetch(origin, { signal: AbortSignal.timeout(1500) }));
    console.log("PASS signed local runtime, native DSH, readiness, picker order and supervisor disconnect");
  } finally {
    if (child.connected) child.send({ type: "stop" });
    const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
    await exited;
    clearTimeout(timer);
  }
} finally { await rm(path, { recursive: true, force: true }); }
