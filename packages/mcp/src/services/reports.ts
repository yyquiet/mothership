import { ToolSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { mcpProcessCategories, type McpProcessReport, type McpTestReport, type McpTestStage } from "../../contracts";
import { toolSnapshot } from "../adapters/streamable-http";
import { testMessages } from "../errors";

export const testTimeout = 65_000;
type Failure = Extract<McpTestReport, { state: "failed" }>;
const allowedProcessCategories = new Set<string>(Object.values(mcpProcessCategories));
const safeMessages = new Set(Object.values(testMessages));
const phase = z.enum(["pending", "passed", "failed"]);
const metadata = z.object({
  attemptId: z.uuid(), revision: z.int().positive(), updatedAt: z.iso.datetime({ offset: true }),
  retries: z.int().nonnegative().optional().catch(undefined),
  stages: z.object({ connection: phase, initialize: phase, discovery: phase }).optional().catch(undefined),
});

/** Both runner responses and stored records are limited to the runner's four public categories. */
export function publicProcessReport(process: McpProcessReport): McpProcessReport {
  return {
    exitCode: Number.isSafeInteger(process.exitCode) ? process.exitCode : null,
    stderr: Array.isArray(process.stderr) ? process.stderr.slice(-8).map(item => allowedProcessCategories.has(item) ? item : mcpProcessCategories.other) : [],
  };
}

function publicDetails({ code, details }: Failure): Failure["details"] {
  const params = details?.params;
  if (!params || typeof params !== "object") return;
  if ("upstreamStatus" in params) {
    const status = params.upstreamStatus;
    if (code === "MCP_TEST_AUTH_FAILED" && (status === 401 || status === 403) ||
        code === "MCP_TEST_RATE_LIMITED" && status === 429) return { params: { upstreamStatus: status } };
  }
  if ((code === "MCP_TEST_TOOL_LIMIT" || code === "MCP_TEST_PAGE_LIMIT") &&
      "limit" in params && Number.isSafeInteger(params.limit) && params.limit > 0) return { params: { limit: params.limit } };
  if (code === "MCP_TEST_SIZE_LIMIT" && "maxBytes" in params && Number.isSafeInteger(params.maxBytes) && params.maxBytes > 0)
    return { params: { maxBytes: params.maxBytes } };
}

/** An abandoned attempt is displayed as interrupted without manufacturing a new attempt or writing on read. */
export function timely(report: McpTestReport | null): McpTestReport | null {
  if (!report) return null;
  const parsed = metadata.safeParse(report);
  if (!parsed.success) return null;
  const { stages, updatedAt } = parsed.data;
  // Old failures may lack stage information. Never turn incomplete evidence into a publishable snapshot.
  if (!stages && report.state !== "failed") return null;
  const base = { ...parsed.data, stages: stages ?? { connection: "pending", initialize: "pending", discovery: "pending" } as const,
    ...(report.process ? { process: publicProcessReport(report.process) } : {}) };
  if (report.state === "passed") {
    if (!Object.values(base.stages).every(value => value === "passed") || !Array.isArray(report.tools)) return null;
    const snapshot = toolSnapshot();
    try {
      for (const tool of report.tools) snapshot.add(ToolSchema.parse(tool));
    } catch { return null; }
    return { ...base, state: "passed", tools: snapshot.tools };
  }
  if (report.state === "running") {
    if (Date.now() - Date.parse(updatedAt) < testTimeout + 30_000) return { ...base, state: "running" };
    const stage = (Object.keys(base.stages) as McpTestStage[]).find(key => base.stages[key] === "pending") ?? "discovery";
    return { ...base, stages: { ...base.stages, [stage]: "failed" }, state: "failed",
      code: "MCP_TEST_INTERRUPTED", message: testMessages.MCP_TEST_INTERRUPTED };
  }
  if (report.state !== "failed") return null;
  const code = typeof report.code === "string" && Object.hasOwn(testMessages, report.code) ? report.code as keyof typeof testMessages : undefined;
  const details = publicDetails(report);
  // A legacy message can be displayed, never used as a signal to reconstruct an error code.
  const message = safeMessages.has(report.message) ? report.message : code ? testMessages[code] : testMessages.MCP_TEST_CONNECTION_FAILED;
  return { ...base, state: "failed", message, ...(code ? { code } : {}), ...(details ? { details } : {}) };
}
