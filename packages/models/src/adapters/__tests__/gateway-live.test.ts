import { expect, test } from "bun:test";
import { createLiteLlmClient, type ManagedModelInput } from "../gateway";

const url = process.env.MOTHERSHIP_TEST_LITELLM_URL;
const key = process.env.MOTHERSHIP_TEST_LITELLM_KEY;
const providerHost = process.env.MOTHERSHIP_TEST_LITELLM_PROVIDER_HOST ?? "host.docker.internal";

function providerResponse(model: string, anthropic: boolean, stream: boolean): Response {
  const id = `test-${crypto.randomUUID()}`;
  const tokenUsage = { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 };
  if (anthropic) {
    const event = (type: string, fields: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
    const message = { id, model, type: "message", role: "assistant", content: [], stop_reason: null,
      stop_sequence: null, usage: { input_tokens: 3, output_tokens: 0 } };
    return new Response([
      event("message_start", { message }), event("content_block_start", { index: 0, content_block: { type: "text", text: "" } }),
      event("content_block_delta", { index: 0, delta: { type: "text_delta", text: "OK" } }), event("content_block_stop", { index: 0 }),
      event("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } }), event("message_stop", {}),
    ].join(""), { headers: { "Content-Type": "text/event-stream" } });
  }
  const created = Math.floor(Date.now() / 1000);
  if (!stream) return Response.json({ id, model, created, object: "chat.completion", usage: tokenUsage,
    choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }] });
  const event = (fields: object) => `data: ${JSON.stringify({ id, model, created, object: "chat.completion.chunk", ...fields })}\n\n`;
  return new Response([
    event({ choices: [{ index: 0, delta: { role: "assistant", content: "OK" }, finish_reason: null }] }),
    event({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
    event({ choices: [], usage: tokenUsage }), "data: [DONE]\n\n",
  ].join(""), { headers: { "Content-Type": "text/event-stream" } });
}

test.skipIf(!url || !key)("pinned LiteLLM executes both protocols and shares spend across scoped keys", async () => {
  const baseURL = new URL(url!);
  const client = createLiteLlmClient({ baseURL, key: key! });
  const suffix = crypto.randomUUID();
  const userId = `adapter-user-${suffix}`;
  const adminId = `adapter-admin-${suffix}`;
  const calledPaths: string[] = [];
  const providerKey = "sk-ant-fixture-adapter";
  const provider = Bun.serve({ port: 0, hostname: "0.0.0.0", async fetch(request) {
    const path = new URL(request.url).pathname;
    const anthropic = path === "/provider/v1/messages";
    if (!anthropic && path !== "/provider/v1/chat/completions") return new Response(null, { status: 404 });
    if (anthropic ? request.headers.get("x-api-key") !== providerKey : request.headers.get("authorization") !== `Bearer ${providerKey}`)
      return new Response(null, { status: 401 });
    calledPaths.push(path);
    const body = await request.json() as { model: string; stream: boolean };
    return providerResponse(body.model, anthropic, body.stream);
  } });

  const openai: ManagedModelInput = { id: `openai-${suffix}`, alias: `openai-${suffix}`, apiKey: providerKey,
    config: { protocol: "openai", baseURL: `http://${providerHost}:${provider.port}/provider/v1/`, model: "fixture-model", contextWindow: 4096,
      inputCostPerMillion: 2, outputCostPerMillion: 5, supportsTools: false, supportsImages: false } };
  const anthropic: ManagedModelInput = { ...openai, id: `anthropic-${suffix}`, alias: `anthropic-${suffix}`,
    config: { ...openai.config, protocol: "anthropic", model: "claude-fixture", cacheReadCostPerMillion: 0.2, cacheWriteCostPerMillion: 3 } };
  const virtualKeys: string[] = [];
  const from = new Date(Date.now() - 1_000).toISOString();
  const run = async (token: string, model: string) => {
    const response = await client.complete({ model, messages: [{ role: "user", content: "fixture prompt" }] }, token, AbortSignal.timeout(10_000));
    if (!response.ok) throw new Error(`Completion rejected (${response.status})`);
    return response.json();
  };
  try {
    await client.setUser({ userId: adminId, budget: 0 });
    const openaiTest = await client.testModel({ ...openai, actorId: adminId, revision: 1 });
    expect(openaiTest).toMatchObject({ ok: true, checks: ["connection", "completion", "stream", "usage"].map((id) => ({ id, status: "passed" })) });
    const anthropicTest = await client.testModel({ ...anthropic, actorId: adminId, revision: 1 });
    expect(anthropicTest).toMatchObject({ ok: true, checks: ["connection", "completion", "stream", "usage"].map((id) => ({ id, status: "passed" })) });
    expect(calledPaths).toEqual(["/provider/v1/chat/completions", "/provider/v1/messages"]);
    await client.upsertModel(openai);
    await client.upsertModel({ ...openai, config: { ...openai.config, inputCostPerMillion: 4 } });
    await client.setUser({ userId, budget: 1 });
    expect(await client.userSpend(userId)).toBe(0);

    for (const organizationId of ["org-one", "org-two"]) {
      const { key: token } = await client.createKey({ userId, models: [openai.alias], blocked: false,
        metadata: { mothershipOrganizationId: organizationId, mothershipWorkspaceId: `workspace-${organizationId}` } });
      virtualKeys.push(token);
      expect(await run(token, openai.alias)).toMatchObject({ choices: [{ message: { content: "OK" } }] });
    }
    const [first, second] = virtualKeys as [string, string];
    const managementDenied = await fetch(new URL("../v2/user/info", baseURL), { headers: { Authorization: `Bearer ${first}` } });
    expect(managementDenied.ok).toBe(false);
    await managementDenied.body?.cancel();

    let spend = 0;
    let rows = await client.usage({ from, to: new Date().toISOString(), userId });
    const waitUntil = Date.now() + 35_000;
    do {
      await Bun.sleep(1_000);
      spend = await client.userSpend(userId);
      rows = await client.usage({ from, to: new Date().toISOString(), userId });
    } while ((spend < 0.000034 || rows.filter((row) => row.spend && row.spend > 0).length < 2) && Date.now() < waitUntil);
    expect(spend).toBeCloseTo(0.000034, 10);
    expect(rows.filter((row) => row.spend && row.spend > 0)).toEqual([
      expect.objectContaining({ userId, model: openai.alias, organizationId: "org-one", inputTokens: 3, outputTokens: 1, spend: expect.closeTo(0.000017, 12) }),
      expect.objectContaining({ userId, model: openai.alias, organizationId: "org-two", inputTokens: 3, outputTokens: 1, spend: expect.closeTo(0.000017, 12) }),
    ]);
    const adminRows = await client.usage({ from, to: new Date().toISOString(), userId: adminId });
    expect(adminRows).toHaveLength(0);
    expect(await client.userSpend(adminId)).toBe(0);
    const systemRows = (await client.usage({ from, to: new Date().toISOString() })).filter(row => row.test?.actorId === adminId);
    expect(systemRows).toHaveLength(2);
    expect(systemRows.every((row) => row.userId === "default_user_id" && row.model.startsWith("mothership-test-") && row.spend === 0.000011)).toBe(true);
    expect(systemRows.map(row => row.test?.modelId).sort()).toEqual([openai.id, anthropic.id].sort());
    expect(systemRows.every(row => row.test?.revision === 1)).toBe(true);
    const modelList = await fetch(new URL("models", baseURL), { headers: { Authorization: `Bearer ${key}` } });
    const listed = await modelList.json() as { data: { id: string }[] };
    expect(listed.data.filter((item) => systemRows.some((row) => row.model === item.id))).toEqual([]);

    const pageParams = new URLSearchParams({ user_id: userId, page_size: "1", sort_order: "asc",
      start_date: from.slice(0, 19).replace("T", " "), end_date: new Date(Date.now() + 1_000).toISOString().slice(0, 19).replace("T", " ") });
    const fetchPage = async (page: number) => {
      pageParams.set("page", String(page));
      const response = await fetch(new URL(`../spend/logs/v2?${pageParams}`, baseURL), { headers: { Authorization: `Bearer ${key}` } });
      return response.json();
    };
    expect(await fetchPage(1)).toMatchObject({ total: 2, data: [{ request_id: rows[0]!.id }] });
    expect(await fetchPage(2)).toMatchObject({ total: 2, data: [{ request_id: rows[1]!.id }] });
    await expect(run(first, "unlisted-model")).rejects.toBeDefined();

    await client.setUser({ userId, budget: 0.00001 });
    expect(await client.userSpend(userId)).toBeCloseTo(0.000034, 10);
    await expect(run(first, openai.alias)).rejects.toBeDefined();
    await expect(run(second, openai.alias)).rejects.toBeDefined();

    await client.setUser({ userId, budget: 1 });
    await client.updateKey({ key: first, models: [], blocked: false });
    await expect(run(first, openai.alias)).rejects.toBeDefined();
    await client.deleteKey(second);
    await expect(run(second, openai.alias)).rejects.toBeDefined();
  } finally {
    await Promise.allSettled([client.deleteModel(openai.id), ...virtualKeys.map((token) => client.deleteKey(token))]);
    provider.stop(true);
  }
}, 85_000);
