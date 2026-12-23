import { McpOperationError, mcpLimits } from "./errors";
import { z } from "zod";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { httpAuthMode, privateMcpField, type McpAuth, type McpConfigInput, type McpConnection, type McpField, type McpFieldEdits, type McpPublishedConfig } from "../contracts";

const text = (limit: number) => z.string().max(limit).refine(value => !value.includes("\0"));
const secretFields = z.record(text(128).min(1), z.union([text(4096).nullable(), z.strictObject({ value: text(4096), sensitive: z.boolean() })]))
  .refine(value => Object.keys(value).length <= mcpLimits.fields, { params: { code: "MCP_FIELD_LIMIT" } });
const http = z.strictObject({
  transport: z.literal("http"), clearMissingQuery: z.boolean().optional(), description: text(1000).optional(), auth: z.enum(["none", "bearer", "headers"]).optional(), query: secretFields.optional(), url: text(2048).optional(), bearer: text(4096).nullable().optional(), headers: secretFields.optional(),
});
const stdio = z.strictObject({
  transport: z.literal("stdio"), description: text(1000).optional(), argsSensitive: z.boolean().optional(), environment: z.enum(["default", "custom"]), image: text(300).optional(),
  command: text(1024).min(1), args: z.array(text(4096)).max(64).optional(), env: secretFields.optional(),
});

export const mcpConfigInput = z.discriminatedUnion("transport", [http, stdio]);

/** Private connection payload unsealed only in the control plane or trusted stdio runner. */
export type McpConfig = { description?: string } & ({
  transport: "http"; url: string; bearer?: string; headers: Record<string, string>; auth?: McpAuth; ordinaryHeaders?: string[]; ordinaryQuery?: string[]; missingLegacyQuery?: boolean;
} | {
  transport: "stdio"; environment: "default" | "custom"; image: string;
  command: string; args: string[]; argsSensitive?: boolean; missingArgs?: boolean; env: Record<string, string>; ordinaryEnv?: string[];
});

export type McpStoredDraft = { configId: string; connection: McpConnection };
export type McpDraft = McpConfigInput | McpStoredDraft;

/** Immutable version binds to a private configuration and the complete tested capabilities. */
export type McpDefinition = McpStoredDraft & { tools: Tool[] };

const reservedHeaders = new Set(["accept", "connection", "content-encoding", "content-length", "content-type", "expect", "forwarded",
  "host", "keep-alive", "last-event-id", "mcp-protocol-version", "mcp-session-id", "origin", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade", "x-mothership-runner-key"]);
const fieldPattern = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const envPattern = /^[A-Za-z_][A-Za-z0-9_]*$/;
const imagePattern = /^[A-Za-z0-9][A-Za-z0-9._@:/-]*$/;

/** Only values explicitly classified as ordinary may leave the encrypted configuration. */
function merge(previous: Record<string, string> | undefined, ordinary: string[] | undefined, edits: McpFieldEdits | undefined,
  normalize: (key: string) => string, validate: (key: string, value: string | null) => void) {
  const rows = new Map(Object.entries(previous ?? {}).map(([key, value]) => [normalize(key), { key, value }]));
  const visible = new Set(ordinary?.map(normalize));
  const visited = new Set<string>();
  for (const [key, edit] of Object.entries(edits ?? {})) {
    const name = normalize(key), prior = rows.get(name);
    const classified = typeof edit === "object" && edit !== null ? edit : undefined;
    const value = classified ? classified.value : edit as string | null;
    validate(key, value);
    if (visited.has(name)) throw new McpOperationError(422, "MCP_FIELD_DUPLICATE");
    visited.add(name);
    if (value === null) { rows.delete(name); visible.delete(name); continue; }
    const sensitive = privateMcpField(key) || (classified?.sensitive ?? !visible.has(name));
    if (!sensitive && prior && !visible.has(name) && !value)
      throw new McpOperationError(422, "MCP_FIELD_PRIVATE");
    if (sensitive) visible.delete(name);
    else visible.add(name);
    rows.set(name, { key: prior?.key ?? key, value: sensitive && value === "" ? prior?.value ?? "" : value });
  }
  if (rows.size > mcpLimits.fields) throw new McpOperationError(422, "MCP_FIELD_LIMIT");
  return { values: Object.fromEntries([...rows.values()].map(({ key, value }) => [key, value])),
    ordinary: [...rows].filter(([name, { key }]) => visible.has(name) && !privateMcpField(key)).map(([, row]) => row.key) };
}

function fields(entries: Iterable<[string, string]>, ordinary?: string[]): McpField[] {
  return Array.from(entries, ([name, value]) => ordinary?.includes(name) && !privateMcpField(name)
    ? { name, value, sensitive: false } : { name, configured: !!value, sensitive: true });
}

function parseUrl(value: string | undefined) {
  if (!value || !URL.canParse(value)) throw new McpOperationError(422, "MCP_ENDPOINT_INVALID");
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash)
    throw new McpOperationError(422, "MCP_ENDPOINT_UNSAFE");
  return url;
}

/** Removes credentials inactive in the selected mode, including stale values in older encrypted records. */
export function activeHttpConfig(config: Extract<McpConfig, { transport: "http" }>) {
  const auth = httpAuthMode(config.auth, !!config.bearer, Object.keys(config.headers));
  return { ...config, auth, bearer: auth === "bearer" ? config.bearer : undefined,
    headers: auth === "none" ? Object.fromEntries(Object.entries(config.headers).filter(([name]) => !privateMcpField(name))) : config.headers };
}

/** Merges only a configuration of the same transport and validates all values before storage. */
export function prepareConfig(input: McpConfigInput, previous: McpConfig | undefined, defaultImage: string): McpConfig {
  const description = input.description ?? previous?.description;
  if (input.transport === "http") {
    const prior = previous?.transport === "http" ? activeHttpConfig(previous) : undefined;
    const url = parseUrl(input.url?.trim() || prior?.url);
    const headers = merge(prior?.headers, prior?.ordinaryHeaders, input.headers, key => key.toLowerCase(), (key, value) => {
      if (!fieldPattern.test(key) || reservedHeaders.has(key.toLowerCase()) || key.toLowerCase().startsWith("x-forwarded-") ||
          (value !== null && /[^\t\x20-\x7e\x80-\xff]/.test(value))) throw new McpOperationError(422, "MCP_HEADER_INVALID");
    });
    const storedAuth = previous?.transport === "http" ? previous.auth : undefined;
    // A legacy client's first save records "none"; its next save may explicitly add credentials without a mode.
    const addedCredential = storedAuth === "none" && Object.entries(input.headers ?? {}).some(([name, edit]) =>
      privateMcpField(name) && (typeof edit === "string" ? edit : edit?.value)?.trim());
    const requested = input.auth ?? (input.bearer ? "bearer" : addedCredential ? "headers" : input.bearer === null ? "none" : storedAuth);
    const auth = httpAuthMode(requested, !!prior?.bearer, Object.keys(headers.values));
    const bearer = auth === "bearer" && input.bearer !== null ? input.bearer?.trim() || prior?.bearer : undefined;
    if (bearer && !/^[A-Za-z0-9._~+/-]+=*$/.test(bearer)) throw new McpOperationError(422, "MCP_BEARER_INVALID");
    if (bearer && Object.keys(headers.values).some(key => key.toLowerCase() === "authorization")) throw new McpOperationError(422, "MCP_AUTH_CONFLICT");
    // Classified clients edit URL parameters separately. Preserve repeated query parameters from legacy endpoints.
    const params = input.query !== undefined && !url.search && prior ? new URL(prior.url).searchParams : url.searchParams;
    const query = merge(Object.fromEntries(params), prior?.ordinaryQuery, input.query, key => key, (key) => {
      // oxlint-disable-next-line no-control-regex -- 拒绝查询参数名中的控制字符。
      if (!key.trim() || key.length > 128 || /[\x00-\x1f\x7f]/.test(key)) throw new McpOperationError(422, "MCP_QUERY_INVALID");
    });
    const next = new URLSearchParams(params);
    for (const [key, edit] of Object.entries(input.query ?? {})) {
      if (edit === null) next.delete(key);
      else {
        const value = typeof edit === "string" ? edit : edit.value;
        // Only a blank write-only edit preserves a legacy repeated key without replacing its values.
        if (value || !next.has(key) || query.ordinary.includes(key)) next.set(key, query.values[key]!);
      }
    }
    url.search = next.toString();
    if (url.href.length > 16384) throw new McpOperationError(422, "MCP_ENDPOINT_TOO_LONG");
    return activeHttpConfig({ transport: "http", description, url: url.href, missingLegacyQuery: !!prior?.missingLegacyQuery && !input.clearMissingQuery, auth, bearer, headers: headers.values, ordinaryHeaders: headers.ordinary, ordinaryQuery: query.ordinary });
  }

  const prior = previous?.transport === "stdio" ? previous : undefined;
  const image = input.environment === "default" ? defaultImage : input.image?.trim() || (prior?.environment === "custom" ? prior.image : "");
  const command = input.command.trim();
  if (!imagePattern.test(image) || image.includes("://")) throw new McpOperationError(422, "MCP_IMAGE_INVALID");
  // oxlint-disable-next-line no-control-regex -- 拒绝启动命令中的控制字符。
  if (!command || /[\x00-\x1f\x7f]/.test(command)) throw new McpOperationError(422, "MCP_COMMAND_INVALID");
  const env = merge(prior?.env, prior?.ordinaryEnv, input.env, key => key, key => {
    if (!envPattern.test(key)) throw new McpOperationError(422, "MCP_ENV_INVALID");
  });
  const argsSensitive = input.argsSensitive ?? prior?.argsSensitive ?? true;
  if (!argsSensitive && prior?.argsSensitive !== false && (prior?.args.length || prior?.missingArgs) && input.args === undefined)
    throw new McpOperationError(422, "MCP_ARGS_PRIVATE");
  return { transport: "stdio", description, environment: input.environment, image, command, args: input.args ?? prior?.args ?? [],
    argsSensitive, missingArgs: !!prior?.missingArgs && input.args === undefined, env: env.values, ordinaryEnv: env.ordinary };
}

/** Restricts public data to descriptive settings and credential key names. */
export function summarize(config: McpConfig): McpConnection {
  if (config.transport === "http") {
    const url = new URL(config.url), hasQuery = url.search !== "";
    const query = fields(url.searchParams, config.ordinaryQuery);
    url.search = "";
    return presentConnection({ transport: "http", description: config.description, url: url.href, hasQuery, missingLegacyQuery: config.missingLegacyQuery, auth: config.auth, query, headers: fields(Object.entries(config.headers), config.ordinaryHeaders), hasBearer: !!config.bearer, headerNames: Object.keys(config.headers).sort() });
  }
  return { transport: "stdio", environment: config.environment, image: config.image, command: config.command, description: config.description, missingArgs: config.missingArgs, argsSensitive: config.argsSensitive !== false,
    args: config.argsSensitive === false ? config.args : undefined, env: fields(Object.entries(config.env), config.ordinaryEnv),
    argumentCount: config.args.length, envNames: Object.keys(config.env).sort() };
}

/** Migrated definitions need a newly configured candidate before they become operational. */
export const isManaged = (value: unknown): value is McpDefinition => !!value && typeof value === "object" &&
  "configId" in value && typeof value.configId === "string" && "connection" in value && "tools" in value;

/** Projects historical HTTP summaries using the same auth mode as the upstream handshake. */
export function presentConnection(connection: McpConnection): McpConnection {
  if (connection.transport !== "http") return connection;
  const auth = httpAuthMode(connection.auth, connection.hasBearer, connection.headerNames);
  const redact = (field: McpField): McpField => !field.sensitive && privateMcpField(field.name)
    ? { name: field.name, sensitive: true, configured: !!field.value } : field;
  return { ...connection, auth, hasBearer: auth === "bearer" && connection.hasBearer,
    headerNames: connection.headerNames.filter(name => auth !== "none" || !privateMcpField(name)),
    headers: connection.headers?.filter(({ name }) => auth !== "none" || !privateMcpField(name)).map(redact),
    query: connection.query?.map(redact) };
}

/** Hides the private connection reference from administrative API responses. */
export function presentVersion(definition: McpDefinition): McpPublishedConfig {
  return isManaged(definition) ? { ...presentConnection(definition.connection), tools: definition.tools } :
    { transport: "unconfigured", tools: [], code: "MCP_REPUBLISH_REQUIRED", message: "请重新配置、测试并发布此 MCP。" };
}

/** A candidate may be saved incomplete, but cannot connect with absent required credentials. */
export function hasMissingValues(config: McpConfig) {
  const connection = summarize(config);
  if (connection.transport === "http") return connection.missingLegacyQuery || (connection.auth === "bearer" && !connection.hasBearer)
    || (connection.auth === "headers" && !connection.headers?.length)
    || [...connection.headers ?? [], ...connection.query ?? []].some(field => field.sensitive && !field.configured);
  return (config.transport === "stdio" && config.missingArgs)
    || connection.env?.some(field => field.sensitive && !field.configured);
}

/** Rotated or removed historical secrets cannot be carried forward into a new candidate. */
export function copyConfig(source: McpConfig, current?: McpConfig): McpConfig {
  const copy = structuredClone(source.transport === "http" ? activeHttpConfig(source) : source);
  function retain(values: Record<string, string>, ordinary: string[] | undefined, live?: Record<string, string>) {
    for (const [key, value] of Object.entries(values)) {
      if ((!ordinary?.includes(key) || privateMcpField(key)) && value !== live?.[key]) values[key] = "";
    }
  }
  if (copy.transport === "http") {
    const live = current?.transport === "http" ? activeHttpConfig(current) : undefined;
    if (copy.bearer !== live?.bearer) delete copy.bearer;
    retain(copy.headers, copy.ordinaryHeaders, live?.headers);
    const url = new URL(copy.url), liveParams = live && new URL(live.url).searchParams;
    for (const key of new Set(url.searchParams.keys())) {
      if ((!copy.ordinaryQuery?.includes(key) || privateMcpField(key)) &&
          JSON.stringify(url.searchParams.getAll(key)) !== JSON.stringify(liveParams?.getAll(key))) url.searchParams.set(key, "");
    }
    copy.url = url.href;
  } else {
    const live = current?.transport === "stdio" ? current : undefined;
    retain(copy.env, copy.ordinaryEnv, live?.env);
    if (copy.argsSensitive !== false && copy.args.length && JSON.stringify(copy.args) !== JSON.stringify(live?.args)) {
      copy.args = [];
      copy.missingArgs = true;
    }
  }
  return copy;
}

/** Rebuilds only public values when an immutable version's encrypted payload is unavailable. */
export function recoverPublicConfig(connection: McpConnection): McpConfig {
  const settings = (rows: McpField[] | undefined, names: string[]) => {
    const source: McpField[] = rows ?? names.map(name => ({ name, sensitive: true, configured: false }));
    return {
      values: Object.fromEntries(source.map(row => [row.name, row.sensitive || privateMcpField(row.name) ? "" : row.value])),
      ordinary: source.filter(row => !row.sensitive && !privateMcpField(row.name)).map(row => row.name),
    };
  };
  if (connection.transport === "http") {
    const headers = settings(connection.headers, connection.headerNames), query = settings(connection.query, []);
    const url = new URL(connection.url);
    url.search = "";
    for (const [key, value] of Object.entries(query.values)) url.searchParams.set(key, value);
    return { transport: "http", url: url.href, description: connection.description,
      auth: httpAuthMode(connection.auth, connection.hasBearer, connection.headerNames), headers: headers.values, ordinaryHeaders: headers.ordinary,
      ordinaryQuery: query.ordinary, missingLegacyQuery: connection.missingLegacyQuery || (connection.hasQuery && !connection.query) };
  }
  const env = settings(connection.env, connection.envNames);
  return { transport: "stdio", environment: connection.environment, image: connection.image, command: connection.command,
    description: connection.description, env: env.values, ordinaryEnv: env.ordinary, args: connection.args ?? [],
    argsSensitive: connection.argsSensitive !== false, missingArgs: connection.missingArgs || (connection.argsSensitive !== false && connection.argumentCount > 0) };
}
