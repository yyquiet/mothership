import { z } from "zod";
import { Range, satisfies, SemVer, valid, validRange } from "semver";
import { ContractError, safeField } from "./schema";

export const key = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/).refine(k => !Object.hasOwn(Object.prototype, k));
export const label = z.string().trim().min(1).max(120);
export const version = z.string().max(64).refine(v => valid(v) === v);
const purpose = z.string().trim().min(1).max(500);
const scope = z.enum(["platform", "organization", "user"]);
const common = { title: label, scope: scope.default("platform"), apply: z.enum(["immediate", "restart"]).default("immediate"), required: z.boolean().optional() };
const options = z.array(label).min(1).max(100).refine(values => new Set(values).size === values.length);
export const configField = z.discriminatedUnion("type", [
  z.strictObject({ ...common, type: z.literal("secret") }),
  z.strictObject({ ...common, type: z.literal("string"), default: z.string().max(8192).optional() }),
  z.strictObject({ ...common, type: z.literal("number"), default: z.number().optional(), min: z.number().optional(), max: z.number().optional() }),
  z.strictObject({ ...common, type: z.literal("boolean"), default: z.boolean().optional() }),
  z.strictObject({ ...common, type: z.literal("select"), options, default: label.optional() }),
  z.strictObject({ ...common, type: z.literal("multiSelect"), options, default: z.array(label).optional() }),
  // JSON 只存公开业务参数，禁止携带默认对象或嵌套密钥声明。
  z.strictObject({ ...common, type: z.literal("json") }),
]);
export type ConfigField = z.infer<typeof configField>;
export type ConfigScope = ConfigField["scope"];
export function accepts(field: ConfigField, value: unknown) {
  switch (field.type) {
    case "string": case "secret": return typeof value === "string" && value.length <= 8192;
    case "number": return typeof value === "number" && Number.isFinite(value) && value >= (field.min ?? -Infinity) && value <= (field.max ?? Infinity);
    case "boolean": return typeof value === "boolean";
    case "select": return typeof value === "string" && field.options.includes(value);
    case "multiSelect": return Array.isArray(value) && new Set(value).size === value.length && value.every(v => field.options.includes(v));
    case "json": return z.json().safeParse(value).success && JSON.stringify(value).length <= 8192;
  }
}
const feature = z.strictObject({ name: label, description: purpose.optional(), requires: z.array(label).max(64).optional(), optional: z.array(label).max(64).optional() });
const model = z.strictObject({ name: label, purpose, type: z.literal("chat"), stream: z.boolean() });
const space = z.strictObject({ purpose, permissions: z.array(z.enum(["read", "write", "delete"])).min(1).max(3).refine(v => new Set(v).size === v.length) });
const service = z.strictObject({ contract: z.string().regex(/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/).max(128), version,
  methods: z.array(safeField).min(1).max(64).refine(v => new Set(v).size === v.length) });
const securedService = service.extend({
  access: z.enum(["platform", "authenticated", "organization", "organizationAdmin"]).optional(),
  requires: z.array(z.string().regex(/^[a-zA-Z]+\.[a-zA-Z]+$/)).max(32).optional(),
  background: z.array(safeField).max(64).optional(),
});
const consumer = securedService.extend({ version: z.string().trim().min(1).max(128).refine(v => !!validRange(v)), optional: z.boolean().optional() });
const provider = securedService.extend({ implements: z.literal(true).optional() });

/** 比较两个已通过清单校验的消费范围。按实际匹配集合判断，不依赖当前安装了哪些版本。 */
export function sameServiceRange(left: string, right: string): boolean {
  if (left === right) return true;
  const a = new Range(left), b = new Range(right);
  if (a.range === b.range) return true;
  const agrees = (v: SemVer) => a.test(v) === b.test(v);
  // 正式版从 0.0.0 开始，匹配结果只可能在比较点及其紧邻后继改变。检查双方的所有分支，
  // 让拆成多个 || 的连续区间也能和单个区间比较，不能只逐分支判断包含关系。
  if (!agrees(new SemVer("0.0.0"))) return false;
  for (const range of [a, b]) for (const branch of range.set) for (const bound of branch) {
    if (!bound.value) continue; // * 没有版本端点。
    const v = bound.semver;
    const { major, minor, patch } = v;
    if (!agrees(v)) return false;
    if (v.prerelease.length) {
      // SemVer 只放行分支中显式提到的预发布三元组。-0 是起点，追加 .0 是紧邻后继。
      const core = `${major}.${minor}.${patch}`;
      if (!agrees(new SemVer(core + "-0")) || !agrees(new SemVer(v.version + ".0")) || !agrees(new SemVer(core))) return false;
    } else {
      const max = Number.MAX_SAFE_INTEGER;
      const next = patch < max ? `${major}.${minor}.${patch + 1}` : minor < max ? `${major}.${minor + 1}.0`
        : major < max ? `${major + 1}.0.0` : undefined;
      if (next && !agrees(new SemVer(next))) return false;
    }
  }
  return true;
}

export const definitions = {
  name: label,
  description: purpose.optional(),
  changelog: z.string().max(65536).optional(),
  locales: z.record(z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]+)*$/), z.record(z.string().regex(/^[\w.-]{1,150}$/), z.string().max(4096))).optional(),
  config: z.record(safeField, configField).default({}),
  features: z.record(key, feature).optional(),
  capabilities: z.strictObject({ models: z.record(key, model).optional(), storage: z.record(key, space).optional(), scheduler: z.strictObject({ purpose }).optional() }).optional(),
  services: z.strictObject({ provides: z.record(key, provider).optional(), consumes: z.record(key, consumer).optional() }).optional(),
};

/** 功能依赖是包内有向图；跨包提供方选择和循环由宿主服务绑定时检查。 */
export function checkDefinitions(m: z.infer<z.ZodObject<typeof definitions>> & { key: string }) {
  if (m.capabilities?.models && !Object.keys(m.capabilities.models).length)
    throw new ContractError("capabilities.models", "请至少声明一个模型用途，或移除 models");
  for (const [id, field] of Object.entries(m.config)) {
    if ((field.type === "number" && (field.min ?? -Infinity) > (field.max ?? Infinity)) ||
      ("default" in field && field.default !== undefined && !accepts(field, field.default))) throw new ContractError("config." + id, "配置范围或默认值无效");
  }
  checkServices(m.services, m.key);
  checkFeatures(m);
}

/** 内置服务由宿主登记命名空间，方法、主体和授权规则与上传包相同。 */
export function checkServices(services: z.infer<typeof definitions.services>, owner?: string) {
  const provided = new Set<string>();
  for (const [id, s] of Object.entries(services?.provides ?? {})) {
    const family = `${s.contract}@${s.version.split(".")[0]}`;
    if ((owner && !s.contract.startsWith(owner + ".") && !s.implements) || provided.has(family) || Object.hasOwn(services?.consumes ?? {}, id))
      throw new ContractError("services.provides." + id, "Invalid namespace, alias or duplicate service major version");
    if (s.background?.some(method => !s.methods.includes(method)) ||
      (s.background?.length && (s.requires?.length || s.access === "organization" || s.access === "organizationAdmin")))
      throw new ContractError("services.provides." + id, "Background calls cannot assume user or organization permissions");
    provided.add(family);
  }
  for (const [id, s] of Object.entries(services?.consumes ?? {})) {
    if (s.background?.some(method => !s.methods.includes(method)) ||
      (s.background?.length && (s.requires?.length || s.access === "organization" || s.access === "organizationAdmin")))
      throw new ContractError("services.consumes." + id, "Background calls cannot assume user or organization permissions");
    if (!s.optional && Object.values(services?.provides ?? {}).some(p => p.contract === s.contract && satisfies(p.version, s.version)))
      throw new ContractError("services.consumes." + id, "服务不能强依赖自身");
  }
}

function checkFeatures(m: z.infer<z.ZodObject<typeof definitions>>) {
  const deps = new Set<string>();
  for (const kind of ["models", "storage"] as const) for (const k of Object.keys(m.capabilities?.[kind] ?? {})) deps.add(kind + "." + k);
  if (m.capabilities?.scheduler) deps.add("scheduler");
  for (const k of Object.keys(m.services?.consumes ?? {})) deps.add("services." + k);
  const seen = new Set<string>(), stack = new Set<string>();
  const visit = (id: string) => {
    if (seen.has(id)) return;
    if (stack.has(id)) throw new ContractError("features." + id, "功能循环依赖");
    stack.add(id);
    const f = m.features![id]!;
    const unique = new Set<string>();
    for (const kind of ["requires", "optional"] as const) for (const dep of f[kind] ?? []) {
      const path = `features.${id}.${kind}`;
      if (unique.has(dep)) throw new ContractError(path, "依赖重复");
      unique.add(dep);
      if (deps.has(dep)) continue;
      if (!dep.startsWith("features.") || !Object.hasOwn(m.features!, dep.slice(9))) throw new ContractError(path, "未知依赖");
      visit(dep.slice(9));
    }
    stack.delete(id);
    seen.add(id);
  };
  const names = Object.keys(m.features ?? {});
  if (names.length > 128) throw new ContractError("features", "功能过多");
  names.forEach(visit);
}
