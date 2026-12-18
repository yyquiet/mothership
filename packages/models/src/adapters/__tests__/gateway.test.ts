import { createParser } from "eventsource-parser";
import { expect, test } from "bun:test";
import { createLiteLlmClient, GatewayUpstreamError, safeCompletion } from "../gateway";

const model = {
  id: "candidate-id", alias: "candidate-alias", apiKey: "provider-secret",
  config: { protocol: "anthropic" as const, baseURL: "https://provider.example/prefix/v1/messages/", model: "claude-test",
    contextWindow: 16384, inputCostPerMillion: 2, outputCostPerMillion: 5, cacheReadCostPerMillion: 0.2,
    cacheWriteCostPerMillion: 3, supportsTools: true, supportsImages: true },
};

function withProxy(handler: (path: string, request: Request) => Response | Promise<Response>) {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => handler(new URL(request.url).pathname, request) });
  return { client: createLiteLlmClient({ baseURL: new URL("/proxy/v1/", server.url), key: "master-secret" }),
    [Symbol.dispose]: () => server.stop(true) };
}

test("model upsert preserves the proxy prefix and sends provider prices per token", async () => {
  const paths: string[] = [];
  let payload: unknown;
  using server = withProxy(async (path, request) => {
    paths.push(`${request.method} ${path}`);
    if (request.method === "PATCH") return new Response(null, { status: 404 });
    payload = await request.json();
    return Response.json({ model_id: model.id });
  });
  await server.client.upsertModel(model);
  expect(paths).toEqual(["PATCH /proxy/model/candidate-id/update", "POST /proxy/model/new"]);
  expect(payload).toMatchObject({ model_name: model.alias, model_info: { id: model.id }, litellm_params: {
    model: "anthropic/claude-test", api_base: "https://provider.example/prefix/v1/messages", api_key: "provider-secret",
    input_cost_per_token: 0.000002, output_cost_per_token: 0.000005,
    cache_read_input_token_cost: expect.closeTo(0.0000002, 12), cache_creation_input_token_cost: 0.000003,
  } });
});

test("a missing user is provisioned without an implicit key; only an explicit reset writes spend", async () => {
  let existing = false;
  const writes: unknown[] = [];
  using server = withProxy(async (path, request) => {
    if (path === "/proxy/v2/user/info") return existing ? Response.json({ user_id: "account", spend: 1.5 }) : new Response(null, { status: 404 });
    writes.push(await request.json());
    existing = true;
    return Response.json({ user_id: "account" });
  });
  await expect(server.client.userSpend("account")).rejects.toMatchObject({ status: 404 });
  await server.client.setUser({ userId: "account", budget: 20 });
  expect(await server.client.userSpend("account")).toBe(1.5);
  await server.client.setUser({ userId: "account", budget: 5, spend: 0 });
  expect(writes).toEqual([
    { user_id: "account", max_budget: 20, user_role: "internal_user", auto_create_key: false },
    { user_id: "account", max_budget: 5, spend: 0 },
  ]);
});

test("virtual keys cannot become unrestricted when all models are removed", async () => {
  const writes: { path: string; body: unknown }[] = [];
  using server = withProxy(async (path, request) => {
    writes.push({ path, body: await request.json() });
    return Response.json({ key: "virtual-key" });
  });
  const metadata = { mothershipOrganizationId: "org", mothershipWorkspaceId: "workspace" };
  const { key } = await server.client.createKey({ userId: "account", models: ["allowed"], blocked: false, metadata });
  await server.client.updateKey({ key, models: [], blocked: false });
  expect(writes).toEqual([
    { path: "/proxy/key/generate", body: { user_id: "account", models: ["allowed"], allowed_routes: ["llm_api_routes"], blocked: false,
      metadata: { spend_logs_metadata: metadata } } },
    { path: "/proxy/key/update", body: { key, models: [], allowed_routes: ["llm_api_routes"], blocked: true } },
  ]);
});

test("spend pagination reads beyond the upstream count cap and filters on exact timestamps", async () => {
  const row = (id: string, at: string, spend: number | null) => ({ request_id: id, user: "account", model: "openai/provider-model",
    model_group: "catalog-alias", startTime: at, prompt_tokens: 3, completion_tokens: 1, spend,
    metadata: { spend_logs_metadata: { mothershipOrganizationId: "org" }, mothershipOrganizationId: "spoofed" } });
  const pages: string[] = [];
  using server = withProxy((path, request) => {
    const query = new URL(request.url).searchParams;
    const page = query.get("page")!;
    pages.push(page);
    expect(path).toBe("/proxy/spend/logs/v2");
    expect(query.get("user_id")).toBe("account");
    const data = page === "1" ? [row("before", "2026-11-01T00:00:00.001Z", 20), row("settled", "2026-11-01T00:00:00.500Z", 0)] :
      page === "2" ? [row("pending", "2026-11-01T00:00:01.000Z", null), row("end", "2026-11-01T00:00:02.000Z", 20)] : [];
    return Response.json({ data, page: Number(page), page_size: Number(query.get("page_size")), total: 10000, total_pages: 1, total_is_capped: true });
  });
  expect(await server.client.usage({ from: "2026-11-01T00:00:00.500Z", to: "2026-11-01T00:00:02.000Z", userId: "account" })).toEqual([
    { id: "settled", startedAt: "2026-11-01T00:00:00.500Z", model: "catalog-alias", userId: "account", organizationId: "org", inputTokens: 3, outputTokens: 1, spend: 0, pending: false },
    { id: "pending", startedAt: "2026-11-01T00:00:01.000Z", model: "catalog-alias", userId: "account", organizationId: "org", inputTokens: 3, outputTokens: 1, spend: null, pending: true },
  ]);
  expect(pages).toEqual(["1", "2", "3"]);
});

test("upstream errors never disclose provider credentials or follow a redirect", async () => {
  const completionAuth: (string | null)[] = [];
  using server = withProxy((path, request) => {
    if (path.endsWith("chat/completions")) {
      completionAuth.push(request.headers.get("authorization"));
      return new Response("provider-secret", { status: 400 });
    }
    return Response.redirect(new URL("/leak", request.url));
  });
  const escaped = await server.client.userSpend("account").catch((error: unknown) => error);
  expect(escaped).toBeInstanceOf(GatewayUpstreamError);
  const completionError = await server.client.complete({ model: "any" }, "virtual-key", new AbortController().signal);
  expect(completionAuth).toEqual(["Bearer virtual-key"]);
  expect(completionError.status).toBe(400);
  expect(await completionError.text()).not.toContain("provider-secret");
});

test("non-stream completions redact HTTP 200 errors and malformed bodies but preserve successful bytes", async () => {
  const ok = ' { "choices": [{"message":{"content":"error: example"}}], "usage": {"total_tokens": 12} }\n';
  const type = "application/json; charset=utf-8";
  const bodies = [
    JSON.stringify({ error: { message: "provider-secret", code: "ACCOUNT_CHANGED" }, choices: [] }),
    JSON.stringify({ error: "provider-secret" }),
    JSON.stringify({ detail: "provider-secret" }),
    "provider-secret",
    ok,
  ];
  using server = withProxy(() => new Response(bodies.shift(), { headers: { "Content-Type": type } }));
  for (const status of [200, 200, 502, 502]) {
    const response = await server.client.complete({ stream: false }, "virtual-key", AbortSignal.timeout(2000));
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: { type: "upstream_error", code: "upstream_error", message: "上游模型调用失败。" } });
  }
  const success = await server.client.complete({}, "virtual-key", AbortSignal.timeout(2000));
  expect(success.headers.get("content-type")).toBe(type);
  expect(await success.text()).toBe(ok);
  expect(bodies).toHaveLength(0);
});

test("non-stream validation bounds chunked JSON without trusting a Content-Length header", async () => {
  const block = new Uint8Array(1024 * 1024).fill(32);
  using server = withProxy(() => new Response(new ReadableStream({
    start(controller) {
      for (let n = 0; n < 32; n++) controller.enqueue(block);
      controller.enqueue(new TextEncoder().encode('{"choices":[]}'));
      controller.close();
    },
  }), { headers: { "Content-Type": "application/json" } }));
  const response = await server.client.complete({}, "fixture", AbortSignal.timeout(5000));
  expect(response.status).toBe(502);
  expect(await response.json()).toMatchObject({ error: { code: "upstream_error" } });
});

test("a provider error inside a successful SSE response is replaced without dropping earlier completion data", async () => {
  using server = withProxy(() => new Response(new ReadableStream({ start(controller) {
    const encoder = new TextEncoder();
    for (const part of ['data: {"choices":[{"delta":{"content":"Success so far"}}]}\n\n', 'data: {"er', 'ror":{"message":"provider-secret"}}\n\n'])
      controller.enqueue(encoder.encode(part));
    controller.close();
  } }), { headers: { "Content-Type": "text/event-stream" } }));
  const response = await server.client.complete({ model: "any", stream: true }, "virtual-key", AbortSignal.timeout(5_000));
  const text = await response.text();
  expect(text).toContain("Success so far");
  expect(text).toContain("LiteLLM completion stream failed");
  expect(text).not.toContain("provider-secret");
});

test("connection tests explain rate limits safely instead of reporting a generic connection failure", async () => {
  using server = withProxy((path, request) => {
    if (request.method === "PATCH") return new Response(null, { status: 404 });
    if (path === "/proxy/key/generate") return Response.json({ key: "probe-key" });
    if (path === "/proxy/v1/chat/completions") return Response.json({ error: { message: "provider-secret" } }, { status: 429 });
    return Response.json({});
  });
  const result = await server.client.testModel({ ...model, actorId: "account", revision: 1 });
  expect(result).toMatchObject({ ok: false, checks: [
    expect.objectContaining({ id: "connection", status: "failed", message: expect.stringContaining("429") }),
    expect.anything(), expect.anything(), expect.anything(), expect.anything(), expect.anything(),
  ] });
  expect(JSON.stringify(result)).not.toContain("provider-secret");
});

test("native model removal accepts the pinned missing-row response but preserves other management failures", async () => {
  let calls = 0;
  using server = withProxy(() => Response.json({ error: { message: calls++ === 0 ?
    "{'error': 'Model with id=candidate-id not found in db'}" : "Permission denied" } }, { status: 400 }));
  await expect(server.client.deleteModel("candidate-id")).resolves.toBeUndefined();
  await expect(server.client.deleteModel("candidate-id")).rejects.toMatchObject({ status: 400 });
});

test("model probes use only the server system identity and accept valid reasoning output", async () => {
  const auth: (string | null)[] = [];
  let input: Record<string, unknown> | undefined;
  let generatedKeys = 0;
  using server = withProxy(async (path, request) => {
    if (request.method === "PATCH") return new Response(null, { status: 404 });
    if (path === "/proxy/key/generate") { generatedKeys++; return Response.json({ key: "probe-key" }); }
    if (path === "/proxy/v1/chat/completions") {
      auth.push(request.headers.get("authorization")); input = await request.json();
      return new Response('data: {"choices":[{"delta":{"reasoning_content":"A valid inference"}}]}\n\n' +
        'data: {"usage":{"prompt_tokens":3,"completion_tokens":1,"prompt_tokens_details":{"cached_tokens":2}}}\n\n' + 'data: [DONE]\n\n',
        { headers: { "Content-Type": "text/event-stream" } });
    }
    return Response.json({});
  });
  const result = await server.client.testModel({ ...model, config: { ...model.config, supportsTools: false }, actorId: "platform-admin", revision: 1 });
  expect(result.ok).toBe(true);
  expect(auth).toEqual(["Bearer master-secret"]);
  expect(generatedKeys).toBe(0);
  expect(input).not.toHaveProperty("user");
  expect(input).toMatchObject({ metadata: { spend_logs_metadata: { mothershipPurpose: "model_connection_test",
    mothershipActorId: "platform-admin", mothershipModelId: model.id, mothershipModelRevision: 1 } } });
  expect(JSON.stringify(result)).not.toContain("master-secret");
});

test("native budget denials keep quota semantics while rate limits stay distinct and upstream text stays private", async () => {
  for (const type of ["insufficient_quota", "budget_exceeded", "rate_limit_error"]) {
    using server = withProxy(() => Response.json({ error: { type, code: type, message: "provider-secret" } }, { status: 429 }));
    const response = await server.client.complete({}, "fixture", AbortSignal.timeout(1000));
    expect(response.status).toBe(429);
    const body = await response.json();
    if (type === "rate_limit_error") expect(body.error.code).toBe("rate_limit_exceeded");
    else expect(body.error.code).toBe("insufficient_quota");
    expect(JSON.stringify(body)).not.toContain("provider-secret");
  }
});

test("choice errors in any position and malformed SSE data never reach model callers", async () => {
  const good = { index: 0, message: { content: "ok" } };
  const failures = [
    { choices: [good, { index: 1, error: { message: "provider-secret" } }] },
    { choices: [{ finish_reason: "error", message: { content: "provider-secret" } }] },
    { choices: [{ finish_reason: "error", error: { message: "provider-secret" } }] },
    { detail: "provider-secret" },
    { choices: [], detail: "provider-secret" },
  ];
  for (const failure of failures) {
    const prefix = 'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n';
    using server = withProxy(async (_, request) => (await request.json()).stream
      ? new Response(prefix + "data: " + JSON.stringify(failure) + "\n\ndata: [DONE]\n\n",
        { headers: { "Content-Type": "text/event-stream" } })
      : Response.json(failure));
    const json = await server.client.complete({ stream: false }, "fixture", AbortSignal.timeout(2000));
    expect(await json.json()).toEqual({ error: { type: "upstream_error", code: "upstream_error", message: "上游模型调用失败。" } });
    const stream = await server.client.complete({ stream: true }, "fixture", AbortSignal.timeout(2000));
    expect(await stream.text()).toBe(prefix + 'data: {"error":{"code":"upstream_error","type":"upstream_error","message":"LiteLLM completion stream failed"}}\n\n');
  }
});

test("error-like model content, tool arguments, SSE comments and usage frames remain byte-identical", async () => {
  const content = JSON.stringify({ error: "示例", finish_reason: "error" });
  const message = { content, reasoning_content: content, tool_calls: [{ function: { name: "explain", arguments: content } }] };
  const usage = { prompt_tokens: 5, completion_tokens: 2 };
  const json = "  " + JSON.stringify({ choices: [{ message, finish_reason: "tool_calls" }], usage }) + "\n";
  const sse = [": keepalive", "data: " + JSON.stringify({ choices: [{ delta: message }] }),
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
    "data: " + JSON.stringify({ choices: [], usage }), "data: [DONE]", ""].join("\r\n\r\n");
  using server = withProxy(async (_, request) => (await request.json()).stream
    ? new Response(sse, { headers: { "Content-Type": "text/event-stream; charset=utf-8" } })
    : new Response(json, { headers: { "Content-Type": "application/json" } }));
  for (const stream of [true, false]) {
    const response = await server.client.complete({ stream }, "fixture", AbortSignal.timeout(2000));
    expect(await response.text()).toBe(stream ? sse : json);
  }
});

test("SSE preserves usage-only frames with token details and rejects invalid details", async () => {
  const usage = { prompt_tokens: 3, completion_tokens: 1 };
  const valid = [
    usage,
    { ...usage, total_tokens: 4, prompt_tokens_details: { cached_tokens: 2, audio_tokens: 0, cache_write_tokens: 1, image_tokens: 0, text_tokens: 3 },
      completion_tokens_details: { reasoning_tokens: 1, accepted_prediction_tokens: 0, rejected_prediction_tokens: 0, text_tokens: 0 } },
    { ...usage, prompt_tokens_details: null, completion_tokens_details: null },
  ];
  const invalid = [
    { ...usage, detail: "private" },
    { ...usage, error: { message: "private" } },
    { ...usage, prompt_tokens_details: { cached_tokens: "private" } },
    { ...usage, prompt_tokens_details: { cached_tokens: 2, message: "private" } },
    { ...usage, completion_tokens_details: { reasoning_tokens: -1 } },
    { ...usage, completion_tokens_details: [] },
  ];
  for (const [counts, accepted] of [...valid.map(value => [value, true] as const), ...invalid.map(value => [value, false] as const)]) {
    const frame = "data: " + JSON.stringify({ usage: counts }) + "\n\ndata: [DONE]\n\n";
    using server = withProxy(() => new Response(frame, { headers: { "Content-Type": "text/event-stream" } }));
    const text = await (await server.client.complete({}, "fixture", AbortSignal.timeout(5000))).text();
    if (accepted) expect(text).toBe(frame);
    else {
      expect(text).not.toContain("private");
      expect(text).toContain("stream failed");
    }
  }
});

test("duplicate JSON keys cannot hide diagnostics in preserved completion bytes", async () => {
  for (const body of [
    '{"usage":{"prompt_tokens":"private-marker","prompt_tokens":3,"completion_tokens":1}}',
    '{"choices":[{"error":"private-marker","err\\u006fr":null}]}',
    '{"error":{"message":"private-marker"},"error":null,"choices":[]}',
  ]) {
    using server = withProxy(async (_, request) => (await request.json()).stream
      ? new Response("data: " + body + "\n\ndata: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } })
      : new Response(body, { headers: { "Content-Type": "application/json" } }));
    for (const stream of [true, false]) {
      const response = await server.client.complete({ stream }, "fixture", AbortSignal.timeout(5000));
      const text = await response.text();
      expect(text).not.toContain("private-marker");
      expect(text).toContain(stream ? "stream failed" : "upstream_error");
    }
  }
});

test("SSE sanitizes upstream failures across CR, LF, CRLF and mixed line endings", async () => {
  for (const [line, end] of [["\r", "\n\n"], ["\r", "\r\r"], ["\n", "\n\n"], ["\r\n", "\r\n\r\n"], ["\n", "\n\r\n"]] as const) {
    const prefix = 'data: {"choices":' + line + 'data: []}' + end;
    const failure = 'event: message' + line + 'data: {"error":' + line + 'data: {"message":"private-marker"}}' + end;
    using server = withProxy(() => new Response(prefix + failure, { headers: { "Content-Type": "text/event-stream" } }));
    const text = await (await server.client.complete({ stream: true }, "fixture", AbortSignal.timeout(5000))).text();
    expect(text).not.toContain("private-marker");
    expect(text.startsWith(prefix)).toBe(true);
    const events: string[] = [];
    createParser({ onEvent: event => events.push(event.data) }).feed(text);
    expect(events.map(data => JSON.parse(data))).toMatchObject([{ choices: [] }, { error: { code: "upstream_error" } }]);
  }
});

test("SSE keeps split CRLF intact and validates every event before forwarding", async () => {
  const prefix = ': heartbeat\r\ndata: {"choices":[]}\r\n\r\n';
  const failure = 'event: message\rdata: {"error":"private-marker"}\r\n\r\n';
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    for (const byte of new TextEncoder().encode(prefix + failure)) controller.enqueue(Uint8Array.of(byte));
    controller.close();
  } });
  const response = await safeCompletion(new Response(body, { headers: { "Content-Type": "text/event-stream" } }));
  const text = await response.text();
  expect(text.startsWith(prefix)).toBe(true);
  expect(text).toContain("upstream_error");
  expect(text).not.toContain("private-marker");
});

test("SSE accepts padded terminators and Unicode separators in content but blocks data-less error events", async () => {
  const content = "a\u2028event: error\u2029b";
  const frame = "data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\n\n";
  const read = async (text: string) => (await safeCompletion(new Response(text, {
    headers: { "Content-Type": "text/event-stream" },
  }))).text();
  const valid = frame + "data:  [DONE]\n\n";
  expect(await read(valid)).toBe(valid);
  const result = await read(frame + "event: error\rid: private-marker\r\r");
  expect(result.startsWith(frame)).toBe(true);
  expect(result).toContain("upstream_error");
  expect(result).not.toContain("private-marker");
});
