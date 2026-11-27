import type { Tool } from "@modelcontextprotocol/sdk/types.js";

/** Public connection settings; values in credentials, arguments and URL query strings remain private. */
export type McpConnection = {
  transport: "http";
  url: string;
  hasQuery: boolean;
  hasBearer: boolean;
  headerNames: string[];
} | {
  transport: "stdio";
  environment: "default" | "custom";
  image: string;
  command: string;
  argumentCount: number;
  envNames: string[];
};

/** Write-only values retain the previous setting when empty or omitted. Null removes a credential. */
export type McpConfigInput = {
  transport: "http";
  url?: string;
  bearer?: string | null;
  headers?: Record<string, string | null>;
} | {
  transport: "stdio";
  environment: "default" | "custom";
  image?: string;
  command: string;
  args?: string[];
  env?: Record<string, string | null>;
};

/** The phases reported by a connection test, with unattempted work left pending. */
export type McpTestStage = "connection" | "initialize" | "discovery";
export type McpTestStages = Record<McpTestStage, "pending" | "passed" | "failed">;

/** Persisted status of a single candidate or published-version diagnostic attempt. */
export type McpTestReport = {
  attemptId: string;
  revision: number;
  updatedAt: string;
  stages: McpTestStages;
} & ({ state: "running" } | { state: "failed"; message: string } | { state: "passed"; tools: Tool[] });

/** Administrative projection of a published MCP version. */
export type McpPublishedConfig = McpConnection & { tools: Tool[] }
  | { transport: "unconfigured"; tools: []; message: string };
