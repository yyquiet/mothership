import { expect, test } from "bun:test";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRuntimeCredential } from "../image/runtime-credential.mjs";

test("a running Host reads a rotated local token but keeps the same plugin ledger identity", async () => {
  const path = await mkdtemp(join(tmpdir(), "mothership-runtime-test-"));
  const file = join(path, "runtime.json");
  const instanceId = crypto.randomUUID();
  const env = { MOTHERSHIP_RESOURCE_ORIGIN: "https://console.example.test", MOTHERSHIP_RESOURCE_INSTANCE_ID: instanceId,
    MOTHERSHIP_RESOURCE_TOKEN_FILE: file, MOTHERSHIP_RESOURCE_TOKEN: "old-cloud-token" };
  let now = Date.now();
  const client = createRuntimeCredential(env, () => now);
  const token = char => "lwr1." + char.repeat(43);
  const issue = async (char, id = instanceId) => {
    await writeFile(file + ".next", JSON.stringify({ tokenType: "Bearer", instanceId: id, accessToken: token(char),
      expiresAt: new Date(now + 300_000).toISOString() }), { mode: 0o600 });
    await rename(file + ".next", file);
  };
  try {
    await expect(client.read()).rejects.toThrow("Runtime credential unavailable");
    await issue("a");
    const first = await client.read();
    const { binding } = client;
    await issue("b");
    const second = await client.read();
    expect(second.token).toBe(token("b"));
    expect(second.revision).not.toBe(first.revision);
    const origin = "http://console.example.test";
    const http = { ...env, MOTHERSHIP_RESOURCE_ORIGIN: origin };
    await expect(createRuntimeCredential(http, () => now).read()).rejects.toThrow("Runtime credential unavailable");
    const configured = createRuntimeCredential({ ...http, MOTHERSHIP_CONSOLE_URL: origin }, () => now);
    expect((await configured.read()).token).toBe(token("b"));
    expect(client.instanceId).toBe(instanceId);
    expect(client.binding).toBe(binding);
    now += 300_000;
    await expect(client.read()).rejects.toThrow("Runtime credential unavailable");
    await issue("c", crypto.randomUUID());
    await expect(client.read()).rejects.toThrow("Runtime credential unavailable");
  } finally { await rm(path, { recursive: true, force: true }); }
});

test("legacy cloud credentials retain their original runtime token and fingerprint scope", async () => {
  const instanceId = crypto.randomUUID();
  const token = instanceId + ".server-proof";
  const client = createRuntimeCredential({ MOTHERSHIP_RESOURCE_ORIGIN: "http://cloud.example.test", MOTHERSHIP_RESOURCE_TOKEN: token });
  expect(client.instanceId).toBe(instanceId);
  expect(client.local).toBe(false);
  expect(await client.read()).toEqual({ token, revision: undefined });
});
