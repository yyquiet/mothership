import { createParser } from "eventsource-parser";
import { GatewayError } from "../gateway-types";
import { modelMessages } from "../errors";
import { rejectedProbe } from "../test-results";
import type { GatewayModelConfig, ModelTestResult } from "../../contracts";
import { probeModel } from "./probe";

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
  userSpend(userId: string, signal?: AbortSignal): Promise<number>;
  createKey(input: { userId: string; models: string[]; metadata: Record<string, string>; blocked: boolean }, duration?: string): Promise<{ key: string }>;
  updateKey(input: { key: string; models: string[]; blocked: boolean }): Promise<void>;
  deleteKey(key: string): Promise<void>;
  usage(input: { from: string; to: string; userId?: string }): Promise<LiteUsageRow[]>;
  complete(input: Record<string, unknown>, key: string, signal: AbortSignal): Promise<Response>;
}

/** An upstream status and a local diagnostic safe to show without the upstream body. */
export class GatewayUpstreamError extends Error {
  constructor(readonly status: number, message: string,
    readonly kind: "http" | "connection" | "timeout" | "invalid" | "pages" = "http") {
    super(message);
    this.name = "GatewayUpstreamError";
  }
}

/** Management and budget calls never use a provider status as a console HTTP status. */
export function managementFailure(error: GatewayUpstreamError, syncing = false) {
  const status = syncing ? 503 : error.status === 504 ? 504 : 502;
  const code = error.kind === "pages" ? "MODEL_USAGE_PAGE_LIMIT" :
    error.kind === "invalid" ? "MODEL_GATEWAY_INVALID_RESPONSE" :
    error.status === 504 || error.status === 408 ? "MODEL_GATEWAY_TIMEOUT" :
    error.status === 401 || error.status === 403 ? "MODEL_GATEWAY_AUTH_FAILED" :
    error.status === 429 ? "MODEL_GATEWAY_RATE_LIMITED" :
    error.status < 500 ? "MODEL_GATEWAY_REJECTED" : "MODEL_GATEWAY_FAILED";
  return new GatewayError(status, code, syncing ? modelMessages.MODEL_SYNC_FAILED : undefined);
}

const managementTimeout = 15_000;
const completionTimeout = 600_000;
const probeTimeout = 45_000;
// Non-stream JSON must be inspected before delivery. Bound the decoded body even without Content-Length.
const maxCompletionBytes = 32 * 1024 * 1024;
const pageSize = 100;
const maxUsagePages = 500;
const llmRoutes = ["llm_api_routes"];
// A CRLF is one line ending, even when a second ending is needed to finish a frame.
const sseBreak = /(?:\r\n|\r(?!\n)|\n){2}/;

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
  return new GatewayUpstreamError(502, "LiteLLM returned invalid management data", "invalid");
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
    throw new GatewayUpstreamError(400, "Invalid model provider URL", "invalid");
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

function completionFailure(status: number, quota = false) {
  const code = quota ? "insufficient_quota" : status === 429 ? "rate_limit_exceeded" : "upstream_error";
  return Response.json({ error: { code, type: code, message: quota ? "本周期额度已用完，请联系系统管理员。" :
    status === 429 ? "上游模型请求受限，请稍后重试。" : "上游模型调用失败。" } }, { status });
}

// JSON.parse keeps only the last occurrence of a key. Before forwarding the original
// bytes, reject ambiguous objects, including names written with JSON escapes. The
// parser already validated the grammar, so only object boundaries and strings matter.
function parseCompletion(text: string): unknown {
  const value: unknown = JSON.parse(text);
  const objects: Set<string>[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "{") objects.push(new Set());
    else if (text[i] === "}") objects.pop();
    else if (text[i] === '"') {
      const start = i;
      let escaped = false;
      while (text[++i] !== '"') {
        if (text[i] === "\\") { escaped = true; i++; }
      }
      const end = i;
      while (i + 1 < text.length && /\s/.test(text[i + 1]!)) i++;
      if (text[i + 1] !== ":") continue;
      const key = escaped ? JSON.parse(text.slice(start, end + 1)) as string : text.slice(start + 1, end);
      const keys = objects.at(-1)!;
      if (keys.has(key)) throw invalidResponse();
      keys.add(key);
    }
  }
  return value;
}

const usageDetailFields: Readonly<Record<string, readonly string[]>> = {
  prompt_tokens_details: ["audio_tokens", "cache_write_tokens", "cached_tokens", "image_tokens", "text_tokens"],
  completion_tokens_details: ["accepted_prediction_tokens", "audio_tokens", "reasoning_tokens", "rejected_prediction_tokens", "text_tokens"],
};

/** Some gateways omit choices on the final usage frame. Only forward documented counters and token details. */
export function isUsageOnlyCompletion(value: unknown) {
  const result = object(value);
  if (!result || Object.keys(result).length !== 1 || !Object.hasOwn(result, "usage")) return false;
  const usage = object(result.usage);
  return !!usage && count(usage.prompt_tokens) && count(usage.completion_tokens) &&
    Object.entries(usage).every(([key, value]) => {
      if (["prompt_tokens", "completion_tokens", "total_tokens"].includes(key)) return count(value);
      if (!Object.hasOwn(usageDetailFields, key)) return false;
      const details = object(value);
      return value === null || (!!details && Object.entries(details).every(([field, tokens]) =>
        usageDetailFields[key]!.includes(field) && count(tokens)));
    });
}

// Inspect only protocol fields. Content, reasoning and tool arguments may themselves describe errors.
function completionEnvelope(value: unknown, streaming = false) {
  const result = object(value);
  if (result?.error != null) return "error";
  if (streaming && isUsageOnlyCompletion(result)) return "ok";
  if (!Array.isArray(result?.choices) || result.detail != null) return "invalid";
  for (const item of result.choices) {
    const choice = object(item);
    if (!choice) return "invalid";
    if (choice.error != null || choice.finish_reason === "error") return "error";
  }
  return "ok";
}

/** Check the complete non-stream envelope before releasing any bytes. Keep valid model output byte-for-byte. */
export async function safeCompletion(response: Response): Promise<Response> {
  const contentType = response.headers.get("content-type");
  const headers = contentType ? { "Content-Type": contentType } : undefined;
  if (!response.body) return completionFailure(502);
  if (contentType?.split(";")[0]?.trim().toLowerCase() !== "text/event-stream") {
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (size > maxCompletionBytes) return completionFailure(502);
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks, size);
      const result = completionEnvelope(parseCompletion(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
      if (result !== "ok") return completionFailure(result === "error" ? response.status : 502);
      return new Response(bytes, { status: response.status, headers });
    } catch { return completionFailure(502); }
  }

  const encoder = new TextEncoder();
  const streamError = encoder.encode('data: {"error":{"code":"upstream_error","type":"upstream_error","message":"LiteLLM completion stream failed"}}\n\n');
  let buffer = "";
  let trailingCR = false;
  const parser = createParser({
    onEvent({ data, event }) {
      if (event === "error" || (data && data.trimStart() !== "[DONE]" && completionEnvelope(parseCompletion(data), true) !== "ok"))
        throw invalidResponse();
    },
  });
  const stream = response.body.pipeThrough(new TextDecoderStream()).pipeThrough(new TransformStream<string, Uint8Array>({
    transform(chunk, controller) {
      if (!chunk) return;
      // Preserve the second half of a split CRLF already counted as the final CR of a frame.
      if (trailingCR && chunk.startsWith("\n")) {
        controller.enqueue(encoder.encode("\n"));
        chunk = chunk.slice(1);
      }
      trailingCR = false;
      buffer += chunk;
      let delimiter = sseBreak.exec(buffer);
      while (delimiter) {
        const boundary = delimiter.index + delimiter[0].length;
        const frame = buffer.slice(0, delimiter.index);
        try {
          // The parser defers a trailing CR. Inspect a complete event with an unambiguous
          // terminator, then release the original bytes including comments and separators.
          // Error events without data are not dispatched. Match only physical SSE lines,
          // since Unicode line separators can occur inside JSON string values.
          if (/(?:^|[\r\n])event:[ \t]*error[ \t]*(?=[\r\n]|$)/.test(frame)) throw invalidResponse();
          parser.feed(frame + "\n\n");
        } catch {
          controller.enqueue(streamError);
          controller.terminate();
          return;
        }
        trailingCR = boundary === buffer.length && buffer.endsWith("\r");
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
      throw new GatewayUpstreamError(signal.aborted ? 504 : 502, "Could not reach LiteLLM", signal.aborted ? "timeout" : "connection");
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

  function userInfo(userId: string, signal?: AbortSignal): Promise<Response> {
    return call(`v2/user/info?${new URLSearchParams({ user_id: userId })}`, { signal });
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
        ...(input.config.supportsTools ? [{ id: "tools" as const, status: "skipped" as const }, { id: "toolResult" as const, status: "skipped" as const }] : []),
      ];
      const fail = (failure: Pick<ModelTestResult["checks"][number], "code" | "message" | "details">) => {
        checks[0] = { id: "connection", status: "failed", ...failure };
      };
      let signal: AbortSignal | undefined;
      let cleanupFailure: ModelTestResult["cleanupFailure"];
      const id = crypto.randomUUID();
      const alias = `mothership-test-${id}`;
      try {
        await client.upsertModel({ ...input, id, alias });
        // Configuration validation uses LiteLLM's server-side system identity, independent of personal quotas.
        const deadline = AbortSignal.timeout(probeTimeout);
        signal = deadline;
        await probeModel(input.config.supportsTools, async body => successful(await client.complete({ ...body, model: alias,
          metadata: { spend_logs_metadata: { mothershipPurpose: "model_connection_test", mothershipActorId: input.actorId,
            mothershipModelId: input.id, mothershipModelRevision: input.revision } } }, key, deadline)), checks);
      } catch (error) {
        if (error instanceof GatewayUpstreamError && error.kind === "http" && error.status >= 400 && error.status <= 599)
          fail(rejectedProbe(error.status));
        else {
          const code = signal?.aborted || (error instanceof GatewayUpstreamError && error.kind === "timeout")
            ? "MODEL_TEST_TIMEOUT" : "MODEL_TEST_CONNECTION_FAILED";
          fail({ code, message: modelMessages[code] });
        }
      } finally {
        const cleanup = await Promise.allSettled([client.deleteModel(id)]);
        if (cleanup.some((entry) => entry.status === "rejected")) {
          const failure = { code: "MODEL_TEST_CLEANUP_FAILED", message: modelMessages.MODEL_TEST_CLEANUP_FAILED } as const;
          if (checks.some(check => check.status === "failed")) cleanupFailure = failure;
          else fail(failure);
        }
      }
      return { ok: checks.every((check) => check.status === "passed"), checks, testedAt, ...(cleanupFailure && { cleanupFailure }) };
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
    async userSpend(userId, signal) {
      const result = await json(await successful(await userInfo(userId, signal)));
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
      if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) throw new GatewayUpstreamError(400, "Invalid usage time range", "invalid");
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
      throw new GatewayUpstreamError(502, "LiteLLM usage exceeds the page limit; shorten the date range", "pages");
    },
    async complete(input, key, signal) {
      const response = await call("v1/chat/completions", { body: input, key, signal, timeoutMs: completionTimeout });
      if (response.ok) return safeCompletion(response);
      const error = object(object(await response.json().catch(() => undefined))?.error);
      const quota = response.status === 429 && [error?.type, error?.code].some(value => value === "insufficient_quota" || value === "budget_exceeded");
      return completionFailure(response.status, quota);
    },
  };
  return client;
}
