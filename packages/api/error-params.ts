/** Only wire-level interpolation fields belong here. Domain packages own the
 * reason codes, decide when to emit them and supply the authoritative limits. */
const positive = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
// "output" followed by up to 16 nested SDK fields, each with a dot and up to 64 characters.
export const extensionLocationLimit = 6 + 16 * 65;
const fields = {
  limit: positive, maxFiles: positive, maxBytes: positive, timeoutSeconds: positive,
  count: (value: unknown) => value === 0 || positive(value),
  upstreamStatus: (value: unknown) => positive(value) && value >= 400 && value <= 599,
};
type Field = keyof typeof fields;
export type FailureParams = Partial<Record<Field, number>> & {
  reason?: string;
  location?: string;
  group?: string;
  services?: string;
  contract?: string;
  method?: string;
  page?: string;
  entry?: "server.mjs" | "web.mjs";
  declared?: string;
  current?: string;
};
const slug = "[a-z][a-z0-9-]{0,63}";
const extensionSlug = new RegExp(`^${slug}$`);
const serviceList = new RegExp(`^${slug}(?:, ${slug})*$`);
const serviceCycle = new RegExp(`^${slug}(?: → ${slug})*$`);
/** 服务诊断的字段约束与 OpenAPI 共用。具体错误码仍单独限制字段组合和服务键分隔符。 */
export const serviceParams = {
  contract: { maxLength: 128, pattern: /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/ },
  services: { maxLength: 4096, pattern: new RegExp(`${serviceList.source}|${serviceCycle.source}`) },
  method: { maxLength: 64, pattern: /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/ },
  declared: { maxLength: 128, pattern: /^[a-zA-Z0-9.~^<>=*| +-]+$/ },
  current: { maxLength: 64, pattern: /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/ },
};
const extensionVersion = /^[\d.v~^<>=*| xX-]{1,128}$/;
const hostVersion = /^\d+\.\d+\.\d+$/;
const extensionGroupCodes = new Set([
  "EXTENSION_GROUP_CONFLICT",
  "EXTENSION_SDK_GROUP_DUPLICATE",
  "EXTENSION_SDK_GROUP_MISSING",
  "EXTENSION_SDK_GROUP_SCOPE",
]);

export const parameterFields: Readonly<Record<string, readonly Field[]>> = {
  KNOWLEDGE_SIZE_LIMIT: ["maxBytes"],
  ACCOUNT_SESSION_LIMIT: ["limit"],
  DIRECTORY_RELATION_LIMIT: ["limit"],
  DIRECTORY_SNAPSHOT_SIZE_LIMIT: ["maxBytes"],
  MCP_FIELD_LIMIT: ["limit"],
  MCP_CONFIG_TOO_LARGE: ["maxBytes"],
  MCP_TEST_AUTH_FAILED: ["upstreamStatus"],
  MCP_TEST_RATE_LIMITED: ["upstreamStatus"],
  MCP_TEST_TOOL_LIMIT: ["limit"],
  MCP_TEST_SIZE_LIMIT: ["maxBytes"],
  MCP_TEST_PAGE_LIMIT: ["limit"],
  MODEL_TEST_AUTH_FAILED: ["upstreamStatus"],
  MODEL_TEST_RATE_LIMITED: ["upstreamStatus"],
  MODEL_TEST_REJECTED: ["upstreamStatus"],
  MODEL_TEST_UPSTREAM_FAILED: ["upstreamStatus"],
  EXTENSION_PACKAGE_SIZE_LIMIT: ["maxBytes"],
  EXTENSION_FILE_SIZE_LIMIT: ["maxBytes"],
  SKILL_PACKAGE_LIMIT: ["maxFiles", "maxBytes"],
  SKILL_BATCH_SIZE_LIMIT: ["maxBytes"],
  SKILL_ZIP_SIZE_LIMIT: ["maxBytes"],
  APP_EXPORT_BUNDLE_LIMIT: ["limit"],
  APP_EXPORT_SIZE_LIMIT: ["maxBytes"],
  APP_EXPORT_QUOTA_EXCEEDED: ["maxBytes"],
  SKILL_BATCH_LIMIT: ["limit"],
  SKILL_FILE_SIZE_LIMIT: ["maxBytes"],
};

/** A subtype refines a published reason without changing recovery decisions. */
export const parameterReasons: Readonly<Record<string, readonly string[]>> = {
  EXTENSION_SERVICE_REQUIRED: ["AMBIGUOUS", "MISSING", "REMOVED", "VERSION", "METHOD", "INPUT", "OUTPUT", "PERMISSION", "PROVIDER"],
  DSH_STATE: ["LAUNCHER_OUTDATED"],
  NO_ELIGIBLE_NODE: ["POOL", "NODE", "NODE_COMPUTE", "NODE_STORAGE", "NODE_SLOTS", "NODE_RESOURCES"],
  INVALID_CUSTOM_TAG: ["COUNT", "LENGTH", "EMPTY", "RESERVED", "CONTROL"],
  MAINTENANCE: ["LIBRARY", "DOCUMENT_PROCESSING"],
  OPERATION_UNKNOWN: ["UNCONFIRMED", "IDENTIFY_CREATED"],
  OPERATION_IDENTITY_CHANGED: ["ASSOCIATION", "TARGET", "CREATION_PROOF"],
  UPSTREAM_MISSING: ["LIBRARY", "RESOURCE"],
};

/** Strip every unlisted field, including translation options and nested diagnostics.
 * A partially valid tuple would render a misleading limit, so discard it as a unit. */
export function projectErrorParams(code: string, input: unknown): FailureParams | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return;
  const source = input as Record<string, unknown>;
  // Only declared field paths and known static contract sections may cross this boundary.
  // An invalid manifest can contain arbitrary property names, so expose its section only.
  if (code === "EXTENSION_CONFIG_INVALID" || code === "EXTENSION_CONTRACT_INVALID") {
    const location = Object.hasOwn(source, "location") ? source.location : undefined;
    if (typeof location !== "string" || location.length > extensionLocationLimit) return;
    if (code === "EXTENSION_CONFIG_INVALID")
      return /^(?:scope|config(?:\.[A-Za-z][A-Za-z0-9_]{0,63})?)$/.test(location) ? { location } : undefined;
    if (/^(?:input|output)(?:\.(?:[A-Za-z][A-Za-z0-9_]{0,63}|[0-9]{1,10})){0,16}$/.test(location)) return { location };
    if (location === "capabilities.models") return { location };
    const section = /^(manifest\.json|contracts\.json|extension\.zip|web\.mjs|server\.mjs|services|operations|features|capabilities|config|entry|resources|schedules|pages|slots|host)(?:\.|$)/.exec(location);
    return section ? { location: section[1]! } : undefined;
  }
  if (code === "EXTENSION_SERVICE_REQUIRED" && Object.hasOwn(source, "reason")) {
    const { reason, contract, declared, services, current, method } = source;
    if (typeof reason !== "string" || !parameterReasons[code]!.includes(reason) ||
      !Object.hasOwn(source, "contract") || typeof contract !== "string" || contract.length > serviceParams.contract.maxLength || !serviceParams.contract.pattern.test(contract) ||
      (declared !== undefined && (!Object.hasOwn(source, "declared") || typeof declared !== "string" || declared.length > serviceParams.declared.maxLength))) return;
    // 当前服务没有版本协商。保留带版本参数的历史事件投影。
    if (declared === undefined) {
      if (reason === "MISSING") return { reason, contract };
      if (!Object.hasOwn(source, "services") || typeof services !== "string" || services.length > serviceParams.services.maxLength ||
        !serviceList.test(services)) return;
      if (reason === "PROVIDER") return { reason, contract, services };
      if (["INPUT", "OUTPUT", "METHOD"].includes(reason) && Object.hasOwn(source, "method") &&
        typeof method === "string" && serviceParams.method.pattern.test(method)) return { reason, contract, services, method };
      return;
    }
    // 只规范公开诊断，不改动已签名的清单和实际参与版本匹配的范围。
    const range = declared.trim().replace(/\s+/g, " ");
    if (!serviceParams.declared.pattern.test(range)) return;
    const params = { reason, contract, declared: range };
    if (reason === "MISSING" || reason === "REMOVED") return params;
    if (!Object.hasOwn(source, "services") || typeof services !== "string" || services.length > serviceParams.services.maxLength ||
      !serviceList.test(services)) return;
    if (reason === "AMBIGUOUS" || reason === "PROVIDER") return { ...params, services };
    if (!Object.hasOwn(source, "current") || typeof current !== "string" || current.length > serviceParams.current.maxLength ||
      !serviceParams.current.pattern.test(current)) return;
    if (reason === "VERSION" || reason === "PERMISSION") return { ...params, services, current };
    if (!Object.hasOwn(source, "method") || typeof method !== "string" || !serviceParams.method.pattern.test(method)) return;
    return { ...params, services, current, method };
  }
  if (code === "EXTENSION_SERVICE_CYCLE" || code === "EXTENSION_SERVICE_REQUIRED") {
    const services = Object.hasOwn(source, "services") ? source.services : undefined;
    if (typeof services !== "string" || services.length > serviceParams.services.maxLength) return;
    const pattern = code === "EXTENSION_SERVICE_CYCLE" ? serviceCycle : serviceList;
    return pattern.test(services) ? { services } : undefined;
  }
  if (extensionGroupCodes.has(code)) {
    const group = Object.hasOwn(source, "group") ? source.group : undefined;
    return typeof group === "string" && extensionSlug.test(group) ? { group } : undefined;
  }
  if (code === "EXTENSION_SDK_PAGE_BINDING") {
    const page = Object.hasOwn(source, "page") ? source.page : undefined;
    return typeof page === "string" && extensionSlug.test(page) ? { page } : undefined;
  }
  if (code === "EXTENSION_SDK_ENTRY_IMPORT") {
    const entry = Object.hasOwn(source, "entry") ? source.entry : undefined;
    return entry === "server.mjs" || entry === "web.mjs" ? { entry } : undefined;
  }
  if (code === "EXTENSION_SDK_VERSION_INCOMPATIBLE") {
    const declared = Object.hasOwn(source, "declared") ? source.declared : undefined;
    const current = Object.hasOwn(source, "current") ? source.current : undefined;
    return typeof declared === "string" && declared.trim().length > 0 && extensionVersion.test(declared) &&
      typeof current === "string" && hostVersion.test(current) ? { declared, current } : undefined;
  }
  if (Object.hasOwn(parameterReasons, code)) {
    const reason = Object.hasOwn(source, "reason") ? source.reason : undefined;
    if (typeof reason === "string" && parameterReasons[code]!.includes(reason)) return { reason };
    return;
  }
  if (!Object.hasOwn(parameterFields, code)) return;
  const params: FailureParams = {};
  for (const key of parameterFields[code]!) {
    if (!Object.hasOwn(source, key)) return;
    const value = source[key];
    if (typeof value !== "number" || !fields[key](value)) return;
    if (key === "upstreamStatus") {
      if ((code === "MCP_TEST_AUTH_FAILED" || code === "MODEL_TEST_AUTH_FAILED") && value !== 401 && value !== 403) return;
      if ((code === "MCP_TEST_RATE_LIMITED" || code === "MODEL_TEST_RATE_LIMITED") && value !== 429) return;
      if (code === "MODEL_TEST_REJECTED" && value !== 400 && value !== 422) return;
    }
    params[key] = value;
  }
  return params;
}
