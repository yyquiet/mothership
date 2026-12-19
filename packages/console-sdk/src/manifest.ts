import { SdkError } from "./errors";
import { Cron } from "croner";
import { z } from "zod";
import { satisfies } from "semver";
import { key, label, version, definitions, checkDefinitions } from "./definitions";
import { ContractError, safeField as field } from "./schema";

/** 宿主支持的静态协议版本，不依赖构建工具的发布版本。 */
export const contractVersion = "2.0.0";
// 格式 2 的早期服务端包使用同步配置接口；仅凭 host 范围无法识别该差异。
export const workerContract = { runtime: "worker", contract: 1 } as const;
const workerContractError = () => new ContractError("manifest.json.server", "服务端契约不兼容，请按 Worker 契约重新构建", "SDK_WORKER_INCOMPATIBLE");
const slotPoints = ["knowledge.detail.tabs", "header.actions", "account.menu"] as const;
const feature = key.optional();
const permissions = z
  .array(z.string().regex(/^[a-zA-Z]+\.[a-zA-Z]+$/))
  .max(32)
  .default([]);
const access = z.enum(["platform", "authenticated", "organization", "organizationAdmin"]).optional();
const view = z.strictObject({ key, title: label, requires: permissions, feature });
const icon = z.enum([
  "TeamOutlined",
  "ApartmentOutlined",
  "CloudServerOutlined",
  "ApiOutlined",
  "ReadOutlined",
  "LinkOutlined",
  "RobotOutlined",
  "FolderOutlined",
  "ArrowUpOutlined",
  "UserOutlined",
  "LineChartOutlined",
  "FileTextOutlined",
  "AppstoreOutlined",
  "BlockOutlined",
  "SettingOutlined",
  "SafetyOutlined",
]);
const ordering = { order: z.int().optional(), icon: icon.optional() };
const navigation = { ...ordering, group: key.nullable().optional() };
export const manifestSchema = z.strictObject({
  ...definitions,
  format: z.literal(2),
  server: z.strictObject({ runtime: z.literal(workerContract.runtime), contract: z.literal(workerContract.contract) }).optional(),
  key,
  version,
  host: z.string().trim().min(1).max(128),
  author: label.optional(),
  entry: z.strictObject({ server: z.literal("server.mjs").optional(), web: z.literal("web.mjs").optional() }),
  schedules: z.array(z.strictObject({
    key, title: label, feature, storage: key.optional(), enabled: z.boolean().optional(), timeoutSeconds: z.int().min(1).max(3600).optional(),
    cron: z.string().trim().max(128).refine(pattern => {
      if (!/^[\d*/, \-]+$/.test(pattern)) return false;
      try { return !!new Cron(pattern, { mode: "5-part", timezone: "Asia/Shanghai", domAndDow: false }).nextRun(); }
      catch { return false; }
    }, "需要有效的五段数字 Cron"),
  })).min(1).max(10).optional(),
  operations: z
    .array(
      z.strictObject({ key, title: label.optional(), feature, storage: key.optional(), method: z.enum(["GET", "POST", "PUT"]), requires: permissions, contract: label, access, stream: z.literal(true).optional() }),
    )
    .max(64)
    .default([]),
  groups: z
    .array(z.strictObject({ key, title: label, ...ordering }))
    .max(32)
    .optional(),
  pages: z.array(view.extend({ ...navigation, area: z.enum(["work", "manage"]).optional(), access })).max(32).default([]),
  slots: z.array(view.extend({ at: z.enum(slotPoints), ...ordering, access })).max(16).default([]),
  directory: z.boolean().optional(),
  knowledgePolicy: z.boolean().optional(),
  appearance: z
    .strictObject({
      name: label,
      title: label.optional(),
      preset: z.enum(["forest", "ocean", "plum"]).optional(),
      primary: z.string().optional(),
      loginHeading: z.string().optional(),
      loginCopy: z.string().optional(),
      loginBackground: z.string().optional(),
      logo: z.string().optional(),
      favicon: z.string().optional(),
    })
    .optional(),
  resources: z
    .array(
      z.strictObject({
        key,
        title: label,
        ...navigation,
        pageKey: key.optional(),
        feature,
        protocol: z.int().positive(),
        fields: z.record(field, label),
        inputs: z.record(field, label),
        tool: field,
        description: z.string().min(1).max(600),
      }),
    )
    .max(16)
    .default([]),
});
/** Normalized declarations shared by the packer and host. */
export type Manifest = z.infer<typeof manifestSchema>;

/** Check the complete desired set so a shared group never depends on installation order. */
export function validateGroupSet(manifests: readonly Manifest[]) {
  const builtins = ["organization", "resources", "extensions"];
  const shared = new Map<string, { owner: string; group: NonNullable<Manifest["groups"]>[number] }>();
  for (const m of manifests) {
    const local = new Set(builtins);
    for (const group of m.groups ?? []) {
      if (local.has(group.key)) throw new SdkError("SDK_GROUP_DUPLICATE", "导航分组重复或使用内置标识 " + group.key, { group: group.key });
      local.add(group.key);
      const other = shared.get(group.key);
      for (const field of ["title", "order", "icon"] as const) {
        if (other && other.group[field] !== group[field])
          throw new SdkError("SDK_GROUP_CONFLICT",
            `导航分组 ${group.key} 的 ${field} 冲突（${other.owner} = ${other.group[field] ?? "未指定"}，${m.key} = ${group[field] ?? "未指定"}）`,
            { group: group.key },
          );
      }
      shared.set(group.key, { owner: m.key, group });
    }
    const bound = new Set<string>();
    for (const entry of [...m.pages, ...m.resources]) {
      if (entry.group != null && !local.has(entry.group)) throw new SdkError("SDK_GROUP_MISSING", "导航分组未声明 " + entry.group, { group: entry.group });
      if ("area" in entry && entry.area === "work" && entry.group && builtins.includes(entry.group))
        throw new SdkError("SDK_GROUP_SCOPE", "导航工作区不能使用管理区内置分组 " + entry.group, { group: entry.group });
    }
    for (const { pageKey } of m.resources) {
      if (!pageKey) continue;
      const page = m.pages.find((p) => p.key === pageKey);
      if (bound.has(pageKey) || !page) throw new SdkError("SDK_PAGE_BINDING", "导航资源页面未声明或被重复绑定 " + pageKey, { page: pageKey });
      if (page.area === "work" || (page.access ?? "platform") !== "platform") throw new SdkError("SDK_PAGE_SCOPE", "导航资源页面必须使用管理区平台权限");
      bound.add(pageKey);
    }
  }
}
/** 打包与加载应用完全相同的声明、能力与入口约束。 */
export function validateManifest(input: unknown, server?: string, web?: string): Manifest {
  const parsed = manifestSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    if (parsed.error.issues.some(item => item.path[0] === "server"))
      throw workerContractError();
    throw new ContractError("manifest.json." + (issue.path.join(".") || "root"), "声明无效");
  }
  const m = parsed.data;
  if (!satisfies(contractVersion, m.host))
    throw new ContractError("host", "宿主契约版本不兼容", "SDK_VERSION_INCOMPATIBLE", { declared: m.host, current: contractVersion });
  if (!!m.entry.server !== !!m.server) throw workerContractError();
  checkDefinitions(m);
  try { validateGroupSet([m]); }
  catch (error) {
    if (!(error instanceof SdkError)) throw error;
    throw new ContractError("manifest.json.groups", error.message, error.code, error.params);
  }
  for (const kind of ["pages", "slots", "operations", "resources", "schedules"] as const) {
    const keys = new Set<string>();
    for (const item of m[kind] ?? []) {
      if (keys.has(item.key)) throw new ContractError(`${kind}.${item.key}`, "声明键重复", "SDK_DUPLICATE_KEY");
      keys.add(item.key);
      if (item.feature && !Object.hasOwn(m.features ?? {}, item.feature)) throw new ContractError(`${kind}.${item.key}.feature`, "功能未声明");
    }
  }
  if (!!m.capabilities?.scheduler !== !!m.schedules) throw new ContractError("schedules", "调度能力与任务必须同时提供", "SDK_SCHEDULE_REQUIRED");
  if (m.capabilities?.models && !m.schedules && !m.operations.some(op => op.method === "POST"))
    throw new ContractError("capabilities.models", "模型需要 POST 操作或定时任务", "SDK_MODELS_REQUIRED");
  if (m.capabilities?.storage && !m.schedules && !m.operations.length) throw new ContractError("capabilities.storage", "文件需要服务端操作或定时任务", "SDK_STORAGE_REQUIRED");
  for (const item of [...m.operations, ...(m.schedules ?? [])]) {
    if (item.storage && !Object.hasOwn(m.capabilities?.storage ?? {}, item.storage)) throw new ContractError(item.key + ".storage", "未声明文件空间");
  }
  for (const op of m.operations) {
    const path = `operations.${op.key}`;
    if (op.stream && op.method !== "POST") throw new ContractError(path + ".stream", "流式操作仅支持 POST", "SDK_STREAM_METHOD");
    if (op.method === "PUT" && (op.access ?? "platform") !== "platform") throw new ContractError(path + ".access", "PUT 配置操作仅支持平台权限", "SDK_PUT_ACCESS");
    if (op.contract !== "operations." + op.key) throw new ContractError(path + ".contract", "操作契约引用不匹配");
  }
  if (m.knowledgePolicy && !m.directory) throw new ContractError("knowledgePolicy", "策略缺少目录来源", "SDK_DIRECTORY_REQUIRED");
  const needsServer = !!(m.operations.length || m.resources.length || m.schedules || Object.keys(m.services?.provides ?? {}).length);
  if ((!server && Object.keys(m.services?.consumes ?? {}).length) || needsServer !== !!server || !!m.entry.server !== !!server || !!(m.pages.length || m.slots.length) !== !!web ||
    !!m.entry.web !== !!web || !(server || web || m.appearance || m.directory)) throw new ContractError("entry", "清单与入口文件不匹配", "SDK_ENTRY_MISMATCH");
  return m;
}
