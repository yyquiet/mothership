import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { Manifest } from "@mothership/console-sdk";
import type { Contribution } from "@mothership/console-sdk/server";
import { can } from "@mothership/authorization";
import type { Actor } from "@mothership/identity";
import type { Row, installations } from "../repositories/installations";
import { ExtensionError } from "../types";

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
    if (values[name] && values[name].kind !== kind) throw new ExtensionError(409, "配置字段类型变化，请改用新字段");
  }
  const visible = Object.entries(values).filter(([name]) => Object.hasOwn(manifest.config, name));
  return {
    // Reinstallation must account for every retained field, including empty secrets.
    validateRetained() {
      if (Object.keys(values).some((name) => !Object.hasOwn(manifest.config, name)))
        throw new ExtensionError(409, "保留配置与新版本不兼容，请提供包含原配置字段的版本");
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
          throw new ExtensionError(422, "配置字段无效");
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

/** Declaration requirements can narrow but never remove the host read and write checks. */
export function permitted(actor: Actor, item: { requires: string[]; method?: string; at?: string }) {
  return (
    can(actor, "extension.read") &&
    (item.method !== "PUT" || can(actor, "extension.configure")) &&
    (!item.at || can(actor, "knowledge.read")) &&
    item.requires.every((action) => can(actor, action))
  );
}

/** Resolve the handler only after the account, active generation and operation schema match. */
export async function invoke(
  repo: ReturnType<typeof installations>,
  secret: string,
  row: Row,
  manifest: Manifest,
  contribution: Contribution,
  actor: Actor,
  request: Request,
  key: string,
  data: unknown,
) {
  const op = manifest.operations.find((o) => o.key === key && o.method === request.method);
  if (!op) throw new ExtensionError(404, "操作不存在");
  if (!permitted(actor, op)) throw new ExtensionError(403, "没有操作权限");
  if (!valid(data, op.input)) throw new ExtensionError(422, "操作参数无效");
  const config = configuration(secret, row, manifest);
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]);
  signal.throwIfAborted();
  const work = contribution.handlers![key]({
    actor: { userId: actor.userId },
    signal,
    input: data,
    secrets: { get: config.get },
    config: {
      read: config.read,
      async update(expected, patch) {
        signal.throwIfAborted();
        if (op.method !== "PUT") throw new ExtensionError(403, "只读操作");
        return repo.configure(row, actor.userId, config.seal(patch), expected);
      },
    },
  });
  const result = await Promise.race([
    work,
    new Promise<never>((_, reject) =>
      signal.addEventListener("abort", () => reject(new ExtensionError(503, "操作已取消或超时")), { once: true }),
    ),
  ]);
  if (!valid(result, op.output)) throw new ExtensionError(502, "扩展返回格式无效");
  return Object.fromEntries(Object.entries(result));
}
