import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { accepts, type ConfigField, type ConfigScope, type Manifest } from "@mothership/console-sdk";
import { ExtensionError, loadError } from "./errors";

type Value = { kind: ConfigField["type"]; value: unknown; pending?: { generation: string; previous?: unknown } };
export type Owner = { scope: Exclude<ConfigScope, "platform">; id: string };
type Stored = { revision: number; sealed: string | null };
type ConfigInstallation = { id: string; generation: string | null; configRevision: number; sealed: string | null };

/** 保留平台原有加密域；其他作用域的密文不能在账号、组织或安装之间交换。 */
export function configuration(secret: string, row: ConfigInstallation, manifest: Manifest, owner?: Owner, stored?: Stored) {
  const scope = owner?.scope ?? "platform";
  const revision = owner ? stored?.revision ?? 0 : row.configRevision;
  const sealed = owner ? stored?.sealed : row.sealed;
  const key = createHash("sha256").update("console-extensions/v1\0").update(secret).digest();
  const aad = Buffer.from(owner ? `${row.id}\0${scope}\0${owner.id}` : row.id);
  const fields = Object.fromEntries(Object.entries(manifest.config).filter(([, field]) => field.scope === scope));
  const secretFields = new Set(Object.entries(manifest.config).filter(([, f]) => f.type === "secret").map(([k]) => k));
  // 防止以同名属性将密钥混入公开 JSON，或由旧版本保存后在新版本中回显。
  function containsSecret(value: unknown): boolean {
    return !!value && typeof value === "object" && Object.entries(value).some(([k, v]) => secretFields.has(k) || containsSecret(v));
  }
  function valid(field: ConfigField, value: unknown) {
    return accepts(field, value) && (field.type !== "json" || !containsSecret(value));
  }
  let values: Record<string, Value> = {};
  if (sealed) {
    try {
      const data = Buffer.from(sealed, "base64");
      const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
      cipher.setAAD(aad);
      cipher.setAuthTag(data.subarray(12, 28));
      values = JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString());
    } catch {
      throw new ExtensionError(409, "无法验证保留配置，请检查部署密钥", "EXTENSION_RETAINED_CONFIG_UNREADABLE");
    }
  }
  for (const [name, storedValue] of Object.entries(values)) {
    const field = manifest.config[name];
    if (field && (field.scope !== scope || field.type !== storedValue.kind || !valid(field, storedValue.value)))
      throw loadError(409, "EXTENSION_CONFIG_TYPE_CHANGED");
  }
  // 保存时冻结这一代实际可见的值。重复保存也不能使待重启值提前生效。
  function effective(name: string, field: ConfigField, saved: boolean) {
    const v = values[name];
    if (!saved && v?.pending && v.pending.generation === row.generation) return v.pending.previous;
    return v ? v.value : "default" in field ? field.default : undefined;
  }
  function project(saved: boolean) {
    const visible: Record<string, unknown> = {};
    const configured: string[] = [], pending: string[] = [];
    for (const [name, field] of Object.entries(fields)) {
      const value = effective(name, field, saved);
      if (value !== undefined && value !== "") configured.push(name);
      // 处理器对读取结果的修改不得污染下一次保存、待重启值或清单默认值。
      if (value !== undefined && field.type !== "secret")
        visible[name] = value !== null && typeof value === "object" ? structuredClone(value) : value;
      if (values[name]?.pending?.generation === row.generation) pending.push(name);
    }
    return { revision, values: visible, configured, pending };
  }
  return {
    validateRetained() {
      if (Object.keys(values).some(name => !Object.hasOwn(fields, name))) throw new ExtensionError(409, "保留配置与新版本不兼容，请提供包含原配置字段的版本", "EXTENSION_RETAINED_CONFIG_INCOMPATIBLE");
    },
    read: () => project(false),
    form: () => ({ fields, ...project(true) }),
    get(name: string) {
      const field = fields[name];
      if (field?.type === "secret") return effective(name, field, false) as string | undefined;
    },
    seal(patch: Record<string, unknown>) {
      if (!patch || typeof patch !== "object" || Array.isArray(patch))
        throw new ExtensionError(422, "配置格式无效", "EXTENSION_CONFIG_INVALID", { location: "config" });
      const next = { ...values };
      for (const [name, value] of Object.entries(patch)) {
        if (!Object.hasOwn(fields, name)) throw new ExtensionError(422, "未知配置字段", "EXTENSION_CONFIG_INVALID", { location: "config" });
        const field = fields[name]!;
        if (!valid(field, value)) throw new ExtensionError(422, "配置字段无效", "EXTENSION_CONFIG_INVALID", { location: "config." + name });
        const pending = field.apply === "restart" && row.generation ? { generation: row.generation, previous: effective(name, field, false) } : undefined;
        next[name] = { kind: field.type, value, pending };
      }
      for (const [name, field] of Object.entries(fields)) {
        const value = next[name] ? next[name].value : "default" in field ? field.default : undefined;
        if (field.required && (value == null || value === "" || (Array.isArray(value) && !value.length)))
          throw new ExtensionError(422, "缺少必填配置", "EXTENSION_CONFIG_INVALID", { location: "config." + name });
      }
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(aad);
      const data = Buffer.concat([cipher.update(JSON.stringify(next)), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
    },
  };
}
