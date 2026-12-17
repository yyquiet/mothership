/** Only wire-level interpolation fields belong here. Domain packages own the
 * reason codes, decide when to emit them and supply the authoritative limits. */
const positive = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const fields = {
  limit: positive, maxFiles: positive, maxBytes: positive, timeoutSeconds: positive,
  count: (value: unknown) => value === 0 || positive(value),
  upstreamStatus: (value: unknown) => positive(value) && value >= 400 && value <= 599,
};
type Field = keyof typeof fields;
export type FailureParams = Partial<Record<Field, number>> & { reason?: string };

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
  SKILL_BATCH_LIMIT: ["limit"],
  SKILL_FILE_SIZE_LIMIT: ["maxBytes"],
};

/** A subtype refines a published reason without changing recovery decisions. */
export const parameterReasons: Readonly<Record<string, readonly string[]>> = {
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
