import type { GatewayModelConfig, ModelTestResult } from "../../contracts";

/** A server-owned upstream deployment. The alias and ID can identify an immutable revision. */
export type ManagedModelInput = { id: string; alias: string; config: GatewayModelConfig; apiKey: string };

/** Normalized spend ledger data without request content or credentials. */
export type LiteUsageRow = {
  id: string; startedAt: string; userId: string; model: string; organizationId: string | null;
  inputTokens: number; outputTokens: number; spend: number | null; pending: boolean;
  test?: { actorId: string; modelId: string; revision?: number };
};

/** The management and execution operations used by the Mothership control plane. */
export interface LiteLlmClient {
  upsertModel(input: ManagedModelInput): Promise<void>;
  deleteModel(id: string): Promise<void>;
  testModel(input: ManagedModelInput & { actorId: string; revision: number }): Promise<ModelTestResult>;
  setUser(input: { userId: string; budget: number; spend?: number }): Promise<void>;
  userSpend(userId: string): Promise<number>;
  createKey(input: { userId: string; models: string[]; metadata: Record<string, string>; blocked: boolean }): Promise<{ key: string }>;
  updateKey(input: { key: string; models: string[]; blocked: boolean }): Promise<void>;
  deleteKey(key: string): Promise<void>;
  usage(input: { from: string; to: string; userId?: string }): Promise<LiteUsageRow[]>;
  complete(input: Record<string, unknown>, key: string, signal: AbortSignal): Promise<Response>;
}

/** An upstream status and a local diagnostic safe to show without the upstream body. */
export class GatewayUpstreamError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "GatewayUpstreamError";
  }
}

const managementTimeout = 15_000;
const completionTimeout = 600_000;
const probeTimeout = 45_000;
const pageSize = 100;
const maxUsagePages = 500;
const llmRoutes = ["llm_api_routes"];
const sseBreak = /\r?\n\r?\n/;

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function nonnegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function count(value: unknown): value is number {
  return nonnegative(value) && Number.isSafeInteger(value);
}

function invalidResponse(): GatewayUpstreamError {
  return new GatewayUpstreamError(502, "LiteLLM returned invalid management data");
}

async function json(response: Response): Promise<Record<string, unknown>> {
  const value = object(await response.json().catch(() => undefined));
  if (!value) throw invalidResponse();
  return value;
}

async function discard(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => {});
}

function modelPayload({ id, alias, apiKey, config }: ManagedModelInput) {
  const base = URL.parse(config.baseURL);
  if (!base || !["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash)
    throw new GatewayUpstreamError(400, "Invalid model provider URL");
  let path = base.pathname.replace(/\/+$/, "");
  if (config.protocol === "anthropic") {
    if (!path.endsWith("/v1/messages")) path += path.endsWith("/v1") ? "/messages" : "/v1/messages";
  } else {
    path = path.replace(/\/chat\/completions$/, "") || "/v1";
  }
  return {
    model_name: alias,
    litellm_params: {
      model: `${config.protocol}/${config.model}`,
      api_base: `${base.origin}${path}`,
      api_key: apiKey,
      input_cost_per_token: config.inputCostPerMillion / 1_000_000,
      output_cost_per_token: config.outputCostPerMillion / 1_000_000,
      cache_read_input_token_cost: config.cacheReadCostPerMillion === undefined ? null : config.cacheReadCostPerMillion / 1_000_000,
      cache_creation_input_token_cost: config.cacheWriteCostPerMillion === undefined ? null : config.cacheWriteCostPerMillion / 1_000_000,
    },
    model_info: { id, max_input_tokens: config.contextWindow, supports_function_calling: config.supportsTools, supports_vision: config.supportsImages },
  };
}

function sseData(frame: string): string {
  return frame.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
}

/** Replaces LiteLLM error events even when the proxy already sent HTTP 200. */
function safeCompletion(response: Response): Response {
  const contentType = response.headers.get("content-type");
  const headers = contentType ? { "Content-Type": contentType } : undefined;
  if (!contentType?.startsWith("text/event-stream") || !response.body)
    return new Response(response.body, { status: response.status, headers });

  const encoder = new TextEncoder();
  const streamError = encoder.encode('data: {"error":{"message":"LiteLLM completion stream failed"}}\n\n');
  let buffer = "";
  const stream = response.body.pipeThrough(new TextDecoderStream()).pipeThrough(new TransformStream<string, Uint8Array>({
    transform(chunk, controller) {
      buffer += chunk;
      let delimiter = sseBreak.exec(buffer);
      while (delimiter) {
        const boundary = delimiter.index + delimiter[0].length;
        const frame = buffer.slice(0, delimiter.index);
        try {
          const data = sseData(frame);
          if (/^event:\s*error\s*$/m.test(frame) || (data && data !== "[DONE]" && object(JSON.parse(data))?.error)) {
            controller.enqueue(streamError);
            controller.terminate();
            return;
          }
        } catch {
          controller.enqueue(streamError);
          controller.terminate();
          return;
        }
        controller.enqueue(encoder.encode(buffer.slice(0, boundary)));
        buffer = buffer.slice(boundary);
        delimiter = sseBreak.exec(buffer);
      }
      if (buffer.length > 4_194_304) {
        controller.enqueue(streamError);
        controller.terminate();
      }
    },
    flush(controller) {
      if (buffer.trim()) controller.enqueue(streamError);
    },
  }));
  return new Response(stream, { status: response.status, headers });
}

/** Reads the terminal OpenAI SSE frame and the completion/usage evidence without retaining output. */
async function probeStream(response: Response): Promise<{ completed: boolean; streamed: boolean; usage: boolean }> {
  const result = { completed: false, streamed: false, usage: false };
  if (!response.headers.get("content-type")?.startsWith("text/event-stream") || !response.body) {
    await discard(response);
    return result;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let size = 0;
  try {
    while (!result.streamed) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 1_048_576) break;
      buffer += decoder.decode(value, { stream: true });
      let delimiter = sseBreak.exec(buffer);
      while (delimiter) {
        const frame = buffer.slice(0, delimiter.index);
        buffer = buffer.slice(delimiter.index + delimiter[0].length);
        const data = sseData(frame);
        if (data === "[DONE]") {
          result.streamed = true;
          break;
        }
        if (data) {
          const chunk = object(JSON.parse(data));
          if (!chunk || chunk.error) return result;
          if (Array.isArray(chunk.choices) && chunk.choices.some((choice: unknown) => {
            const delta = object(object(choice)?.delta);
            return [delta?.content, delta?.reasoning_content].some(value => typeof value === "string" && value.length > 0);
          })) result.completed = true;
          const usage = object(chunk.usage);
          if (count(usage?.prompt_tokens) && usage.prompt_tokens > 0 && count(usage.completion_tokens) && usage.completion_tokens > 0)
            result.usage = true;
        }
        delimiter = sseBreak.exec(buffer);
      }
    }
    return result;
  } catch {
    return result;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function usageTimestamp(value: unknown): string {
  if (typeof value !== "string") throw invalidResponse();
  const time = Date.parse(value);
  if (!Number.isFinite(time)) throw invalidResponse();
  return new Date(time).toISOString();
}

function timestampQuery(time: number): string {
  return new Date(time).toISOString().slice(0, 19).replace("T", " ");
}

function usageRow(value: unknown): LiteUsageRow {
  const row = object(value);
  if (!row || typeof row.request_id !== "string" || !row.request_id || typeof row.user !== "string" || typeof row.model !== "string")
    throw invalidResponse();
  const metadata = typeof row.metadata === "string" ? object(JSON.parse(row.metadata)) : object(row.metadata);
  const attribution = object(metadata?.spend_logs_metadata);
  const organizationId = attribution?.mothershipOrganizationId;
  const test = attribution?.mothershipPurpose === "model_connection_test" && typeof attribution.mothershipActorId === "string" &&
    typeof attribution.mothershipModelId === "string" ? { actorId: attribution.mothershipActorId, modelId: attribution.mothershipModelId,
      ...(count(attribution.mothershipModelRevision) && attribution.mothershipModelRevision > 0 ? { revision: attribution.mothershipModelRevision } : {}) } : undefined;
  const inputTokens = count(row.prompt_tokens) ? row.prompt_tokens : null;
  const outputTokens = count(row.completion_tokens) ? row.completion_tokens : null;
  const pending = !nonnegative(row.spend) || inputTokens === null || outputTokens === null || row.status === "pending";
  return {
    id: row.request_id, userId: row.user,
    model: typeof row.model_group === "string" && row.model_group ? row.model_group : row.model,
    startedAt: usageTimestamp(row.startTime), organizationId: typeof organizationId === "string" && organizationId ? organizationId : null,
    inputTokens: inputTokens ?? 0, outputTokens: outputTokens ?? 0,
    spend: pending ? null : row.spend as number, pending, ...(test ? { test } : {}),
  };
}

/** Connects to LiteLLM's isolated management API and authenticated OpenAI completion endpoint. */
export function createLiteLlmClient({ baseURL, key }: { baseURL: URL; key: string }): LiteLlmClient {
  const root = new URL(baseURL);
  root.pathname = `${root.pathname.replace(/\/+$/, "").replace(/\/v1$/, "")}/`;
  root.search = "";
  root.hash = "";

  async function call(path: string, options: { body?: object; method?: string; key?: string; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<Response> {
    const timeout = AbortSignal.timeout(options.timeoutMs ?? managementTimeout);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    try {
      return await fetch(new URL(path, root), {
        method: options.method ?? (options.body ? "POST" : "GET"), redirect: "error", signal,
        headers: { Authorization: `Bearer ${options.key ?? key}`, ...(options.body ? { "Content-Type": "application/json" } : {}) },
        body: options.body ? JSON.stringify(options.body) : undefined,
      });
    } catch {
      throw new GatewayUpstreamError(signal.aborted ? 504 : 502, "Could not reach LiteLLM");
    }
  }

  async function successful(response: Response): Promise<Response> {
    if (response.ok) return response;
    await discard(response);
    throw new GatewayUpstreamError(response.status, `LiteLLM rejected the request (${response.status})`);
  }

  async function write(path: string, body: object): Promise<void> {
    await discard(await successful(await call(path, { body })));
  }

  function userInfo(userId: string): Promise<Response> {
    return call(`v2/user/info?${new URLSearchParams({ user_id: userId })}`);
  }

  async function issueKey(input: Parameters<LiteLlmClient["createKey"]>[0], duration?: string): Promise<{ key: string }> {
    const result = await json(await successful(await call("key/generate", { body: {
      user_id: input.userId, models: input.models, blocked: input.blocked || input.models.length === 0,
      allowed_routes: llmRoutes, metadata: { spend_logs_metadata: input.metadata }, ...(duration ? { duration } : {}),
    } })));
    if (typeof result.key !== "string" || !result.key) throw invalidResponse();
    return { key: result.key };
  }

  const client: LiteLlmClient = {
    async upsertModel(input) {
      const body = modelPayload(input);
      const response = await call(`model/${encodeURIComponent(input.id)}/update`, { method: "PATCH", body });
      if (response.status === 404) {
        await discard(response);
        await write("model/new", body);
      } else {
        await discard(await successful(response));
      }
    },
    async deleteModel(id) {
      const response = await call("model/delete", { body: { id } });
      if (response.status === 400) {
        // This version reports a missing stored deployment as a specific 400 error.
        const detail = object(object(await response.json().catch(() => undefined))?.error)?.message;
        const missing = `Model with id=${id} not found in db`;
        if (object(detail)?.error === missing || detail === `{'error': '${missing}'}`) return;
        throw new GatewayUpstreamError(400, "LiteLLM rejected model removal");
      }
      await discard(response.status === 404 ? response : await successful(response));
    },
    async testModel(input) {
      const testedAt = new Date().toISOString();
      const checks: ModelTestResult["checks"] = [
        { id: "connection", status: "skipped" }, { id: "completion", status: "skipped" },
        { id: "stream", status: "skipped" }, { id: "usage", status: "skipped" },
      ];
      const update = (id: ModelTestResult["checks"][number]["id"], passed: boolean, message: string) => {
        const check = checks.find((item) => item.id === id)!;
        check.status = passed ? "passed" : "failed";
        check.message = passed ? undefined : message;
      };
      const id = crypto.randomUUID();
      const alias = `mothership-test-${id}`;
      try {
        await client.upsertModel({ ...input, id, alias });
        // Configuration validation uses LiteLLM's server-side system identity, independent of personal quotas.
        const response = await client.complete({ model: alias, messages: [{ role: "user", content: "Reply with the single word OK." }],
          max_tokens: 32, stream: true, stream_options: { include_usage: true },
          metadata: { spend_logs_metadata: { mothershipPurpose: "model_connection_test", mothershipActorId: input.actorId,
            mothershipModelId: input.id, mothershipModelRevision: input.revision } } }, key, AbortSignal.timeout(probeTimeout));
        await successful(response);
        update("connection", true, "");
        const evidence = await probeStream(response);
        update("completion", evidence.completed, "The model returned no completion text");
        update("stream", evidence.streamed, "The model did not finish the completion stream");
        update("usage", evidence.usage, "The model did not report input and output token usage");
      } catch (error) {
        const status = error instanceof GatewayUpstreamError ? error.status : undefined;
        const message = status === 429 ? "系统测试请求受限（429），请检查网关系统预算或上游限流后重试。" :
          status === 401 || status === 403 ? `鉴权失败（${status}），请检查网关配置和上游 API Key。` :
          status === 400 || status === 422 ? `请求被拒绝（${status}），请检查上游协议、模型 ID 和请求参数。` :
          status === 504 ? "连接或响应超时，请检查上游地址和网络后重试。" :
          status ? `模型网关返回错误（${status}），请检查服务状态后重试。` : "无法完成模型请求，请检查网关和上游连接。";
        update("connection", false, message);
      } finally {
        const cleanup = await Promise.allSettled([client.deleteModel(id)]);
        if (cleanup.some((entry) => entry.status === "rejected")) update("connection", false, "Could not remove temporary model test resources");
      }
      return { ok: checks.every((check) => check.status === "passed"), checks, testedAt };
    },
    async setUser({ userId, budget, spend }) {
      const body = { user_id: userId, max_budget: budget, ...(spend === undefined ? {} : { spend }) };
      const existing = await userInfo(userId);
      if (existing.status === 404) {
        await discard(existing);
        const created = await call("user/new", { body: { ...body, user_role: "internal_user", auto_create_key: false } });
        if (created.status !== 409) {
          await discard(await successful(created));
          return;
        }
        // Another request may have provisioned the same account during lookup.
        await discard(created);
      } else {
        await discard(await successful(existing));
      }
      await write("user/update", body);
    },
    async userSpend(userId) {
      const result = await json(await successful(await userInfo(userId)));
      if (result.user_id !== userId || !nonnegative(result.spend)) throw invalidResponse();
      return result.spend;
    },
    createKey: issueKey,
    async updateKey({ key, models, blocked }) {
      await write("key/update", { key, models, blocked: blocked || models.length === 0, allowed_routes: llmRoutes });
    },
    async deleteKey(key) {
      const response = await call("key/delete", { body: { keys: [key] } });
      await discard(response.status === 404 ? response : await successful(response));
    },
    async usage({ from, to, userId }) {
      const start = Date.parse(from);
      const end = Date.parse(to);
      if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) throw new GatewayUpstreamError(400, "Invalid usage time range");
      const query = new URLSearchParams({ start_date: timestampQuery(start), end_date: timestampQuery(Math.ceil(end / 1000) * 1000),
        page_size: String(pageSize), sort_by: "startTime", sort_order: "asc" });
      if (userId !== undefined) query.set("user_id", userId);
      const rows: LiteUsageRow[] = [];
      const seen = new Set<string>();
      const signal = AbortSignal.timeout(45_000);
      let exactTotal: number | undefined;
      for (let page = 1; page <= maxUsagePages; page += 1) {
        query.set("page", String(page));
        const result = await json(await successful(await call(`spend/logs/v2?${query}`, { signal })));
        if (!Array.isArray(result.data) || result.data.length > pageSize || result.page !== page || result.page_size !== pageSize ||
          !count(result.total) || typeof result.total_is_capped !== "boolean") throw invalidResponse();
        if (!result.total_is_capped) {
          if (exactTotal !== undefined && exactTotal !== result.total) throw invalidResponse();
          exactTotal = result.total;
        } else if (exactTotal !== undefined) throw invalidResponse();
        for (const value of result.data) {
          let row: LiteUsageRow;
          try { row = usageRow(value); } catch { throw invalidResponse(); }
          if (seen.has(row.id) || (userId !== undefined && row.userId !== userId)) throw invalidResponse();
          seen.add(row.id);
          const time = Date.parse(row.startedAt);
          if (time >= start && time < end) rows.push(row);
        }
        if (exactTotal !== undefined && seen.size === exactTotal) return rows;
        if (result.data.length === 0 && result.total_is_capped) return rows;
        if (result.data.length === 0 || (exactTotal !== undefined && seen.size > exactTotal)) throw invalidResponse();
      }
      throw new GatewayUpstreamError(502, "LiteLLM usage exceeds the page limit; shorten the date range");
    },
    async complete(input, key, signal) {
      const response = await call("v1/chat/completions", { body: input, key, signal, timeoutMs: completionTimeout });
      if (response.ok) return safeCompletion(response);
      await discard(response);
      return Response.json({ error: "LiteLLM rejected the completion request" }, { status: response.status });
    },
  };
  return client;
}
