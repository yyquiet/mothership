import type { Tool } from "@modelcontextprotocol/sdk/types.js";

/** Ordinary settings can be displayed. A sensitive row only exposes presence. */
export type McpField = { name: string; sensitive: false; value: string } | { name: string; sensitive: true; configured: boolean };
export type McpFieldEdits = Record<string, string | null | { value: string; sensitive: boolean }>;
export type McpAuth = "none" | "bearer" | "headers";

/** Authentication field names always stay private, including for older API clients. */
export function privateMcpField(name: string) {
  return /authorization|cookie|token|api[-_]?key|secret|pass(?:word|wd)|signature|credential|private[-_]?key|(?:^|[-_])(?:auth|key|sig)$/i.test(name);
}

/** Older records stored credentials before authentication modes existed. */
export function httpAuthMode(auth: McpAuth | undefined, hasBearer: boolean, headerNames: string[]): McpAuth {
  return auth ?? (hasBearer ? "bearer" : headerNames.some(privateMcpField) ? "headers" : "none");
}

/** Additive properties allow old immutable connection summaries to remain readable. */
export type McpConnection = { description?: string } & ({
  transport: "http"; url: string; hasQuery: boolean; hasBearer: boolean; headerNames: string[];
  missingLegacyQuery?: boolean; auth?: McpAuth; headers?: McpField[]; query?: McpField[];
} | {
  transport: "stdio"; environment: "default" | "custom"; image: string; command: string; argumentCount: number; envNames: string[];
  missingArgs?: boolean; argsSensitive?: boolean; args?: string[]; env?: McpField[];
});

/** Legacy unclassified fields remain private. Empty private inputs preserve, null removes. */
export type McpConfigInput = { description?: string } & ({
  transport: "http"; url?: string; clearMissingQuery?: boolean; auth?: McpAuth; bearer?: string | null; headers?: McpFieldEdits; query?: McpFieldEdits;
} | {
  transport: "stdio"; environment: "default" | "custom"; image?: string; command: string; args?: string[]; argsSensitive?: boolean; env?: McpFieldEdits;
});

/** The phases reported by a connection test, with unattempted work left pending. */
export type McpTestStage = "connection" | "initialize" | "discovery";
export type McpTestStages = Record<McpTestStage, "pending" | "passed" | "failed">;

/** Fixed wire categories emitted by existing runner images. These values are not raw stderr. */
export const mcpProcessCategories = {
  auth: "认证失败", missing: "找不到文件或命令", timeout: "请求超时", other: "进程产生错误输出",
} as const;

/** Runner diagnostics contain only bounded, allowlisted categories and observed process exit codes. */
export type McpProcessReport = { exitCode: number | null; stderr: string[] };

/** Persisted status of a single candidate or published-version diagnostic attempt. */
export type McpTestReport = {
  process?: McpProcessReport;
  retries?: number;
  attemptId: string;
  revision: number;
  updatedAt: string;
  stages: McpTestStages;
} & ({ state: "running" } | { state: "failed"; message: string; code?: string; details?: { params: { upstreamStatus: number } | { limit: number } | { maxBytes: number } } } | { state: "passed"; tools: Tool[] });

/** Administrative projection of a published MCP version. */
export type McpPublishedConfig = McpConnection & { tools: Tool[] }
  | { transport: "unconfigured"; tools: []; message: string; code?: string };
