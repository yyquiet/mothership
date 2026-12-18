import { mismatch, type Contracts, type ConfigScope } from "@mothership/console-sdk";
import { z } from "zod";
import type { Manifest } from "@mothership/console-sdk";
import type { Contribution, Invocation } from "@mothership/console-sdk/server";
import { can } from "@mothership/authorization";
import { slotDefinitions } from "../../contracts";
import type { Row, installations } from "../repositories/installations";
import { ExtensionError, type ExtensionActor, type Dependencies } from "../types";
import { streamOperation } from "./stream";
import { storageFor } from "./storage";
import { configuration, type Owner } from "../configuration";

type Entry = { access?: Manifest["pages"][number]["access"]; requires: string[]; method?: string; at?: Manifest["slots"][number]["at"] };

/** 只有组织级声明接受当前成员上下文。 */
export function organizationEntry(item: Entry) {
  return item.access === "organization" || item.access === "organizationAdmin";
}

/** 入口与操作分别判定；未声明范围的旧包继续使用平台权限。 */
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
    async update(expected: number, patch: Record<string, unknown>) {
      if (!canConfigure(actor, scope)) denyConfiguration();
      if (expected !== config.read().revision) throw new ExtensionError(409, "配置已变更，请刷新", "EXTENSION_STATE_CHANGED");
      return repo.configure(row, actor.userId, config.seal(patch), expected, owner);
    },
  };
}

// 只传递白名单字段，复制校验后的消息，防止处理器在异步等待期间改写请求。
const chatInput = z.strictObject({
  modelId: z.uuid(),
  messages: z.array(z.strictObject({ role: z.enum(["system", "user", "assistant"]), content: z.string().min(1).max(8192) })).min(1).max(32),
});

/** 用户调用与调度任务复用同一输入校验、预算归属、代次和撤销信号；模型生命周期单独计入重启等待。 */
export function modelAccess(chat: Dependencies["models"], row: Row, signal: AbortSignal, retain: (work: Promise<unknown>) => void): Invocation["models"] {
  if (!chat) return;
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
    async *stream(input) {
      const checked = parseChat(input);
      try { yield* chat.stream(row.id, row.generation!, checked, signal, retain); }
      catch { throw failed(); }
    },
  };
}

/** Resolve the handler only after the account, active generation and operation schema match. */
export async function invoke(
  repo: ReturnType<typeof installations>,
  deps: Pick<Dependencies, "secret" | "models" | "objectStore">,
  row: Row,
  manifest: Manifest,
  contracts: Contracts,
  contribution: Contribution,
  actor: ExtensionActor,
  request: Request,
  key: string,
  data: unknown,
  retain: (work: Promise<unknown>) => void,
  stream?: { principal(): Promise<ExtensionActor>; track(signal: AbortSignal): void },
  installationSignal?: AbortSignal,
) {
  const op = manifest.operations.find((o) => o.key === key && o.method === request.method);
  if (!op || !!op.stream !== !!stream) throw new ExtensionError(404, "操作不存在", "EXTENSION_OPERATION_NOT_FOUND");
  if (!permitted(actor, op)) throw new ExtensionError(403, "没有操作权限", "PERMISSION_DENIED");
  const contract = contracts.operations[key]!;
  const failure = mismatch(contract.input, data, "input");
  if (failure) throw new ExtensionError(422, "操作参数无效", "EXTENSION_CONTRACT_INVALID", { location: failure });
  const member = organizationEntry(op) ? actor.member : undefined;
  const scope = member ? "organization" : op.access === "authenticated" ? "user" : "platform";
  const config = scope === "platform" || Object.values(manifest.config).some(f => f.scope === scope)
    ? await settings(repo, deps.secret, row, manifest, actor, scope) : undefined;
  const chat = op.method === "POST" && manifest.capabilities?.models ? deps.models : undefined;
  const lifetime = new AbortController();
  const signal = AbortSignal.any([request.signal, lifetime.signal, AbortSignal.timeout(stream ? 300_000 : chat ? 60_000 : 10_000), ...(installationSignal ? [installationSignal] : [])]);
  signal.throwIfAborted();
  const work = async () => contribution.handlers![key]({
    actor: { userId: actor.userId, ...(member && { organizationId: member.organizationId, memberId: member.id, generation: member.generation }) },
    signal,
    storage: storageFor(deps.objectStore, row.id, signal, op.method !== "GET", manifest, op.storage),
    input: data as Record<string, unknown>,
    ...(chat && { models: modelAccess(chat, row, signal, retain) }),
    secrets: { get: config?.get ?? denyConfiguration },
    config: {
      read: config?.read ?? denyConfiguration,
      async update(expected, patch) {
        signal.throwIfAborted();
        if (!config || op.method !== "PUT") throw new ExtensionError(403, "只读操作", "EXTENSION_CONFIG_READ_ONLY");
        return config.update(expected, patch);
      },
    },
  });
  if (stream) {
    if (!row.desired) throw new ExtensionError(403, "扩展已停用", "EXTENSION_DISABLED");
    stream.track(signal);
    return streamOperation(work, value => !mismatch(contract.output, value, "output"), signal, lifetime, async () => {
      const current = await stream.principal();
      return current.userId === actor.userId && permitted(current, op) &&
        (!member || (current.member?.id === member.id && current.member.generation === member.generation)) &&
        await repo.active(row.id, row.generation!);
    });
  }
  const { promise, reject } = Promise.withResolvers<never>();
  signal.addEventListener("abort", () => reject(new ExtensionError(503, "操作已取消或超时", "EXTENSION_OPERATION_ABORTED")), { once: true });
  try {
    const result = await Promise.race([work(), promise]).finally(() => lifetime.abort());
    let snapshot: unknown;
    try { snapshot = structuredClone(result); }
    catch { throw new ExtensionError(502, "扩展返回格式无效", "EXTENSION_CONTRACT_INVALID", { location: "output" }); }
    const invalid = mismatch(contract.output, snapshot, "output");
    if (invalid) throw new ExtensionError(502, "扩展返回格式无效", "EXTENSION_CONTRACT_INVALID", { location: invalid });
    return snapshot;
  } catch (error) {
    // Provider exceptions can have their own status and code, even 401. Only host errors control the HTTP response.
    if (error instanceof ExtensionError) throw error;
    throw new ExtensionError(500, "服务内部错误", "INTERNAL_ERROR");
  }
}
