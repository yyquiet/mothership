import { z } from "zod";
import { valid, satisfies } from "semver";
import { strToU8, zipSync, unzipSync } from "fflate";

/** Version tested by the runtime before importing code. */
export const sdkVersion = "1.1.0";
/** Named optional extension points, independent of the distribution version. */
export const points = [
  "knowledge.detail.tabs",
  "directory",
  "knowledge.policy",
  "appearance",
  "resources",
  "pages",
  "operations",
] as const;
const key = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,63}$/)
  .refine((k) => !Object.hasOwn(Object.prototype, k));
const field = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/)
  .refine((k) => !Object.hasOwn(Object.prototype, k) && k !== "prototype");
const label = z.string().trim().min(1).max(120);
const permissions = z
  .array(z.string().regex(/^[a-zA-Z]+\.[a-zA-Z]+$/))
  .max(32)
  .default([]);
const view = z.strictObject({ key, title: label, requires: permissions });
const fields = z.record(field, z.enum(["string", "number", "boolean"]));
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
const schema = z.strictObject({
  format: z.literal(1),
  key,
  version: z
    .string()
    .max(64)
    .refine((v) => valid(v) === v),
  sdk: z.string().min(1).max(128),
  author: label.optional(),
  requires: z.array(label).max(32).default([]),
  config: z.record(field, z.enum(["string", "secret"])).default({}),
  operations: z
    .array(
      z.strictObject({ key, method: z.enum(["GET", "PUT"]), requires: permissions, input: fields.default({}), output: fields }),
    )
    .max(64)
    .default([]),
  // Omit absent fields entirely: re-encoding an older archive must preserve its digest.
  groups: z
    .array(z.strictObject({ key, title: label, ...ordering }))
    .max(32)
    .optional(),
  pages: z.array(view.extend(navigation)).max(32).default([]),
  slots: z
    .array(view.extend({ at: z.literal("knowledge.detail.tabs") }))
    .max(16)
    .default([]),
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
export type Manifest = z.infer<typeof schema>;
/** Maximum size of the complete console extension ZIP, including headers. */
export const maxBytes = 64 * 1024 * 1024;
const sizeError = `扩展包超过 ${maxBytes / 1024 / 1024} MiB`;

/** Check the complete desired set so a shared group never depends on installation order. */
export function validateGroupSet(manifests: readonly Manifest[]) {
  const shared = new Map<string, { owner: string; group: NonNullable<Manifest["groups"]>[number] }>();
  for (const m of manifests) {
    const local = new Set(["organization", "resources", "extensions"]);
    for (const group of m.groups ?? []) {
      if (local.has(group.key)) throw Error("导航分组重复或使用内置标识 " + group.key);
      local.add(group.key);
      const other = shared.get(group.key);
      for (const field of ["title", "order", "icon"] as const) {
        if (other && other.group[field] !== group[field])
          throw Error(
            `导航分组 ${group.key} 的 ${field} 冲突（${other.owner} = ${other.group[field] ?? "未指定"}，${m.key} = ${group[field] ?? "未指定"}）`,
          );
      }
      shared.set(group.key, { owner: m.key, group });
    }
    const bound = new Set<string>();
    for (const entry of [...m.pages, ...m.resources]) {
      if (entry.group != null && !local.has(entry.group)) throw Error("导航分组未声明 " + entry.group);
    }
    for (const { pageKey } of m.resources) {
      if (!pageKey) continue;
      if (bound.has(pageKey) || !m.pages.some((p) => p.key === pageKey)) throw Error("导航资源页面未声明或被重复绑定 " + pageKey);
      bound.add(pageKey);
    }
  }
}

/** Build deterministic stored ZIPs, with no dependency installation or extraction step. */
export function pack(input: unknown, server?: string, web?: string) {
  const m = schema.parse(input);
  validateGroupSet([m]);
  const usesNavigation =
    m.groups !== undefined ||
    [...m.pages, ...m.resources].some(
      (e) => e.group !== undefined || e.order !== undefined || e.icon !== undefined || "pageKey" in e,
    );
  if (!satisfies(sdkVersion, m.sdk) && (usesNavigation || !satisfies("1.0.0", m.sdk)))
    throw Error(`SDK ` + m.sdk + " 与当前 " + sdkVersion + " 不兼容");
  for (const point of m.requires) if (!points.some((p) => p === point)) throw Error("缺少扩展点 " + point);
  for (const group of [m.pages, m.slots, m.operations, m.resources]) {
    if (new Set(group.map((item) => item.key)).size !== group.length) throw Error("声明键重复");
  }
  if (m.knowledgePolicy && !m.directory) throw Error("策略缺少目录来源");
  if (m.operations.some((o) => o.method === "GET" && Object.keys(o.input).length)) throw Error("GET 不接受输入");
  if (
    !!(m.operations.length || m.resources.length) !== !!server ||
    !!(m.pages.length || m.slots.length) !== !!web ||
    !(server || web || m.appearance || m.directory)
  )
    throw Error("清单与入口文件不匹配");
  const files: Record<string, Uint8Array> = { "manifest.json": strToU8(JSON.stringify(m)) };
  for (const [name, code] of [
    ["server.mjs", server],
    ["web.mjs", web],
  ] as const) {
    if (!code) continue;
    const result = new Bun.Transpiler({ loader: "js" }).scan(code);
    if (result.imports.length || /\brequire\s*\(/.test(code)) throw Error("入口必须为独立模块 " + name);
    const entry = name === "server.mjs" ? "activate" : "register";
    if (!result.exports.includes(entry)) throw Error(name + " 缺少导出 " + entry);
    files[name] = strToU8(code);
  }
  const bytes = zipSync(files, { level: 0, mtime: new Date(2000, 0, 1) });
  if (bytes.length > maxBytes) throw Error(sizeError);
  return bytes;
}

/** Require byte-for-byte canonical layout including local headers, CRCs, attributes and paths. */
export function unpack(bytes: Uint8Array) {
  if (bytes.length > maxBytes) throw Error(sizeError);
  let size = 0;
  const seen = new Set<string>();
  const files = unzipSync(bytes, {
    filter(entry) {
      size += entry.size;
      if (
        entry.compression ||
        size > maxBytes ||
        seen.has(entry.name) ||
        !["manifest.json", "server.mjs", "web.mjs"].includes(entry.name)
      )
        throw Error("无效 ZIP 条目");
      seen.add(entry.name);
      return true;
    },
  });
  const decode = (name: string) => files[name] && new TextDecoder("utf-8", { fatal: true }).decode(files[name]);
  const manifest = schema.parse(JSON.parse(decode("manifest.json")));
  const server = decode("server.mjs"),
    web = decode("web.mjs");
  if (!Buffer.from(bytes).equals(pack(manifest, server, web))) throw Error("请使用 SDK 重新打包");
  return { manifest, server, web };
}
