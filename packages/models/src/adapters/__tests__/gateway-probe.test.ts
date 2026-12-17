import { expect, test } from "bun:test";
import { createLiteLlmClient } from "../gateway";

const model = {
  id: "probe-model", alias: "probe-alias", apiKey: "provider-secret", actorId: "admin", revision: 1,
  config: { protocol: "openai" as const, baseURL: "https://provider.example/v1", model: "fixture", contextWindow: 4096,
    inputCostPerMillion: 2, outputCostPerMillion: 8, supportsTools: true, supportsImages: false },
};
const frame = (value: unknown) => "data: " + JSON.stringify(value) + "\n\n";
const stream = (chunks: unknown[]) => new Response(chunks.map(frame).join("") +
  frame({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 4 } }) + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });

/** A provider answers the declared tool and reads the receipt only from the returned tool result. */
function fixture(mode: "success" | "missing" | "wrong-name" | "bad-args" | "wrong-receipt" = "success") {
  const requests: Record<string, any>[] = [], auth: (string | null)[] = [];
  let deleted = 0;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    if (request.method === "PATCH") return new Response(null, { status: 404 });
    if (path === "/model/delete") { deleted++; return Response.json({}); }
    if (path !== "/v1/chat/completions") return Response.json({});
    const input = await request.json();
    requests.push(input); auth.push(request.headers.get("authorization"));
    if (mode === "missing") return stream([{ choices: [{ delta: { content: "Ignored the tool" } }] }]);
    if (requests.length === 1) {
      const tool = input.tools?.[0]?.function, nonce = tool?.parameters.properties.nonce.enum[0];
      const args = mode === "bad-args" ? "{bad" : JSON.stringify({ nonce });
      return stream([
        { choices: [{ delta: { reasoning_content: "Use the declared tool." } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, id: "probe-call", type: "function", function: {
          name: mode === "wrong-name" ? "other-tool" : tool?.name, arguments: args.slice(0, 5),
        } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(5) } }] }, finish_reason: "tool_calls" }] },
      ]);
    }
    const receipt = JSON.parse(input.messages.find((message: any) => message.role === "tool").content).receipt;
    return stream([{ choices: [{ delta: { content: mode === "wrong-receipt" ? "wrong" : receipt }, finish_reason: "stop" }] }]);
  } });
  return { requests, auth, get deleted() { return deleted; },
    client: createLiteLlmClient({ baseURL: new URL("/v1/", server.url), key: "system-secret" }),
    [Symbol.dispose]: () => server.stop(true) };
}

test("a tool-capable connection probe makes exactly two system requests and replays the streamed call plus reasoning", async () => {
  using f = fixture();
  const result = await f.client.testModel(model);
  expect(result.ok).toBe(true);
  expect(f.requests).toHaveLength(2);
  expect(f.auth).toEqual(["Bearer system-secret", "Bearer system-secret"]);
  expect(result.checks).toEqual(expect.arrayContaining([{ id: "tools", status: "passed" }, { id: "toolResult", status: "passed" }]));
  const [first, second] = f.requests;
  expect(second!.tools).toEqual(first!.tools);
  expect(second!.messages).toContainEqual(expect.objectContaining({ role: "assistant", reasoning_content: "Use the declared tool.",
    tool_calls: [{ id: "probe-call", type: "function", function: { name: first!.tools[0].function.name,
      arguments: JSON.stringify({ nonce: first!.tools[0].function.parameters.properties.nonce.enum[0] }) } }],
  }));
  expect(second!.messages).toContainEqual(expect.objectContaining({ role: "tool", tool_call_id: "probe-call" }));
  const receipt = JSON.parse(second!.messages.find((message: any) => message.role === "tool").content).receipt;
  expect(JSON.stringify(first)).not.toContain(receipt);
  expect(first!.metadata).toEqual(second!.metadata);
  expect(first).not.toHaveProperty("user"); expect(second).not.toHaveProperty("user");
  expect(f.deleted).toBe(1);
  expect(JSON.stringify(result)).not.toContain("system-secret");
});

for (const mode of ["missing", "wrong-name", "bad-args"] as const) test(`tool verification rejects ${mode} instead of accepting a plain completion`, async () => {
  using f = fixture(mode);
  const result = await f.client.testModel(model);
  expect(result.ok).toBe(false);
  expect(result.checks).toContainEqual(expect.objectContaining({ id: "tools", status: "failed", code: "MODEL_TEST_TOOL_CALL_INVALID" }));
  expect(f.requests).toHaveLength(1);
  expect(f.deleted).toBe(1);
});

test("tool-result verification rejects a response that does not use the returned receipt", async () => {
  using f = fixture("wrong-receipt");
  const result = await f.client.testModel(model);
  expect(f.requests).toHaveLength(2);
  expect(result.ok).toBe(false);
  expect(result.checks).toContainEqual(expect.objectContaining({ id: "toolResult", status: "failed", code: "MODEL_TEST_TOOL_RESULT_INVALID" }));
  expect(f.deleted).toBe(1);
});

for (const [status, code] of [
  [401, "MODEL_TEST_AUTH_FAILED"], [403, "MODEL_TEST_AUTH_FAILED"], [429, "MODEL_TEST_RATE_LIMITED"],
  [400, "MODEL_TEST_REJECTED"], [422, "MODEL_TEST_REJECTED"], [503, "MODEL_TEST_UPSTREAM_FAILED"], [504, "MODEL_TEST_TIMEOUT"],
] as const) test(`test HTTP ${status} is a safe failed check, not a console HTTP error`, async () => {
  let deletes = 0;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/model/delete") deletes++;
    if (path !== "/v1/chat/completions") return Response.json({});
    return Response.json({ error: { code: "ACCOUNT_CHANGED", message: "provider-secret" } }, { status });
  } });
  try {
    const result = await createLiteLlmClient({ baseURL: server.url, key: "test" }).testModel(model);
    expect(result.ok).toBeFalse();
    expect(result.checks[0]).toMatchObject({ id: "connection", status: "failed", code });
    expect(result.checks[0]?.details).toEqual(status === 504 ? undefined : { params: { upstreamStatus: status } });
    expect(result.checks.slice(1).every(check => check.status === "skipped" && !check.code)).toBeTrue();
    expect(JSON.stringify(result)).not.toMatch(/provider-secret|ACCOUNT_CHANGED/);
    expect(deletes).toBe(1);
  } finally { await server.stop(true); }
});

test("cleanup retains the primary auth failure and uses a separate safe diagnostic", async () => {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("secret", { status: 401 }) });
  try {
    const result = await createLiteLlmClient({ baseURL: server.url, key: "test" }).testModel(model);
    expect(result.ok).toBeFalse();
    expect(result.checks[0]).toMatchObject({ code: "MODEL_TEST_AUTH_FAILED", details: { params: { upstreamStatus: 401 } } });
    expect(result.cleanupFailure?.code).toBe("MODEL_TEST_CLEANUP_FAILED");
    expect(JSON.stringify(result)).not.toContain("secret");
  } finally { await server.stop(true); }
});

test("cleanup alone still fails the connection check, while capability failures stay primary", async () => {
  for (const valid of [true, false]) {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/model/delete") return new Response("secret", { status: 503 });
      if (path === "/v1/chat/completions") return stream(valid ? [{ choices: [{ delta: { content: "OK" } }] }] : []);
      return Response.json({});
    } });
    try {
      const result = await createLiteLlmClient({ baseURL: server.url, key: "test" }).testModel({
        ...model, config: { ...model.config, supportsTools: false },
      });
      expect(result.ok).toBeFalse();
      expect(result.checks.find(check => check.status === "failed")?.code).toBe(valid ? "MODEL_TEST_CLEANUP_FAILED" : "MODEL_TEST_COMPLETION_INVALID");
      expect(result.cleanupFailure?.code).toBe(valid ? undefined : "MODEL_TEST_CLEANUP_FAILED");
    } finally { await server.stop(true); }
  }
});

test("a truncated SSE error keeps independent completion, stream, usage and tool diagnostics", async () => {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: request =>
    new URL(request.url).pathname === "/v1/chat/completions"
      ? new Response(frame({ error: { message: "provider-secret" } }), { headers: { "content-type": "text/event-stream" } })
      : Response.json({}) });
  try {
    const result = await createLiteLlmClient({ baseURL: server.url, key: "test" }).testModel(model);
    expect(result.checks.map(check => check.code)).toEqual([undefined, "MODEL_TEST_COMPLETION_INVALID",
      "MODEL_TEST_STREAM_FAILED", "MODEL_TEST_USAGE_MISSING", "MODEL_TEST_TOOL_CALL_INVALID", undefined]);
    expect(result.checks.at(-1)?.status).toBe("skipped");
    expect(JSON.stringify(result)).not.toContain("provider-secret");
  } finally { await server.stop(true); }
});

test("a choice error after partial output cannot pass a probe even with usage and DONE", async () => {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: request =>
    new URL(request.url).pathname === "/v1/chat/completions"
      ? stream([{ choices: [{ delta: { content: "partial" } }] },
        { choices: [{ finish_reason: "error", error: { message: "provider-secret" } }],
          usage: { prompt_tokens: 8, completion_tokens: 1 } }])
      : Response.json({}) });
  try {
    const result = await createLiteLlmClient({ baseURL: server.url, key: "test" }).testModel({
      ...model, config: { ...model.config, supportsTools: false },
    });
    expect(result.ok).toBeFalse();
    expect(result.checks.find(check => check.id === "stream")).toMatchObject({ status: "failed", code: "MODEL_TEST_STREAM_FAILED" });
    expect(JSON.stringify(result)).not.toContain("provider-secret");
  } finally { await server.stop(true); }
});
