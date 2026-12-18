import { EventSourceParserStream } from "eventsource-parser/stream";
import { settlementResponse } from "../adapters/settlement";
import type { Actor } from "@mothership/identity";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { ExtensionQuota } from "../../contracts";
import type { LiteLlmClient } from "../adapters/gateway";
import { GatewayError, type GatewayManagement } from "../gateway-types";
import { createGatewayRepository } from "../repositories/gateway";
import { modelRoute } from "./catalog";
import { budgetPeriod, syncMessage, validMoney } from "./gateway-utils";

/** 与个人用户的 mothership: 前缀不重叠，账单只能由虚拟 Key 的持有人决定。 */
export const extensionPrefix = "mothership-extension:";
type Repository = ReturnType<typeof createGatewayRepository>;
type Policy = { budget: number; paused: boolean };
type Change = { actor: Actor; installationRevision: number; revision: number; policy?: Policy };
type Chat = { modelId: string; messages: { role: string; content: string }[] };

/** 调用前和交付前均按安装代次、当前生效模型与扩展专属授权判定。 */
export function createExtensionModels(repository: Repository, client: LiteLlmClient, directory: GatewayManagement["extensions"]) {
  async function authorized(tx: Repository, id: string, generation: string, modelId: string) {
    const [instance] = await tx.extensions(directory, [id]);
    if (!instance?.active || instance.generation !== generation) throw new GatewayError(403, "扩展未生效。");
    const model = await tx.model(modelId);
    if (!model?.enabled || model.deletedAt || !model.activeConfig || !model.extensionIds?.includes(id))
      throw new GatewayError(403, "扩展无权使用此模型。");
    return modelRoute(model);
  }

  // 只在首次使用或管理额度时创建独立账本。重置只改基线，不改 LiteLLM 历史消费。
  async function allowance(tx: Repository, id: string, change?: Change): Promise<ExtensionQuota> {
    const [instance] = await tx.extensions(directory, [id]);
    if (change) {
      await tx.authorize(change.actor.userId, [change.policy ? "budget.update" : "budget.reset"]);
      if (instance && instance.installationRevision !== change.installationRevision)
        throw new GatewayError(409, "扩展安装已变更，请刷新后重新确认预算。");
    }
    if (!instance?.installed) throw new GatewayError(404, "扩展不存在或未声明模型能力。");
    const period = budgetPeriod(), userId = extensionPrefix + id;
    const row = await tx.budgetFor(id, period.start);
    if (change && row.revision !== change.revision)
      throw new GatewayError(409, "扩展预算已变更，请刷新后重新确认。");
    const budget = change?.policy?.budget ?? Number(row.budget), paused = change?.policy?.paused ?? row.paused;
    let baseline = Number(row.spendBaseline), spend: number;
    const reset = row.periodStart.toISOString() !== period.start || (!!change && !change.policy);
    try {
      await client.setUser({ userId, budget: baseline + budget });
      spend = await client.userSpend(userId);
      if (spend + 1e-8 < baseline) throw new GatewayError(503, "扩展消费低于已记录基线，请检查网关恢复状态。");
      if (reset) {
        baseline = spend;
        await client.setUser({ userId, budget: baseline + budget });
      }
    } catch (error) {
      if (error instanceof GatewayError) throw error;
      throw new GatewayError(503, syncMessage());
    }
    const updated = reset || change ? await tx.updateBudget(row.id, { budget: String(budget), paused,
      spendBaseline: String(baseline), periodStart: new Date(period.start),
      ...(change ? { revision: row.revision + 1 } : {}) }) : row;
    if (change) await tx.audit(change.actor.userId, change.policy ? "extension.budget" : "extension.reset", [id], { budget, paused, baseline });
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
      if (account.paused || account.remaining <= 0) throw new GatewayError(403, "扩展预算不足或已暂停。");
      signal.throwIfAborted();
      const { key } = await client.createKey({ userId, models: [route], metadata, blocked: false }, stream ? "10m" : "2m");
      return { route, key };
    });
    const check = () => repository.locked(locks, async tx => {
      signal.throwIfAborted();
      const current = await authorized(tx, id, generation, input.modelId);
      const budget = await tx.budgetFor(id, budgetPeriod().start);
      if (current !== route || budget.paused || Number(budget.budget) <= 0) throw new GatewayError(403, "扩展调用权限已变化。");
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
      if (!response.ok) throw new GatewayError(502, "模型调用失败。");
      const result = await response.json() as { choices?: { message?: { content?: unknown } }[] };
      const content = result?.choices?.[0]?.message?.content;
      if (typeof content !== "string" || content.length > 8192) throw new GatewayError(502, "模型返回格式无效。");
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
          throw new GatewayError(502, "模型不支持流式响应。");
        }
        settled = Promise.withResolvers<void>();
        const stream = settlementResponse(response, delivery, () => settled!.resolve());
        const events = stream.body!.pipeThrough(new TextDecoderStream()).pipeThrough(
          new EventSourceParserStream({ onError: "terminate", maxBufferSize: 4_194_304 }));
        let length = 0;
        for await (const { data, event } of events) {
          delivery.throwIfAborted();
          if (event === "error") throw new GatewayError(502, "模型流异常。");
          if (data === "[DONE]") {
            await check();
            delivery.throwIfAborted();
            return;
          }
          const frame = JSON.parse(data);
          if (frame?.error || !Array.isArray(frame?.choices)) throw new GatewayError(502, "模型流异常。");
          const content = frame.choices[0]?.delta?.content;
          if (content == null || content === "") continue;
          if (typeof content !== "string" || length + content.length > 8192) throw new GatewayError(502, "模型流内容无效。");
          if (!length) await check();
          delivery.throwIfAborted();
          length += content.length;
          yield { content };
        }
        throw new GatewayError(502, "模型流提前结束。");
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
    uninstall: (tx: PostgresJsDatabase, id: string, actorId: string) => createGatewayRepository(tx).uninstallExtension(id, actorId),
    chat(id: string, generation: string, input: Chat, signal: AbortSignal, retain?: (work: Promise<unknown>) => void) {
      const lifecycle = Promise.withResolvers<void>();
      retain?.(lifecycle.promise);
      return (async () => {
        try {
          return await runChat(id, generation, input, signal);
        } finally {
          lifecycle.resolve();
        }
      })();
    },
    stream(id: string, generation: string, input: Chat, signal: AbortSignal, retain?: (work: Promise<unknown>) => void) {
      return (async function* () {
        const lifecycle = Promise.withResolvers<void>();
        retain?.(lifecycle.promise);
        yield* runStream(id, generation, input, signal, lifecycle);
      })();
    },
  };
}
