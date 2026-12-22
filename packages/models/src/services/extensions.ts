import { EventSourceParserStream } from "eventsource-parser/stream";
import { settlementResponse } from "../adapters/settlement";
import type { Actor } from "@mothership/identity";
import type { ExtensionQuota } from "../../contracts";
import { GatewayUpstreamError, isUsageOnlyCompletion, managementFailure, type LiteLlmClient } from "../adapters/gateway";
import { GatewayError, type GatewayManagement } from "../gateway-types";
import { createGatewayRepository } from "../repositories/gateway";
import { modelRoute } from "./catalog";
import { budgetPeriod, validMoney } from "./gateway-utils";

/** 与个人用户的 mothership: 前缀不重叠，账单只能由虚拟 Key 的持有人决定。 */
export const extensionPrefix = "mothership-extension:";
type Repository = ReturnType<typeof createGatewayRepository>;
type Policy = { budget: number; paused: boolean };
type Change = { actor: Actor; installationRevision: number; revision: number; policy?: Policy };
type Chat = { modelId: string; messages: { role: string; content: string }[] };

/** 调用前和交付前均按安装代次、当前生效模型与扩展专属授权判定。 */
type Issue = "modelMissing" | "modelDisabled" | "budgetPaused" | "budgetEmpty" | "gatewayUnavailable" | "spendUnconfirmed";
export function createExtensionModels(repository: Repository, client: LiteLlmClient, directory: GatewayManagement["extensions"], configured = true) {
  // 同一个网关的目录和管理页共享在途查询。仅缓存消费额，不共享授权判断或实际扣费请求。
  const previews = new Map<string, { revision: number; period: string; spend: Promise<number | undefined> }>();
  let activePreviews = 0;
  function previewSpend(id: string, revision: number, period: string) {
    const cached = previews.get(id);
    if (cached?.revision === revision && cached.period === period) return cached.spend;
    // 旧快照不能挤掉新修订；满载时不排队，已在途的相同查询仍可加入。
    if (activePreviews >= 4 || (cached && (cached.revision > revision || cached.period > period))) return;
    activePreviews++;
    const deadline = AbortSignal.timeout(1200);
    const forget = () => { if (previews.get(id) === entry) previews.delete(id); };
    // 共享查询独立计时，某个页面的剩余等待时间不能截断其他页面的查询。
    const spend = Promise.resolve().then(() => client.userSpend(extensionPrefix + id, deadline)).then(value => {
      if (deadline.aborted) { forget(); return undefined; }
      setTimeout(forget, 5000).unref();
      return value;
    }, error => {
      forget();
      if (!deadline.aborted) throw error;
      return undefined;
    }).finally(() => { activePreviews--; });
    const entry = { revision, period, spend };
    previews.set(id, entry);
    return spend;
  }
  async function issues(id: string, preview?: AbortSignal): Promise<Issue[]> {
    const { models, budget } = await repository.extensionState(id);
    const result: Issue[] = [];
    if (!models.length) result.push("modelMissing");
    else if (!models.some(m => m.enabled && m.active)) result.push("modelDisabled");
    if (!configured) result.push("gatewayUnavailable");
    if (budget?.paused) result.push("budgetPaused");
    if (!budget || Number(budget.budget) <= 0) result.push("budgetEmpty");
    else if (preview && !result.length && budget.periodStart.toISOString() === budgetPeriod().start) {
      // 跨月首调由 allowance 重置基线；这里只读取当月消费，不同步账户或申请 Key。
      try {
        preview.throwIfAborted();
        const spend = await previewSpend(id, budget.revision, budget.periodStart.toISOString());
        if (spend === undefined || preview.aborted) result.push("spendUnconfirmed");
        else if (spend + 1e-8 < Number(budget.spendBaseline)) result.push("gatewayUnavailable");
        else if (spend - Number(budget.spendBaseline) >= Number(budget.budget)) result.push("budgetEmpty");
      } catch { result.push(preview.aborted ? "spendUnconfirmed" : "gatewayUnavailable"); }
    }
    return result;
  }
  async function authorized(tx: Repository, id: string, generation: string, modelId: string) {
    const [instance] = await tx.extensions(directory, [id]);
    if (!instance?.active || instance.generation !== generation) throw new GatewayError(403, "MODEL_EXTENSION_INACTIVE");
    const model = await tx.model(modelId);
    if (!model?.enabled || model.deletedAt || !model.activeConfig || !model.extensionIds?.includes(id))
      throw new GatewayError(403, "MODEL_EXTENSION_DENIED");
    return modelRoute(model);
  }

  // 只在首次使用或管理额度时创建独立账本。重置只改基线，不改 LiteLLM 历史消费。
  async function allowance(tx: Repository, id: string, change?: Change): Promise<ExtensionQuota> {
    const [instance] = await tx.extensions(directory, [id]);
    if (change) {
      await tx.authorize(change.actor.userId, [change.policy ? "budget.update" : "budget.reset"]);
      if (instance && instance.installationRevision !== change.installationRevision)
        throw new GatewayError(409, "MODEL_EXTENSION_INSTALL_CHANGED");
    }
    if (!instance?.installed) throw new GatewayError(404, "MODEL_EXTENSION_UNAVAILABLE");
    const period = budgetPeriod(), userId = extensionPrefix + id;
    const row = await tx.budgetFor(id, period.start);
    if (change && row.revision !== change.revision)
      throw new GatewayError(409, "MODEL_EXTENSION_BUDGET_CHANGED");
    const budget = change?.policy?.budget ?? Number(row.budget), paused = change?.policy?.paused ?? row.paused;
    let baseline = Number(row.spendBaseline), spend: number;
    const reset = row.periodStart.toISOString() !== period.start || (!!change && !change.policy);
    try {
      await client.setUser({ userId, budget: baseline + budget });
      spend = await client.userSpend(userId);
      if (spend + 1e-8 < baseline) throw new GatewayError(503, "MODEL_EXTENSION_BASELINE_MISMATCH");
      if (reset) {
        baseline = spend;
        await client.setUser({ userId, budget: baseline + budget });
      }
    } catch (error) {
      if (error instanceof GatewayError) throw error;
      throw error instanceof GatewayUpstreamError ? managementFailure(error, true) : new GatewayError(503, "MODEL_SYNC_FAILED");
    }
    const updated = reset || change ? await tx.updateBudget(row.id, { budget: String(budget), paused,
      spendBaseline: String(baseline), periodStart: new Date(period.start),
      ...(change ? { revision: row.revision + 1 } : {}) }) : row;
    if (change) await tx.audit(change.actor.userId, change.policy ? "extension.budget" : "extension.reset", [id], { budget, paused, baseline });
    if (change) await tx.extensionEvent?.(id, change.actor.userId, { action: change.policy ? "budget" : "reset", previous: Number(row.budget), budget, paused });
    const used = Math.max(0, spend - baseline);
    return { id, key: instance.key, installationRevision: instance.installationRevision, active: instance.active, installed: true,
      revision: updated.revision, budget, paused, used, remaining: Math.max(0, budget - used), nextResetAt: period.nextResetAt };
  }
  const quota = (id: string, change?: Change) => repository.locked(["extension:" + id], tx => allowance(tx, id, change));

  async function prepare(id: string, generation: string, input: Chat, signal: AbortSignal, stream: boolean) {
    const userId = extensionPrefix + id, metadata = { mothershipExtensionId: id };
    const locks = ["extension:" + id, "model:" + input.modelId];
    const { route, key } = await repository.locked(locks, async tx => {
      signal.throwIfAborted();
      const route = await authorized(tx, id, generation, input.modelId);
      const account = await allowance(tx, id);
      if (account.paused) throw new GatewayError(403, "MODEL_EXTENSION_BUDGET_PAUSED");
      if (account.remaining <= 0) throw new GatewayError(403, "MODEL_EXTENSION_BUDGET_EXHAUSTED");
      signal.throwIfAborted();
      const { key } = await client.createKey({ userId, models: [route], metadata, blocked: false }, stream ? "10m" : "2m");
      return { route, key };
    });
    const check = () => repository.locked(locks, async tx => {
      signal.throwIfAborted();
      const current = await authorized(tx, id, generation, input.modelId);
      const budget = await tx.budgetFor(id, budgetPeriod().start);
      if (current !== route || budget.paused || Number(budget.budget) <= 0) throw new GatewayError(403, "MODEL_EXTENSION_ACCESS_CHANGED");
      signal.throwIfAborted();
    });
    const release = () => client.deleteKey(key).catch(() => console.warn("扩展临时模型凭据清理失败，将自动过期"));
    const body = { model: route, messages: input.messages, stream, max_tokens: 2048, user: userId, metadata };
    return { body, key, check, release };
  }

  async function runChat(id: string, generation: string, input: Chat, signal: AbortSignal) {
    const { key, body, check, release } = await prepare(id, generation, input, signal, false);
    try {
      signal.throwIfAborted();
      const response = await client.complete(body, key, signal);
      if (!response.ok) throw new GatewayError(502, "MODEL_CALL_FAILED");
      const result = await response.json().catch(() => {
        throw new GatewayError(502, "MODEL_RESPONSE_INVALID");
      }) as { choices?: { message?: { content?: unknown } }[] };
      const content = result?.choices?.[0]?.message?.content;
      if (typeof content !== "string" || content.length > 8192) throw new GatewayError(502, "MODEL_RESPONSE_INVALID");
      await check();
      return { content };
    } finally {
      await release();
    }
  }

  async function* runStream(id: string, generation: string, input: Chat, signal: AbortSignal,
    lifecycle: ReturnType<typeof Promise.withResolvers<void>>) {
    let cleaning = false;
    try {
      const prepared = await prepare(id, generation, input, signal, true);
      const { key, body, check, release } = prepared;
      const gate = new AbortController();
      const delivery = AbortSignal.any([signal, gate.signal]);
      let checking = false;
      let stop = () => {};
      // 不为每个 token 访问数据库；首段、尾段以及生成期间均检查授权。
      const monitor = setInterval(async () => {
        if (checking) return;
        checking = true;
        try { await check(); } catch { gate.abort(); } finally { checking = false; }
      }, 4000);
      stop = () => clearInterval(monitor);
      delivery.addEventListener("abort", stop, { once: true });
      let settled: ReturnType<typeof Promise.withResolvers<void>> | undefined;
      try {
        delivery.throwIfAborted();
        // 只在等待响应头时转发取消。收到响应后解除关联，否则取消 fetch 会同时切断计费尾帧。
        const pending = new AbortController();
        const cancel = () => pending.abort();
        delivery.addEventListener("abort", cancel, { once: true });
        let response: Response;
        try {
          response = await client.complete({ ...body, stream_options: { include_usage: true } }, key, pending.signal);
        } finally {
          delivery.removeEventListener("abort", cancel);
        }
        if (!response.ok || !response.body || !response.headers.get("content-type")?.startsWith("text/event-stream")) {
          await response.body?.cancel();
          throw new GatewayError(502, "MODEL_STREAM_UNSUPPORTED");
        }
        settled = Promise.withResolvers<void>();
        const stream = settlementResponse(response, delivery, () => settled!.resolve());
        const events = stream.body!.pipeThrough(new TextDecoderStream()).pipeThrough(
          new EventSourceParserStream({ onError: "terminate", maxBufferSize: 4_194_304 }));
        let length = 0;
        for await (const { data, event } of events) {
          delivery.throwIfAborted();
          if (event === "error") throw new GatewayError(502, "MODEL_STREAM_FAILED");
          if (data.trimStart() === "[DONE]") {
            await check();
            delivery.throwIfAborted();
            return;
          }
          let frame;
          try { frame = JSON.parse(data); } catch { throw new GatewayError(502, "MODEL_STREAM_FAILED"); }
          if (isUsageOnlyCompletion(frame)) continue;
          if (frame?.error || !Array.isArray(frame?.choices)) throw new GatewayError(502, "MODEL_STREAM_FAILED");
          const content = frame.choices[0]?.delta?.content;
          if (content == null || content === "") continue;
          if (typeof content !== "string" || length + content.length > 8192) throw new GatewayError(502, "MODEL_STREAM_INVALID");
          if (!length) await check();
          delivery.throwIfAborted();
          length += content.length;
          yield { content };
        }
        throw new GatewayError(502, "MODEL_STREAM_INCOMPLETE");
      } finally {
        stop();
        gate.abort();
        // 交付立即结束；后台结算排空和临时 Key 清理单独计数，完成后再允许受控重启。
        cleaning = true;
        void (settled ? settled.promise : Promise.resolve()).then(release, release)
          .then(() => lifecycle.resolve(), () => lifecycle.resolve());
      }
    } finally {
      if (!cleaning) lifecycle.resolve();
    }
  }

  return {
    issues,
    async list() {
      const items = (await directory?.() ?? []).filter(item => item.installed);
      const rows: ExtensionQuota[] = [];
      for (let i = 0; i < items.length; i += 4) rows.push(...await Promise.all(items.slice(i, i + 4).map(item => quota(item.id))));
      return rows;
    },
    update(actor: Actor, id: string, policy: Policy & { installationRevision: number; revision: number }) {
      validMoney(policy.budget);
      return quota(id, { actor, policy, installationRevision: policy.installationRevision, revision: policy.revision });
    },
    reset: (actor: Actor, id: string, installationRevision: number, revision: number) =>
      quota(id, { actor, installationRevision, revision }),
    uninstall: repository.uninstallExtension,
    chat(id: string, generation: string, input: Chat, signal: AbortSignal, retain?: (work: Promise<unknown>) => void) {
      const lifecycle = Promise.withResolvers<void>();
      retain?.(lifecycle.promise);
      return (async () => {
        try {
          return await runChat(id, generation, input, signal);
        } finally {
          previews.delete(id);
          lifecycle.resolve();
        }
      })();
    },
    stream(id: string, generation: string, input: Chat, signal: AbortSignal, retain?: (work: Promise<unknown>) => void) {
      return (async function* () {
        const lifecycle = Promise.withResolvers<void>();
        retain?.(lifecycle.promise);
        void lifecycle.promise.then(() => previews.delete(id));
        yield* runStream(id, generation, input, signal, lifecycle);
      })();
    },
  };
}
