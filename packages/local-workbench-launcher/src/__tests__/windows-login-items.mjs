import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loginItem } from "../instance/login-items.mjs";

// Exercise the real COM round trip. Task Scheduler can return a short account
// name for the principal and a qualified name for the trigger of the same task.
assert.equal(process.platform, "win32");
const root = await mkdtemp(join(tmpdir(), "mothership login test "));
const program = join(root, "noop.mjs");
const workbench = randomUUID();
const options = {
  root, program, workbench, path: join(root, workbench), platform: "http://localhost:5173",
  executable: process.execPath, instanceId: randomUUID(),
};
const item = loginItem(options);
try {
  await writeFile(program, "");
  assert.equal(await item.enabled(), false);
  await item.set(true);
  try {
    assert.equal(await item.enabled(), true);
    await loginItem(options).set(true);
    assert.equal(await item.enabled(), true);
  } finally {
    await item.set(false);
  }
  assert.equal(await item.enabled(), false);
  console.log("PASS Windows sign-in task registration, lookup, refresh and removal");
} finally {
  await rm(root, { recursive: true, force: true });
}
