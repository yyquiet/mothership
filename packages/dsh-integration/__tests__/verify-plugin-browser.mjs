import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { nativeBrowserProxy } from "./native-browser-proxy.mjs";
const run = promisify(execFile);
const container = process.argv[2];
assert(container, "pass the disposable native probe container name");
const { browser, close } = await nativeBrowserProxy(container, 3081, "/tmp/b1-probe-session");
try {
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
  await close();
}
