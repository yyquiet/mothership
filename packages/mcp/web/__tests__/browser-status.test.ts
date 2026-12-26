import { expect, test } from "bun:test";
import { mcpBrowserStatuses, mcpRowStatuses, mcpRuntimeStatus, type RuntimeSummary } from "../browser-status";
import type { McpEntry } from "../config-fields";

const definition = {
  transport: "http" as const, url: "https://example.test/mcp", hasQuery: false, hasBearer: false, headerNames: [], tools: [],
};
const entry: McpEntry = {
  id: "mcp-id", kind: "mcp", key: "service", name: "Service", enabled: true, organizationIds: [], revision: 2,
  currentVersionId: "mcp-v2", updatedAt: "", draft: null,
  versions: [{ id: "mcp-v2", resourceId: "mcp-id", number: 2, name: "Service", definition, notes: null, publishedAt: "", withdrawnAt: null }],
};
const failed: RuntimeSummary = { versionId: "mcp-v2", sessions: 2, state: "failed" };

test("MCP keeps current diagnostic failure separate from activation, access and active sessions", () => {
  expect(mcpBrowserStatuses(entry, failed).map(({ key }) => key)).toEqual([
    "common.currentRelease", "common.enabled", "common.connectionError",
  ]);
  expect(mcpRuntimeStatus(entry, { ...failed, versionId: "mcp-v1" }).key).toBe("mcp.runtimeUnchecked");
  expect(mcpRuntimeStatus(entry, { ...failed, state: null }).key).toBe("mcp.runtimeUnchecked");
});

test("legacy MCP without configured transport shows the setup requirement before diagnostic status", () => {
  const legacy: McpEntry = { ...entry, versions: [{ ...entry.versions[0]!, definition: { transport: "unconfigured", tools: [], message: "Legacy" } }] };
  expect(mcpRuntimeStatus(legacy, failed)).toEqual({ key: "mcp.needsSetup", tone: "warning" });
  expect(mcpRuntimeStatus({ ...entry, currentVersionId: null }, failed).key).toBe("common.notYetPublished");
});


test("MCP row condenses a healthy release and keeps any current connection failure", () => {
  expect(mcpRowStatuses(entry, { ...failed, state: "passed" })).toEqual([{ key: "common.enabled", tone: "success" }]);
  expect(mcpRowStatuses(entry, failed).map(({ key }) => key)).toEqual(["common.enabled", "common.connectionError"]);
});
