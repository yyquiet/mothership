import { z } from "zod";
import { workerContract, type Manifest, type manifestSchema } from "./manifest";
import { ContractError, parseSchema, toWire, type WireSchema } from "./schema";

type Source = z.input<typeof manifestSchema>;
type ContributionKeys = "pages" | "slots" | "resources" | "directory" | "knowledgePolicy" | "appearance" | "groups" | "schedules";
type Method = { input?: z.ZodObject; output: z.ZodObject };
type Operation = Omit<NonNullable<Source["operations"]>[number], "contract"> & Method;
type Services = NonNullable<Source["services"]>;
type Provider = Omit<NonNullable<Services["provides"]>[string], "methods"> & { methods: Record<string, Method> };
export type Extension = Omit<Source, ContributionKeys | "format" | "entry" | "server" | "operations" | "services"> & {
  entry?: { web?: string; server?: string };
  contributes: Pick<Source, ContributionKeys> & { operations?: Operation[] };
  services?: { provides?: Record<string, Provider>; consumes?: Services["consumes"] };
};

/** 保留操作键和流式标记的字面量，供服务端处理器和页面调用共同推导。 */
export function defineExtension<const T extends Extension>(extension: T): T {
  return extension;
}
export type OperationOf<T extends Extension> = NonNullable<T["contributes"]["operations"]>[number];
export type InputOf<T extends Method> = T extends { input: z.ZodObject } ? z.infer<T["input"]> : Record<string, never>;
export type OutputOf<T extends Method> = z.infer<T["output"]>;

type Signature = { input: WireSchema; output: WireSchema };
export type Contracts = { operations: Record<string, Signature>; services: Record<string, Record<string, Signature>> };

function signature(method: Method, path: string): Signature {
  return { input: toWire(method.input ?? z.strictObject({}), path + ".input"), output: toWire(method.output, path + ".output") };
}

/** 构建机提取契约；交付清单仅保留稳定引用，不携带源文件路径或函数。 */
export function compileDeclaration(source: Extension, server?: string, web?: string) {
  const { entry, contributes, services, ...metadata } = source;
  if (!contributes || typeof contributes !== "object") throw new ContractError("contributes", "缺少扩展声明");
  if ((entry?.server && !server) || (entry?.web && !web))
    throw new ContractError(entry.server && !server ? "entry.server" : "entry.web", "缺少入口内容", "SDK_ENTRY_MISMATCH");
  const contracts: Contracts = { operations: Object.create(null), services: Object.create(null) };
  const operations = contributes.operations?.map(({ input, output, ...op }) => {
    const contract = "operations." + op.key;
    if (Object.hasOwn(contracts.operations, op.key)) throw new ContractError(contract, "声明键重复", "SDK_DUPLICATE_KEY");
    contracts.operations[op.key] = signature({ input, output }, contract);
    return { ...op, contract };
  });
  const provides = Object.entries(services?.provides ?? {}).map(([id, { methods, ...service }]) => {
    contracts.services[id] = Object.fromEntries(Object.entries(methods).map(([key, method]) =>
      [key, signature(method, `services.${id}.${key}`)]));
    return [id, { ...service, methods: Object.keys(methods) }];
  });
  const manifest = {
    ...metadata, ...contributes, operations, format: 2,
    server: server ? workerContract : undefined,
    services: services && { ...services, provides: Object.fromEntries(provides) },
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
  const providers = Object.entries(manifest.services?.provides ?? {});
  if (Object.keys(operations).length !== manifest.operations.length || Object.keys(services).length !== providers.length)
    throw new ContractError("contracts.json", "声明与接口数量不符");
  return {
    operations: Object.fromEntries(manifest.operations.map(op => {
      const pair = resolve(operations, op.key, op.contract);
      if (op.method === "GET" && Object.keys(pair.input.properties).length) throw new ContractError(op.contract, "GET 不接受输入", "SDK_GET_INPUT");
      return [op.key, pair];
    })),
    services: Object.fromEntries(providers.map(([id, provider]) => {
      const methods = services[id];
      if (!methods || Object.keys(methods).length !== provider.methods.length) throw new ContractError("services." + id, "服务方法不匹配");
      return [id, Object.fromEntries(provider.methods.map(k => [k, resolve(methods, k, `services.${id}.${k}`)]))];
    })),
  };
}
