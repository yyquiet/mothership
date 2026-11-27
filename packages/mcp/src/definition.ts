import { z } from "zod";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { PublicationError } from "@mothership/publications";
import type { McpConfigInput, McpConnection, McpPublishedConfig } from "../contracts";

const text = (limit: number) => z.string().max(limit).refine(value => !value.includes("\0"));
const secretFields = z.record(text(128).min(1), text(4096).nullable())
  .refine(value => Object.keys(value).length <= 50);
const http = z.strictObject({
  transport: z.literal("http"), url: text(2048).optional(), bearer: text(4096).nullable().optional(), headers: secretFields.optional(),
});
const stdio = z.strictObject({
  transport: z.literal("stdio"), environment: z.enum(["default", "custom"]), image: text(300).optional(),
  command: text(1024).min(1), args: z.array(text(4096)).max(64).optional(), env: secretFields.optional(),
});

export const mcpConfigInput = z.discriminatedUnion("transport", [http, stdio]);

/** Private connection payload unsealed only in the control plane or trusted stdio runner. */
export type McpConfig = {
  transport: "http"; url: string; bearer?: string; headers: Record<string, string>;
} | {
  transport: "stdio"; environment: "default" | "custom"; image: string;
  command: string; args: string[]; env: Record<string, string>;
};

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
const malformed = () => new PublicationError(422, "MCP connection settings are invalid");

function merge(previous: Record<string, string> | undefined, edits: Record<string, string | null> | undefined,
  normalize: (key: string) => string, validate: (key: string, value: string | null) => void) {
  const result = new Map(Object.entries(previous ?? {}).map(([key, value]) => [normalize(key), [key, value] as const]));
  const visited = new Set<string>();
  for (const [key, value] of Object.entries(edits ?? {})) {
    const canonical = normalize(key);
    validate(canonical, value);
    if (visited.has(canonical)) throw malformed();
    visited.add(canonical);
    if (value === null) result.delete(canonical);
    else if (value !== "") result.set(canonical, [key, value]);
  }
  if (result.size > 50) throw malformed();
  return Object.fromEntries(result.values());
}

function parseUrl(value: string | undefined) {
  if (!value || !URL.canParse(value)) throw new PublicationError(422, "Enter a valid HTTP or HTTPS MCP endpoint");
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash)
    throw new PublicationError(422, "MCP endpoint must use HTTP or HTTPS without address credentials or a fragment");
  return url;
}

/** Merges only a configuration of the same transport and validates all values before storage. */
export function prepareConfig(input: McpConfigInput, previous: McpConfig | undefined, defaultImage: string): McpConfig {
  if (input.transport === "http") {
    const prior = previous?.transport === "http" ? previous : undefined;
    const url = parseUrl(input.url?.trim() || prior?.url);
    const bearer = input.bearer === null ? undefined : input.bearer?.trim() || prior?.bearer;
    if (bearer && !/^[A-Za-z0-9._~+\/-]+=*$/.test(bearer)) throw malformed();
    const headers = merge(prior?.headers, input.headers, key => key.toLowerCase(), (key, value) => {
      if (!fieldPattern.test(key) || reservedHeaders.has(key) || key.startsWith("x-forwarded-") ||
          (value !== null && /[^\x09\x20-\x7e\x80-\xff]/.test(value))) throw malformed();
    });
    if (bearer && Object.keys(headers).some(key => key.toLowerCase() === "authorization")) throw malformed();
    return { transport: "http", url: url.href, bearer, headers };
  }

  const prior = previous?.transport === "stdio" ? previous : undefined;
  const image = input.environment === "default" ? defaultImage : input.image?.trim() || (prior?.environment === "custom" ? prior.image : "");
  const command = input.command.trim();
  if (!imagePattern.test(image) || image.includes("://") || !command || /[\x00-\x1f\x7f]/.test(command)) throw malformed();
  const env = merge(prior?.env, input.env, key => key, key => {
    if (!envPattern.test(key)) throw malformed();
  });
  return { transport: "stdio", environment: input.environment, image, command, args: input.args ?? prior?.args ?? [], env };
}

/** Restricts public data to descriptive settings and credential key names. */
export function summarize(config: McpConfig): McpConnection {
  if (config.transport === "http") {
    const url = new URL(config.url), hasQuery = url.search !== "";
    url.search = "";
    return { transport: "http", url: url.href, hasQuery, hasBearer: !!config.bearer, headerNames: Object.keys(config.headers).sort() };
  }
  return { transport: "stdio", environment: config.environment, image: config.image, command: config.command,
    argumentCount: config.args.length, envNames: Object.keys(config.env).sort() };
}

/** Migrated definitions need a newly configured candidate before they become operational. */
export const isManaged = (value: unknown): value is McpDefinition => !!value && typeof value === "object" &&
  "configId" in value && typeof value.configId === "string" && "connection" in value && "tools" in value;

/** Hides the private connection reference from administrative API responses. */
export function presentVersion(definition: McpDefinition): McpPublishedConfig {
  return isManaged(definition) ? { ...definition.connection, tools: definition.tools } :
    { transport: "unconfigured", tools: [], message: "请重新配置、测试并发布此 MCP。" };
}
