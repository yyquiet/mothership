import { z } from "zod";
import type { Manifest, manifestSchema } from "./manifest";
import { checkServices, definitions } from "./definitions";
import { ContractError, parseSchema, toWire, type WireSchema } from "./schema";
import { themeMetadataKeys } from "./theme";

type Source = z.input<typeof manifestSchema>;
type ContributionKeys = "pages" | "slots" | "resources" | "directory" | "knowledgePolicy" | "appearance" | "groups" | "schedules" | "theme";
type Method = { input?: z.ZodObject; output: z.ZodObject };
type Operation = Omit<NonNullable<Source["operations"]>[number], "contract"> & Method;
type Services = NonNullable<Source["services"]>;
type Provider = Omit<NonNullable<Services["provides"]>[string], "methods"> & { methods: Record<string, Method> };
export type Extension = Omit<Source, ContributionKeys | "format" | "entry" | "operations" | "services"> & {
  entry?: { web?: string; server?: string };
  contributes: Pick<Source, ContributionKeys> & { operations?: Operation[] };
  services?: { provides?: Record<string, Provider>; consumes?: Record<string,
    Omit<NonNullable<Services["consumes"]>[string], "methods"> & { methods: Record<string, Method> }> };
};

/** 保留操作键和流式标记的字面量，供服务端处理器和页面调用共同推导。 */
export function defineExtension<const T extends Extension>(extension: T): T {
  return extension;
}
export type OperationOf<T extends Extension> = "operations" extends keyof T["contributes"]
  ? NonNullable<T["contributes"]["operations"]>[number] : never;
export type InputOf<T extends Method> = T extends { input: z.ZodObject } ? z.infer<T["input"]> : Record<string, never>;
export type OutputOf<T extends Method> = z.infer<T["output"]>;

type Signature = { input: WireSchema; output: WireSchema };
export type Contracts = { operations: Record<string, Signature>; services: Record<string, Record<string, Signature>> };

function signature(method: Method, path: string): Signature {
  return { input: toWire(method.input ?? z.strictObject({}), path + ".input"), output: toWire(method.output, path + ".output") };
}

/** 内置模块不经过 ZIP 清单解析，登记时同样拒绝冲突的别名和不合法的后台授权。 */
export function compileServices(services: Extension["services"]) {
  const compiled = extractServices(services);
  const parsed = definitions.services.safeParse(compiled.services);
  if (!parsed.success) throw new ContractError("services", "Invalid service declaration");
  checkServices(parsed.data);
  return { signatures: compiled.signatures, services: parsed.data };
}

/** 构建包时完整清单会统一校验，不重复解析服务声明。 */
function extractServices(services: Extension["services"]) {
  const signatures: Contracts["services"] = Object.create(null);
  function compile<T extends { methods: Record<string, Method> }>(entries: Record<string, T> = {}) {
    return Object.fromEntries(Object.entries(entries).map(([id, { methods, ...service }]) => {
      signatures[id] = Object.fromEntries(Object.entries(methods).map(([key, method]) =>
        [key, signature(method, `services.${id}.${key}`)]));
      return [id, { ...service, methods: Object.keys(methods) }];
    }));
  }
  // 只替换方法签名，保留未知字段供打包和内置登记共用的严格校验拒绝。
  return { signatures, services: services && { ...services, provides: compile(services.provides), consumes: compile(services.consumes) } };
}

/** Reject mixed source declarations before resolving or compiling any entry files. */
export function assertPureThemeSource(source: Extension, server?: string, web?: string) {
  if (source && Object.hasOwn(source, "theme"))
    throw new ContractError("contributes.theme", "Declare the theme under contributes.");
  if (source?.contributes?.theme === undefined) return;
  const allowed = new Set<string>([...themeMetadataKeys, "entry", "contributes"]);
  if (Object.keys(source).some(key => !allowed.has(key)) ||
    Object.keys(source.contributes).some(key => key !== "theme") ||
    (source.entry !== undefined && (!source.entry || typeof source.entry !== "object" ||
      Array.isArray(source.entry) || Object.keys(source.entry).length)) ||
    server !== undefined || web !== undefined)
    throw new ContractError("contributes.theme", "Theme contributions must be static and standalone.");
}

/** 构建机提取契约；交付清单仅保留稳定引用，不携带源文件路径或函数。 */
export function compileDeclaration(source: Extension, server?: string, web?: string) {
  assertPureThemeSource(source, server, web);
  const { entry, contributes, services, ...metadata } = source;
  if (!contributes || typeof contributes !== "object") throw new ContractError("contributes", "缺少扩展声明");
  if (contributes.theme !== undefined)
    return { manifest: { ...metadata, theme: contributes.theme, format: 2, entry: {} }, contracts: { operations: {}, services: {} } };
  if ((entry?.server && !server) || (entry?.web && !web))
    throw new ContractError(entry.server && !server ? "entry.server" : "entry.web", "缺少入口内容", "SDK_ENTRY_MISMATCH");
  const compiled = extractServices(services);
  const contracts: Contracts = { operations: Object.create(null), services: compiled.signatures };
  const operations = contributes.operations?.map(({ input, output, ...op }) => {
    const contract = "operations." + op.key;
    if (Object.hasOwn(contracts.operations, op.key)) throw new ContractError(contract, "声明键重复", "SDK_DUPLICATE_KEY");
    contracts.operations[op.key] = signature({ input, output }, contract);
    return { ...op, contract };
  });
  const manifest = {
    ...metadata, ...contributes, operations, format: 2,
    services: compiled.services,
    entry: { ...(server && { server: "server.mjs" }), ...(web && { web: "web.mjs" }) },
  };
  return { manifest, contracts };
}

const method = z.strictObject({ input: z.unknown(), output: z.unknown() });
const file = z.strictObject({ operations: z.record(z.string(), method), services: z.record(z.string(), z.record(z.string(), method)) });

/** 安装时独立检查两个文件的双向引用，不能信任上传方的构建工具。 */
export function parseContracts(manifest: Manifest, input: unknown): Contracts {
  const parsed = file.safeParse(input);
  if (!parsed.success) throw new ContractError("contracts.json", "接口定义无效");
  const { operations, services } = parsed.data;
  function resolve(record: typeof operations, key: string, path: string) {
    if (!Object.hasOwn(record, key)) throw new ContractError(path, "缺少接口");
    const input = parseSchema(record[key]!.input, path + ".input");
    const output = parseSchema(record[key]!.output, path + ".output");
    if (!("type" in input) || input.type !== "object" || !("type" in output) || output.type !== "object")
      throw new ContractError(path, "输入和输出必须是对象");
    return { input, output };
  }
  const declarations = Object.entries({ ...manifest.services?.provides, ...manifest.services?.consumes });
  if (Object.keys(operations).length !== manifest.operations.length || Object.keys(services).length !== declarations.length)
    throw new ContractError("contracts.json", "声明与接口数量不符");
  return {
    operations: Object.fromEntries(manifest.operations.map(op => {
      const pair = resolve(operations, op.key, op.contract);
      if (op.method === "GET" && Object.keys(pair.input.properties).length) throw new ContractError(op.contract, "GET 不接受输入", "SDK_GET_INPUT");
      return [op.key, pair];
    })),
    services: Object.fromEntries(declarations.map(([id, provider]) => {
      const methods = services[id];
      if (!methods || Object.keys(methods).length !== provider.methods.length) throw new ContractError("services." + id, "服务方法不匹配");
      return [id, Object.fromEntries(provider.methods.map(k => [k, resolve(methods, k, `services.${id}.${k}`)]))];
    })),
  };
}
