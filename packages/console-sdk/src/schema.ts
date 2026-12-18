import { SdkError } from "./errors";
import { z } from "zod";

/** 只把静态字段路径交给宿主；Zod 原始错误可能含业务值。 */
export class ContractError extends SdkError {
  constructor(readonly location: string, reason: string, code: SdkError["code"] = "SDK_MANIFEST_INVALID", params?: Readonly<Record<string, string>>) {
    super(code, `${location}: ${reason}`, params);
  }
}

export const safeField = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/)
  .refine(k => !Object.hasOwn(Object.prototype, k) && k !== "prototype");

// 只允许无执行语义的 JSON Schema。拒绝引用、无限嵌套和未知关键字，不在宿主执行生成代码。
export type WireSchema =
  | { type: "string"; minLength?: number; maxLength?: number; enum?: string[] }
  | { type: "number" | "integer"; minimum?: number; maximum?: number }
  | { type: "boolean" }
  | { type: "array"; items: WireSchema; minItems?: number; maxItems?: number }
  | { type: "object"; properties: Record<string, WireSchema>; required: string[]; additionalProperties: false }
  | { anyOf: [WireSchema, { type: "null" }] };

const size = z.int().nonnegative().optional();
const child = z.custom<WireSchema>(v => typeof v === "object" && v !== null);
const node = z.union([
  z.strictObject({ type: z.literal("string"), minLength: size, maxLength: size, enum: z.array(z.string()).min(1).max(256).optional() }),
  z.strictObject({ type: z.enum(["number", "integer"]), minimum: z.number().optional(), maximum: z.number().optional() }),
  z.strictObject({ type: z.literal("boolean") }),
  z.strictObject({ type: z.literal("array"), items: child, minItems: size, maxItems: size }),
  z.strictObject({ type: z.literal("object"), properties: z.record(safeField, child), required: z.array(safeField), additionalProperties: z.literal(false) }),
  z.strictObject({ anyOf: z.tuple([child, z.strictObject({ type: z.literal("null") })]) }),
]);

/** 只有通过白名单检查的契约才能用于操作、流式数据块及服务调用。 */
export function parseSchema(value: unknown, path: string, depth = 0): WireSchema {
  const parsed = node.safeParse(value);
  if (!parsed.success || depth > 16) throw new ContractError(path, "非法或过深的 Schema");
  const schema = parsed.data;
  if ("anyOf" in schema) schema.anyOf[0] = parseSchema(schema.anyOf[0], path + ".anyOf.0", depth + 1);
  else if (schema.type === "object") {
    if (new Set(schema.required).size !== schema.required.length || schema.required.some(k => !Object.hasOwn(schema.properties, k)))
      throw new ContractError(path + ".required", "必填字段重复或未声明");
    for (const [k, v] of Object.entries(schema.properties)) schema.properties[k] = parseSchema(v, path + ".properties." + k, depth + 1);
  } else if (schema.type === "array") {
    schema.items = parseSchema(schema.items, path + ".items", depth + 1);
  }
  if ("type" in schema) {
    const bounds = schema.type === "array" ? [schema.minItems, schema.maxItems] : schema.type === "string" ? [schema.minLength, schema.maxLength]
      : schema.type === "integer" || schema.type === "number" ? [schema.minimum, schema.maximum] : [];
    if (bounds[0] !== undefined && bounds[1] !== undefined && bounds[0] > bounds[1]) throw new ContractError(path, "上下限冲突");
  }
  return schema;
}

/** 构建时检查每个 Zod 节点。toJSONSchema 默认会忽略部分 refine 和转换，不能仅依赖序列化成功。 */
function checkSource(schema: z.ZodType, path: string, depth = 0) {
  if (!(schema instanceof z.ZodType) || depth > 16) throw new ContractError(path, "需要可序列化的 Zod Schema");
  const def = schema.def;
  if ("coerce" in def && def.coerce) throw new ContractError(path, "不支持类型转换");
  for (const check of def.checks ?? []) {
    const rule = check._zod.def;
    if (rule.check === "number_format" && "format" in rule && rule.format === "safeint") continue;
    if (["greater_than", "less_than"].includes(rule.check) && "inclusive" in rule && rule.inclusive) continue;
    if (!["min_length", "max_length", "length_equals"].includes(rule.check)) throw new ContractError(path, "不支持自定义校验或转换");
  }
  if (schema instanceof z.ZodObject) {
    if (!(schema.def.catchall instanceof z.ZodNever)) throw new ContractError(path, "请使用 z.strictObject");
    for (const [k, property] of Object.entries(schema.shape)) {
      const field = property instanceof z.ZodOptional ? property.unwrap() : property;
      if (property instanceof z.ZodOptional && property.def.checks?.length) throw new ContractError(path + "." + k, "不支持自定义校验");
      checkSource(field as z.ZodType, path + "." + k, depth + 1);
    }
  } else if (schema instanceof z.ZodArray) checkSource(schema.element as z.ZodType, path + ".items", depth + 1);
  else if (schema instanceof z.ZodNullable) checkSource(schema.unwrap() as z.ZodType, path, depth + 1);
  else if (!(schema instanceof z.ZodString || schema instanceof z.ZodBoolean || schema instanceof z.ZodEnum ||
    schema instanceof z.ZodNumber && (!schema.format || schema.format === "safeint"))) throw new ContractError(path, "不支持该 Schema 类型");
}

// Zod 在执行 override 后才会把无额外约束的可空类型压缩成类型数组。
// 仅在构建端还原，上传契约仍须通过原有的严格白名单。
function normalizeNullable(schema: z.core.JSONSchema._JSONSchema) {
  if (typeof schema === "boolean") return;
  const { type } = schema;
  if (Array.isArray(type) && type.length === 2 && type[1] === "null" && Object.keys(schema).length === 1) {
    delete schema.type;
    schema.anyOf = [{ type: type[0] }, { type: "null" }];
    return;
  }
  if (schema.properties) for (const child of Object.values(schema.properties)) normalizeNullable(child);
  if (schema.items && !Array.isArray(schema.items)) normalizeNullable(schema.items);
  schema.anyOf?.forEach(normalizeNullable);
}

export function toWire(schema: z.ZodType, path: string): WireSchema {
  checkSource(schema, path);
  const { $schema, ...data } = z.toJSONSchema(schema, {
    override({ jsonSchema }) {
      if (jsonSchema.type === "object" && !jsonSchema.required) jsonSchema.required = [];
    },
  });
  normalizeNullable(data);
  return parseSchema(data, path);
}

/** 返回第一个不匹配字段，不拼接不可信的值。字符串长度与 Zod 一致，按 Unicode 码点计。 */
export function mismatch(s: WireSchema, value: unknown, path: string): string | undefined {
  if ("anyOf" in s) return value === null ? undefined : mismatch(s.anyOf[0], value, path);
  switch (s.type) {
    case "boolean": return typeof value === "boolean" ? undefined : path;
    case "number":
    case "integer": return typeof value === "number" && Number.isFinite(value) && (s.type !== "integer" || Number.isSafeInteger(value)) &&
      value >= (s.minimum ?? -Infinity) && value <= (s.maximum ?? Infinity) ? undefined : path;
    case "string": {
      if (typeof value !== "string" || (s.enum && !s.enum.includes(value))) return path;
      if (s.minLength === undefined && s.maxLength === undefined) return;
      const length = z.util.codePointLength(value);
      return length >= (s.minLength ?? 0) && length <= (s.maxLength ?? Infinity) ? undefined : path;
    }
    case "array": {
      if (!Array.isArray(value) || value.length < (s.minItems ?? 0) || value.length > (s.maxItems ?? Infinity)) return path;
      for (let i = 0; i < value.length; i++) {
        const failure = mismatch(s.items, value[i], `${path}.${i}`);
        if (failure) return failure;
      }
      break;
    }
    case "object": {
      if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) return path;
      for (const k of s.required) if (!Object.hasOwn(value, k)) return `${path}.${k}`;
      for (const [k, v] of Object.entries(value)) {
        if (!Object.hasOwn(s.properties, k)) return path;
        // JSON 序列化会省略可选属性的 undefined，但未知键和必填键仍需拒绝。
        if (v === undefined && !s.required.includes(k)) continue;
        const failure = mismatch(s.properties[k]!, v, `${path}.${k}`);
        if (failure) return failure;
      }
    }
  }
}
