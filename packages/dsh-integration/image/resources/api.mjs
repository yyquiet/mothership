import { dshUsageFailures, dshExtensionResourcesHeader, dshResourceBindingHeader, dshResourceViewerPath } from "../../contracts.ts";
import { apiData, gatewayFailure, requestTrace } from "../api.mjs";

const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
const textFields = (value, keys) => isRecord(value) && keys.every(key => typeof value[key] === "string");
const numberFields = (value, keys) => isRecord(value) && keys.every(key => Number.isFinite(value[key]));
const listOf = (value, validate) => Array.isArray(value) && value.every(validate);
const optionalCounts = value => ["toolCount", "skillCount", "mcpCount", "knowledgeCount", "extensionResourceCount"].every(key => value[key] === undefined ||
  Number.isSafeInteger(value[key]) && value[key] >= 0);

const isVersion = value => textFields(value, ["versionId", "name"]) && numberFields(value, ["number"]) && typeof value.current === "boolean";
const isPreference = value => isRecord(value) && typeof value.enabled === "boolean" && Number.isSafeInteger(value.revision) && value.revision >= 0;
const isResource = value => isVersion(value) && textFields(value, ["id", "key", "description"]) &&
  ["model", "skill", "mcp", "knowledge", "extensionResource", "agent"].includes(value.kind) && ["direct", "agent"].includes(value.access) &&
  listOf(value.versions, isVersion) && value.versions.some(version => version.versionId === value.versionId) && optionalCounts(value) &&
  ["supportsTools", "supportsImages"].every(key => value[key] === undefined || typeof value[key] === "boolean") &&
  (value.kind !== "extensionResource" || typeof value.extensionTitle === "string") &&
  (value.preference === undefined || isPreference(value.preference)) && (value.usedByAgents === undefined ||
    listOf(value.usedByAgents, ref => textFields(ref, ["id", "versionId", "name"]) && numberFields(ref, ["number"])));
const isCatalog = value => textFields(value, ["updatedAt"]) && numberFields(value, ["leaseMs"]) && value.leaseMs > 0 &&
  textFields(value.context, ["workspaceId", "organizationId", "organizationName", "accountName"]) && listOf(value.resources, isResource) &&
  (value.unavailableKinds === undefined || listOf(value.unavailableKinds, kind => ["knowledge", "extensionResource", "agent"].includes(kind)));
const isTotals = value => numberFields(value, ["spend", "inputTokens", "outputTokens", "requests", "pending"]);
const isBucket = value => textFields(value, ["id", "name"]) && isTotals(value);
const isQuota = value => numberFields(value, ["budget", "used", "remaining", "resetCount"]) && textFields(value, ["nextResetAt"]) &&
  (value.configuredBudget === null || Number.isFinite(value.configuredBudget)) && typeof value.paused === "boolean" &&
  (value.syncError === null || typeof value.syncError === "string");
const isReport = value => textFields(value, ["from", "to", "updatedAt"]) && isTotals(value.totals) &&
  listOf(value.models, isBucket) && listOf(value.organizations, isBucket);
const isUsage = value => isRecord(value) && textFields(value.period, ["start", "end", "nextResetAt"]) && isRecord(value.errors) &&
  value.period.timeZone === "Asia/Shanghai" && (value.quota === null || isQuota(value.quota)) && (value.report === null || isReport(value.report));

function isDetail(value, { id, versionId }) {
  if (!isRecord(value) || !isResource(value.resource) || !isVersion(value.version) ||
      value.resource.id !== id || value.version.versionId !== versionId || value.resource.versionId !== versionId) return false;
  switch (value.resource.kind) {
    case "model": return textFields(value.model, ["alias"]) && numberFields(value.model, ["contextWindow"]);
    case "skill": return listOf(value.files, file => textFields(file, ["path"]) && numberFields(file, ["size"]));
    case "mcp": return listOf(value.tools, tool => textFields(tool, ["name"]) && isRecord(tool.inputSchema) &&
      (tool.description === undefined || typeof tool.description === "string"));
    case "knowledge": return true;
    case "extensionResource": return isRecord(value.extensionInputs) && Object.values(value.extensionInputs).every(label => typeof label === "string");
    case "agent": return typeof value.instructions === "string" && listOf(value.dependencies, dep =>
      textFields(dep, ["id", "versionId", "name"]) && ["skill", "mcp", "knowledge", "extensionResource"].includes(dep.kind) && numberFields(dep, ["number"]));
  }
}

function itemPath({ id, versionId, path }) {
  const query = new URLSearchParams({ versionId });
  if (path !== undefined) query.set("path", path);
  return `/items/${encodeURIComponent(id)}${path === undefined ? "" : "/file"}?${query}`;
}

/** Reads the browser gateway with the signed-in workbench cookie and validates the fields the view consumes. */
export function createResourceViewerApi(fetcher = fetch) {
  async function read(path, signal, validate, init = {}) {
    let response;
    try {
      response = await fetcher(dshResourceViewerPath + path, { method: "GET", credentials: "same-origin",
        cache: "no-store", redirect: "error", signal, ...init, headers: { Accept: "application/json", [dshExtensionResourcesHeader]: "1", ...init.headers } });
    } catch {
      throw { transport: true };
    }
    if (!response.ok) throw await gatewayFailure(response);
    if (init.binding && response.headers.get(dshResourceBindingHeader) !== init.binding) throw { status: 401 };
    let envelope;
    try {
      envelope = await response.json();
    } catch (error) {
      throw error instanceof SyntaxError ? { invalid: true } : { transport: true };
    }
    let data;
    try { data = apiData(envelope, response); }
    catch { throw { invalid: true }; }
    if (data === null || !validate(data)) throw { invalid: true };
    if (path === "/usage") {
      // Per-section presence is the old and new failure signal. Never render or retain provider diagnostics.
      const { quota, report, period } = data;
      const requestId = requestTrace(envelope.requestId);
      return {
        period, report, quota: quota && { ...quota, syncError: !!quota.syncError },
        ...dshUsageFailures(data),
        ...(requestId && (!quota || !report) && { requestId }),
      };
    }
    return data;
  }

  return {
    catalog: (_, signal) => read("/catalog", signal, isCatalog),
    usage: (_, signal) => read("/usage", signal, isUsage),
    run: (item, signal) => read(`/items/${encodeURIComponent(item.id)}/run?${new URLSearchParams({ versionId: item.versionId })}`,
      signal, data => textFields(data, ["text"]), { method: "POST", binding: item.binding,
        headers: { "Content-Type": "application/json", [dshResourceBindingHeader]: item.binding ?? "" }, body: JSON.stringify({ input: item.input }) }),
    preference: (item, signal) => read(`/items/${encodeURIComponent(item.id)}/preference`, signal,
      data => data.id === item.id && isPreference(data.preference) && data.preference.enabled === item.enabled && data.preference.revision === item.revision + 1,
      { method: "PATCH", binding: item.binding, headers: { "Content-Type": "application/json", [dshResourceBindingHeader]: item.binding ?? "" },
        body: JSON.stringify({ enabled: item.enabled, revision: item.revision }) }),
    detail: (item, signal) => read(itemPath(item), signal, data => isDetail(data, item)),
    file: (item, signal) => read(itemPath(item), signal, data => textFields(data, ["path"]) &&
      data.path === item.path && numberFields(data, ["size"]) &&
      (typeof data.text === "string" || data.text === null && ["binary", "too-large"].includes(data.reason))),
  };
}
