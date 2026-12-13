import { z } from "zod";
import { valid, satisfies } from "semver";
import { strToU8, zipSync, unzipSync } from "fflate";

/** Version tested by the runtime before importing code. */
export const sdkVersion = "1.0.0";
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
    .array(z.strictObject({ key, method: z.enum(["GET", "PUT"]), requires: permissions, input: fields.default({}), output: fields }))
    .max(64)
    .default([]),
  pages: z.array(view).max(32).default([]),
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
/** Archives are deliberately small, single-file bundles per runtime. */
export const maxBytes = 4 * 1024 * 1024;

/** Build deterministic stored ZIPs, with no dependency installation or extraction step. */
export function pack(input: unknown, server?: string, web?: string) {
  const m = schema.parse(input);
  if (!satisfies(sdkVersion, m.sdk)) throw Error(`SDK ` + m.sdk + " 与当前 " + sdkVersion + " 不兼容");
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
  if (bytes.length > maxBytes) throw Error("扩展包超过 4 MiB");
  return bytes;
}

/** Require byte-for-byte canonical layout including local headers, CRCs, attributes and paths. */
export function unpack(bytes: Uint8Array) {
  if (bytes.length > maxBytes) throw Error("扩展包过大");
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
