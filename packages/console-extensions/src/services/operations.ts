import { mismatch, type Contracts, type ConfigScope } from "@mothership/console-sdk";
import { z } from "zod";
import type { Manifest } from "@mothership/console-sdk";
import type { Invocation } from "@mothership/console-sdk/server";
import type { ExtensionWorker } from "./worker/supervisor";
import type { Bind } from "./worker/capabilities";
import type { ServiceDelivery, ServiceScope } from "./service-rpc";
import { unavailable } from "./worker/channel";
import { can } from "@mothership/authorization";
import { requestIdFor } from "@mothership/api/server";
import { slotDefinitions } from "../../contracts";
import type { Row, installations } from "../repositories/installations";
import { ExtensionError, type ExtensionActor, type Dependencies } from "../types";
import { streamOperation } from "./stream";
import { storageFor, type IssueTicket } from "./storage";
import { configuration, type Owner } from "../configuration";

type Entry = { access?: Manifest["pages"][number]["access"]; requires: string[]; method?: string; at?: Manifest["slots"][number]["at"] };

/** 只有组织级声明接受当前成员上下文。 */
export function organizationEntry(item: Entry) {
  return item.access === "organization" || item.access === "organizationAdmin";
}

/** 入口与操作分别判定；未声明范围时默认使用平台权限。 */
export function permitted(actor: ExtensionActor, item: Entry) {
  if (item.method === "PUT" && !can(actor, "extension.configure")) return false;
  if (item.at && !slotDefinitions[item.at].permissions.every(action => can(actor, action))) return false;
  if (organizationEntry(item)) {
    const member = actor.member;
    if (!member || (item.access === "organizationAdmin" && !can(member, "organizationExtension.manage"))) return false;
    return item.requires.every(action => can(member, action));
  }
  return (item.access === "authenticated" || can(actor, "extension.read")) && item.requires.every(action => can(actor, action));
}

function denyConfiguration(): never {
  throw new ExtensionError(403, "无当前范围的配置权限", "EXTENSION_CONFIG_ACCESS_DENIED");
}

/** 目标归属只取自本次已核验的身份。组织配置的编辑面仅开放给具备组织管理动作的成员。 */
export function canConfigure(actor: ExtensionActor, scope: ConfigScope) {
  if (scope === "platform") return can(actor, "extension.read") && can(actor, "extension.configure");
  if (scope === "organization") return !!actor.member && can(actor.member, "organizationExtension.manage");
  return true;
}

export async function settings(repo: ReturnType<typeof installations>, secret: string, row: Row, manifest: Manifest,
  actor: ExtensionActor, scope: ConfigScope) {
  const owner: Owner | undefined = scope === "platform" ? undefined : {
    scope, id: scope === "user" ? actor.userId : actor.member?.organizationId ?? denyConfiguration(),
  };
  const config = configuration(secret, row, manifest, owner, owner && await repo.scoped(row, owner));
  return {
    ...config,
    async update(expected: number, patch: Record<string, unknown>, signal?: AbortSignal) {
      if (!canConfigure(actor, scope)) denyConfiguration();
      if (expected !== config.read().revision) throw new ExtensionError(409, "配置已变更，请刷新", "EXTENSION_STATE_CHANGED");
      return repo.configure(row, actor.userId, config.seal(patch), expected, owner, signal);
    },
  };
}

// 只传递白名单字段，复制校验后的消息，防止处理器在异步等待期间改写请求。
const chatInput = z.strictObject({
  modelId: z.uuid(),
  messages: z.array(z.strictObject({ role: z.enum(["system", "user", "assistant"]), content: z.string().min(1).max(8192) })).min(1).max(32),
});

/** 用户调用与调度任务复用同一输入校验、预算归属、代次和撤销信号；模型生命周期单独计入重启等待。 */
export function modelAccess(chat: Dependencies["models"], manifest: Manifest, row: Row, signal: AbortSignal,
  retain: (work: Promise<unknown>) => void, allowed: ReadonlySet<string>): Invocation["models"] {
  const purposes = Object.entries(manifest.capabilities?.models ?? {}).filter(([key]) => allowed.has("models." + key));
  if (!chat || !purposes.length) return;
  const parseChat = (input: unknown) => {
    signal.throwIfAborted();
    const parsed = chatInput.safeParse(input);
    if (!parsed.success) throw new ExtensionError(422, "模型请求参数无效", "EXTENSION_MODEL_INPUT_INVALID");
    return parsed.data;
  };
  const failed = () => new ExtensionError(503, "模型调用失败，请检查扩展授权、预算和模型状态", "EXTENSION_MODEL_FAILED");
  return {
    async chat(input) {
      const checked = parseChat(input);
      try { return await chat.chat(row.id, row.generation!, checked, signal, retain); }
      catch { throw failed(); }
    },
    stream: purposes.some(([, model]) => model.stream) ? async function* (input) {
      const checked = parseChat(input);
      try { yield* chat.stream(row.id, row.generation!, checked, signal, retain); }
      catch { throw failed(); }
    } : undefined,
  };
}

/** Resolve the handler only after the account, active generation and operation schema match. */
export async function invoke(
  repo: ReturnType<typeof installations>,
  deps: Pick<Dependencies, "secret" | "models" | "objectStore">,
  row: Row,
  manifest: Manifest,
  contracts: Contracts,
  worker: ExtensionWorker | undefined,
  actor: ExtensionActor,
  request: Request,
  key: string,
  data: unknown,
  retain: (work: Promise<unknown>) => void,
  principal: () => Promise<ExtensionActor>,
  trackStream: ((signal: AbortSignal) => void) | undefined,
  installationSignal: AbortSignal,
  services?: ServiceScope,
  check?: (feature: string | undefined, signal: AbortSignal) => Promise<ReadonlySet<string>>,
  denied?: (code: string) => Promise<void>,
  issue?: IssueTicket,
) {
  const op = manifest.operations.find((o) => o.key === key && o.method === request.method);
  if (!op || !!op.stream !== !!trackStream) throw new ExtensionError(404, "操作不存在", "EXTENSION_OPERATION_NOT_FOUND");
  if (!permitted(actor, op)) throw new ExtensionError(403, "没有操作权限", "PERMISSION_DENIED");
  if (!row.desired) throw new ExtensionError(403, "扩展已停用", "EXTENSION_DISABLED");
  // 匹配方法、流式模式和权限之后才能向调用方披露功能状态。
  const contract = contracts.operations[key]!;
  const failure = mismatch(contract.input, data, "input");
  if (failure) throw new ExtensionError(422, "操作参数无效", "EXTENSION_CONTRACT_INVALID", { location: failure });
  const member = organizationEntry(op) ? actor.member : undefined;
  const scope = member ? "organization" : op.access === "authenticated" ? "user" : "platform";
  if (!worker) throw unavailable();
  const channel = worker.channel;
  const feature = op.feature && manifest.features?.[op.feature];
  const model = (key: string) => key.startsWith("models.");
  const chat = op.method === "POST" && feature && (feature.requires?.some(model) || feature.optional?.some(model)) ? deps.models : undefined;
  const lifetime = new AbortController();
  const signal = AbortSignal.any([request.signal, lifetime.signal, installationSignal, channel.signal,
    AbortSignal.timeout(trackStream ? 300_000 : chat ? 60_000 : 10_000)]);
  // 不可取消的数据库读取可以自行收尾，但不能延长请求或在取消后继续派发。
  const cancelled = () => new ExtensionError(503, "Operation cancelled.", "EXTENSION_CALL_CANCELLED");
  async function withinDeadline<T>(work: () => Promise<T>) {
    if (signal.aborted) throw cancelled();
    const abort = Promise.withResolvers<never>();
    const stop = () => abort.reject(cancelled());
    signal.addEventListener("abort", stop, { once: true });
    try {
      const value = await Promise.race([work(), abort.promise]);
      if (signal.aborted) throw cancelled();
      return value;
    } finally { signal.removeEventListener("abort", stop); }
  }
  const capabilities = check ? await withinDeadline(() => check(op.feature, signal)) : new Set<string>();
  const call = {
    kind: "operation" as const, key, requestId: requestIdFor(request), stream: !!trackStream,
    actor: { userId: actor.userId, ...(member && { organizationId: member.organizationId, memberId: member.id, generation: member.generation }) },
    input: data as Record<string, unknown>,
  };
  // 只在宿主内按调用共享同一修订；并行读取也共享第一次加载。权限仍由每次 RPC 重验。
  const configurable = scope === "platform" || Object.values(manifest.config).some(f => f.scope === scope);
  let snapshot: ReturnType<typeof settings> | undefined;
  const config = () => {
    if (!configurable) denyConfiguration();
    return snapshot ??= settings(repo, deps.secret, row, manifest, actor, scope);
  };
  const delivery: ServiceDelivery | undefined = !trackStream && manifest.services?.consumes ? { checks: [], calls: 0, bytes: 0 } : undefined;
  const verifyOperation = async () => {
    const current = await principal();
    if (signal.aborted) throw cancelled();
    if (current.userId !== actor.userId || !permitted(current, op) || (member && (current.member?.id !== member.id ||
      current.member.organizationId !== member.organizationId || current.member.generation !== member.generation)))
      throw new ExtensionError(403, "没有操作权限", "PERMISSION_DENIED");
    if (!await repo.active(row.id, row.generation!)) throw new ExtensionError(403, "扩展已停用", "EXTENSION_DISABLED");
    return current;
  };
  async function serviceActor() {
    const current = await verifyOperation();
    return member ? current : { ...current, member: undefined };
  }
  const bind: Bind = active => ({
    denied,
    async authorize() { await verifyOperation(); },
    // SSE 不开放服务代理。不给 IPC 注册回调，即使伪造方法名也不能跨插件取数。
    rpc: trackStream ? undefined : services?.(active, { requestId: call.requestId, actor: { kind: "user", ...call.actor }, delivery,
      refresh: serviceActor }, capabilities),
    storage: storageFor(deps.objectStore, repo.files, row, active, op.method !== "GET", manifest, op.storage, op.transfers ? issue : undefined),
    models: modelAccess(chat, manifest, row, active, retain, capabilities),
    secrets: { get: async name => (await config()).get(name) },
    config: {
      read: async () => (await config()).read(),
      async update(expected, patch) {
        if (op.method !== "PUT") throw new ExtensionError(403, "只读操作", "EXTENSION_CONFIG_READ_ONLY");
        const target = await config();
        active.throwIfAborted();
        return target.update(expected, patch, active);
      },
    },
  });
  // 依赖检查期间可能撤权，不能只在处理器产生副作用后拦截结果。
  if (op.feature) await withinDeadline(verifyOperation);
  if (trackStream) {
    trackStream(signal);
    try {
      const source = channel.stream(call, signal, bind);
      return streamOperation(async () => source, value => !mismatch(contract.output, value, "output"),
        signal, lifetime, async () => {
          try {
            await verifyOperation();
            return true;
          } catch (error) {
            // 响应头已发送，外层 HTTP 捕获不到定时复核失败。先截断交付，不能让审计写入延长授权。
            if (!signal.aborted && error instanceof ExtensionError && (error.status === 401 || error.status === 403)) {
              lifetime.abort();
              await denied?.(error.code);
            }
            throw error;
          }
        });
    } catch (error) {
      lifetime.abort();
      throw error;
    }
  }
  // IPC 已复制返回值，不能接受子进程提供的状态码、错误文本或响应头。
  const result = await channel.request(call, signal, bind);
  const invalid = mismatch(contract.output, result, "output");
  if (invalid) throw new ExtensionError(502, "扩展返回格式无效", "EXTENSION_CONTRACT_INVALID", { location: invalid });
  // RPC 已交付给 Worker 不代表仍可交付给浏览器。处理器可能在最后一次回调后继续等待。
  async function verifyDelivery() {
    if (!delivery?.checks.length) {
      await verifyOperation();
      return;
    }
    // ACL 可能异步读取数据库，不能让后续服务复用等待前的权限。
    for (const check of delivery.checks) {
      if (signal.aborted) return;
      const current = await serviceActor();
      if (signal.aborted) return;
      await check.authorize(current);
    }
    if (signal.aborted) return;
    return serviceActor();
  }
  const latest = await withinDeadline(verifyDelivery);
  // 后一跳复核时前一跳可能已停用。最后一次等待之后同步检查所有代次及权限，直接交付。
  if (latest && delivery) for (const check of delivery.checks) check.permission(latest);
  return result;
}
