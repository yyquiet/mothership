import assert from "node:assert/strict";
import { registerModel, enterpriseId } from "/opt/mothership/model-runtime.mjs";

// Execute inside the fixed DSH image so both discovery and exact resolution use the released adapter.
for (const supportsImages of [true, false, undefined]) {
  const row = { id: crypto.randomUUID(), key: "gpt-6.1-sol", name: "Gateway model", number: 3, contextWindow: 65536,
    ...(supportsImages === undefined ? {} : { supportsImages }) };
  let adapter;
  registerModel({ llm: { registerAdapter(_providers, value) { adapter = value; } }, get: () => undefined },
    row, "http://gateway.example.invalid", () => "fixture-token");
  const provider = enterpriseId(row.id);
  const policy = adapter.providerRetryPolicy(provider);
  assert.equal(policy.mode, "normal");
  assert.equal(policy.maxRetries, 10);
  assert.equal(policy.maxDelayMs, 10_000);
  for (const code of ["TRANSPORT", "SERVER", "TIMEOUT"]) assert(policy.retryableCodes.includes(code));
  for (const code of ["AUTH", "HTTP_403", "QUOTA"]) assert(!policy.retryableCodes.includes(code));
  const inputModalities = supportsImages === true ? ["text", "image"] : ["text"];
  assert.deepEqual((await adapter.listModels(provider))[0].inputModalities, inputModalities);
  assert.deepEqual(await adapter.resolveModel(provider, row.key), {
    provider, id: row.key, name: row.name, inputModalities, context: { contextWindow: 65536 },
  });
}
console.log("PASS: declared images, explicit text-only, legacy defaults, and context capacity reach native DSH.");
