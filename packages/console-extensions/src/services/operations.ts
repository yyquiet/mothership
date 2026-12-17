import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { Manifest } from "@mothership/console-sdk";
import type { Contribution, Invocation } from "@mothership/console-sdk/server";
import { can } from "@mothership/authorization";
import { slotDefinitions } from "../../contracts";
import type { Row, installations } from "../repositories/installations";
import { loadError } from "../errors";
import { ExtensionError, type ExtensionActor, type Dependencies } from "../types";
import { streamOperation } from "./stream";
import { extensionStorage } from "./storage";

type Values = Record<string, { kind: "secret" | "string"; value: string }>;
/** Bind the ciphertext to its installation. Field classifications survive rollbacks. */
export function configuration(secret: string, row: Row, manifest: Manifest) {
  const key = createHash("sha256").update("console-extensions/v1\0").update(secret).digest();
  const aad = Buffer.from(row.id);
  let values: Values = {};
  if (row.sealed) {
    const data = Buffer.from(row.sealed, "base64");
    const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
    cipher.setAAD(aad);
    cipher.setAuthTag(data.subarray(12, 28));
    values = JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString());
  }
  for (const [name, kind] of Object.entries(manifest.config)) {
    if (values[name] && values[name].kind !== kind) throw loadError(409, "EXTENSION_CONFIG_TYPE_CHANGED");
  }
  const visible = Object.entries(values).filter(([name]) => Object.hasOwn(manifest.config, name));
  return {
    // Reinstallation must account for every retained field, including empty secrets.
    validateRetained() {
      if (Object.keys(values).some((name) => !Object.hasOwn(manifest.config, name)))
        throw new ExtensionError(409, "保留配置与新版本不兼容，请提供包含原配置字段的版本", "EXTENSION_RETAINED_CONFIG_INCOMPATIBLE");
    },
    read: () => ({
      revision: row.configRevision,
      values: Object.fromEntries(visible.filter(([, v]) => v.kind === "string").map(([k, v]) => [k, v.value])),
      configured: visible.filter(([, v]) => v.value).map(([k]) => k),
    }),
    get: (name: string) => (manifest.config[name] === "secret" ? values[name]?.value : undefined),
    seal(patch: Record<string, string>) {
      const next = { ...values };
      for (const [name, value] of Object.entries(patch)) {
        if (!Object.hasOwn(manifest.config, name) || typeof value !== "string" || value.length > 8192)
          throw new ExtensionError(422, "配置字段无效", "EXTENSION_CONFIG_INVALID");
        next[name] = { kind: manifest.config[name], value };
      }
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(aad);
      const data = Buffer.concat([cipher.update(JSON.stringify(next)), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
    },
  };
}

function valid(data: unknown, fields: Record<string, string>): data is Record<string, string | number | boolean> {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  const entries = Object.entries(data);
  return (
    entries.length === Object.keys(fields).length &&
    entries.every(
      ([k, v]) =>
        Object.hasOwn(fields, k) &&
        typeof v === fields[k] &&
        (typeof v !== "string" || v.length <= 8192) &&
        (typeof v !== "number" || Number.isFinite(v)),
    )
  );
}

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
  throw new ExtensionError(403, "只有平台操作可以访问安装配置", "EXTENSION_CONFIG_ACCESS_DENIED");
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
  if (!valid(data, op.input)) throw new ExtensionError(422, "操作参数无效", "EXTENSION_OPERATION_INPUT_INVALID");
  const member = organizationEntry(op) ? actor.member : undefined;
  const config = (op.access ?? "platform") === "platform" ? configuration(deps.secret, row, manifest) : undefined;
  const chat = op.method === "POST" && manifest.requires.includes("models") ? deps.models : undefined;
  const lifetime = new AbortController();
  const signal = AbortSignal.any([request.signal, lifetime.signal, AbortSignal.timeout(stream ? 300_000 : chat ? 60_000 : 10_000), ...(installationSignal ? [installationSignal] : [])]);
  signal.throwIfAborted();
  const work = async () => contribution.handlers![key]({
    actor: { userId: actor.userId, ...(member && { organizationId: member.organizationId, memberId: member.id, generation: member.generation }) },
    signal,
    ...(manifest.requires.includes("storage") && {
      storage: extensionStorage(deps.objectStore, row.id, signal, op.method !== "GET"),
    }),
    input: data,
    ...(chat && { models: modelAccess(chat, row, signal, retain) }),
    secrets: { get: config?.get ?? denyConfiguration },
    config: {
      read: config?.read ?? denyConfiguration,
      async update(expected, patch) {
        signal.throwIfAborted();
        if (!config || op.method !== "PUT") throw new ExtensionError(403, "只读操作", "EXTENSION_CONFIG_READ_ONLY");
        return repo.configure(row, actor.userId, config.seal(patch), expected);
      },
    },
  });
  if (stream) {
    if (!row.desired) throw new ExtensionError(403, "扩展已停用", "EXTENSION_DISABLED");
    stream.track(signal);
    return streamOperation(work, value => valid(value, op.output), signal, lifetime, async () => {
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
    const snapshot = result && typeof result === "object" && !Array.isArray(result)
      ? Object.fromEntries(Object.entries(result)) : null;
    if (!valid(snapshot, op.output)) throw new ExtensionError(502, "扩展返回格式无效", "EXTENSION_OUTPUT_INVALID");
    return snapshot;
  } catch (error) {
    // Provider exceptions can have their own status and code, even 401. Only host errors control the HTTP response.
    if (error instanceof ExtensionError) throw error;
    throw new ExtensionError(500, "服务内部错误", "INTERNAL_ERROR");
  }
}
