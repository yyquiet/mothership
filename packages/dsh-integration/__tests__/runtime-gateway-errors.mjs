import assert from "node:assert/strict";
import { createServer } from "node:http";
import { PiAiAdapter } from "@deepseek-ai/dsh-llm-pi-ai";
import { resolveProfiles } from "/opt/mothership/pi-ai-config.mjs";
import { wrapGatewayAdapter } from "/opt/mothership/gateway-errors.mjs";

let status = 429, code = "insufficient_quota";
const upstream = createServer((_request, response) => {
  response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify({ error: {
    message: "Controlled platform error", code, type: code === "insufficient_quota" ? code : "access_denied",
  } }));
});
await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
try {
  const profiles = resolveProfiles({ managed: { apiKeyEnv: "IGNORED", api: "openai-completions", baseURL: "http://127.0.0.1:" + upstream.address().port + "/v1",
    models: [{ id: "fixture", name: "fixture", contextWindow: 4096 }] } });
  const adapter = wrapGatewayAdapter(new PiAiAdapter({ profiles: () => profiles, resolveApiKey: async () => "dummy", auth: {} }));
  for (const item of [
    { status: 429, code: "insufficient_quota", expected: "QUOTA" },
    { status: 403, code: "mothership_account_paused", expected: "HTTP_403", message: "企业模型访问已暂停，请联系系统管理员。" },
    { status: 401, code: "invalid_api_key", expected: "AUTH" },
    { status: 429, code: "rate_limit_exceeded", expected: "RATE_LIMIT" },
  ]) {
    ({ status, code } = item);
    for (const prepared of [false, true]) {
      const options = { provider: "managed", model: "fixture", messages: [{ role: "user", content: [{ type: "text", text: "OK" }] }], signal: AbortSignal.timeout(5000) };
      const output = await Array.fromAsync(prepared ? (await adapter.prepareCall("managed", "fixture")).stream(options) : adapter.stream(options));
      const failure = output.find(chunk => chunk.type === "finish")?.reason.failure;
      assert.equal(failure?.code, item.expected, JSON.stringify(output));
      if (item.message) assert.equal(failure.message, item.message);
    }
  }
  console.log("Native DSH direct/prepared streams distinguish quota, platform denial, auth and rate limits.");
} finally { upstream.closeAllConnections(); await new Promise(resolve => upstream.close(resolve)); }
