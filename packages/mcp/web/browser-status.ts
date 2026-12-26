import type { MessageKey } from "@mothership/ui/i18n";
import type { McpTestReport } from "../contracts";
import { currentMcpVersion, type McpEntry } from "./config-fields";

export type RuntimeSummary = { versionId: string; sessions: number; state: McpTestReport["state"] | null };
type Status = { key: MessageKey; tone: "success" | "warning" | "error" | "info" | "neutral" };

/** Runtime observations are version-specific and independent of grants, activation and publication. */
export function mcpRuntimeStatus(entry: McpEntry, runtime?: RuntimeSummary): Status {
  const version = currentMcpVersion(entry);
  if (!version) return { key: "common.notYetPublished", tone: "neutral" };
  if (version.definition.transport === "unconfigured") return { key: "mcp.needsSetup", tone: "warning" };
  if (!runtime || runtime.versionId !== version.id) return { key: "mcp.runtimeUnchecked", tone: "neutral" };
  if (runtime.state === "failed") return { key: "common.connectionError", tone: "error" };
  if (runtime.state === "running") return { key: "mcp.runningDiagnostics", tone: "info" };
  if (runtime.state === "passed") return { key: "mcp.lastConnectionSuccessful", tone: "success" };
  return { key: "mcp.runtimeUnchecked", tone: "neutral" };
}

export function mcpBrowserStatuses(entry: McpEntry, runtime?: RuntimeSummary) {
  const version = currentMcpVersion(entry);
  const publication: Status = {
    key: !version ? "common.unpublished" : version.withdrawnAt ? "common.currentVersionWithdrawn" : "common.currentRelease",
    tone: !version ? "neutral" : version.withdrawnAt ? "error" : "success",
  };
  const activation: Status = { key: entry.enabled ? "common.enabled" : "common.disabled", tone: entry.enabled ? "neutral" : "warning" };
  const statuses: [Status, Status, ...Status[]] = [publication, activation];
  if (entry.draft) statuses.push({ key: "mcp.draftAvailable", tone: "warning" });
  if (version) statuses.push(mcpRuntimeStatus(entry, runtime));
  else if (!entry.draft) statuses.push({ key: "mcp.needsSetup", tone: "warning" });
  return statuses;
}

export function mcpRowStatuses(entry: McpEntry, runtime?: RuntimeSummary) {
  const [publication, activation, ...additional] = mcpBrowserStatuses(entry, runtime);
  if (!entry.enabled || publication.key !== "common.currentRelease") return [publication, activation, ...additional];
  const warnings = additional.filter(({ key }) => key !== "mcp.lastConnectionSuccessful" && key !== "mcp.runtimeUnchecked");
  return [{ ...activation, tone: "success" as const }, ...warnings];
}
