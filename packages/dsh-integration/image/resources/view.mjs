import { failureDetails, failureText } from "../failure-view.mjs";
import { msg, displayLocale, subscribeLocale, formatter } from "../locale.mjs";
import { createElement as h, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { KnowledgeDetail, ResourcePreference } from "./preferences.mjs";
import { dshUsageReasons, dshWorkbenchReconnectEvent } from "../../contracts.ts";

const categories = [
  { id: "model", get label() { return msg("modelsUsage"); }, get title() { return msg("availableModels"); } },
  { id: "skill", label: "Skills", get title() { return msg("availableSkills"); } },
  { id: "mcp", label: "MCP", get title() { return msg("availableMCPServices"); } },
  { id: "knowledge", get label() { return msg("knowledgeBases"); }, get title() { return msg("availableKnowledgeBases"); } },
  { id: "extensionResource", get label() { return msg("extensionResources"); }, get title() { return msg("availableExtensionResources"); } },
  { id: "agent", label: "Agents", get title() { return msg("availableAgents"); } },
];
const kindLabel = { get model() { return msg("model"); }, skill: "Skill", mcp: "MCP", get knowledge() { return msg("knowledgeBases"); }, get extensionResource() { return msg("extensionResources"); }, agent: "Agent" };
const currency = formatter(Intl.NumberFormat, { style: "currency", currency: "CNY", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const unitPrice = formatter(Intl.NumberFormat, { style: "currency", currency: "CNY", maximumFractionDigits: 8 });
const count = formatter(Intl.NumberFormat);
const timeZone = "Asia/Shanghai";
const date = formatter(Intl.DateTimeFormat, { timeZone, month: "numeric", day: "numeric" });
const time = formatter(Intl.DateTimeFormat, { timeZone, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const valueText = (formatter, value) => Number.isFinite(value) ? formatter().format(value) : "—";
const dateText = (formatter, iso) => valueText(formatter, Date.parse(iso));
const money = value => valueText(currency, value);
const quantity = value => valueText(count, value);
const compactQuantity = value => value >= 1_000_000 ? `${Number((value / 1_000_000).toFixed(2))}M`
  : value >= 1_000 ? `${Number((value / 1_000).toFixed(2))}K` : quantity(value);
const periodicRange = ({ start, end }) => `${dateText(date, start)} – ${valueText(date, Date.parse(end) - 1)}`;

const icons = {
  plugin: "M20 13.4V20a1 1 0 0 1-1 1h-5.5v-1.2a2.6 2.6 0 0 0-5.2 0V21H4a1 1 0 0 1-1-1v-5.5h1.2a2.6 2.6 0 0 0 0-5.2H3V5a1 1 0 0 1 1-1h5V3a2.5 2.5 0 0 1 5 0v1h5a1 1 0 0 1 1 1v3.4a2.5 2.5 0 1 0 0 5Z",
  copy: "M10 8h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2ZM16 4V3a1 1 0 0 0-1-1H5a3 3 0 0 0-3 3v10a1 1 0 0 0 1 1h1",
  tick: "M5 12.5l4.5 4.6L19 7",
  history: "M3 4v6h6M3.7 9a8.8 8.8 0 1 1-.2 6M12 7.5V12l3.4 2",
  download: "M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l3 2",
  check: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M8 12l3 3 5-6",
  package: "M3 7l9-5 9 5v10l-9 5-9-5ZM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5V14",
  arrow: "M4 12H20M14 6l6 6-6 6",
  layers: "m12 3 9 5-9 5-9-5 9-5Zm9 9-9 5-9-5m18 4-9 5-9-5",
  model: "M8 8h8v8H8zM9 3v5m6-5v5m-6 8v5m6-5v5M3 9h5m-5 6h5m8-6h5m-5 6h5",
  skill: "M8 3h6l5 5v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h2Zm6 0v6h5M8 13h8m-8 4h8",
  mcp: "M9 3v5m6-5v5M7 8h10v4a5 5 0 0 1-5 5v4m0-4a5 5 0 0 1-5-5V8Z",
  extensionResource: "M4 3h11l5 5v13H4ZM14 3v6h6M8 13h8M8 17h6",
  knowledge: "M4 4h5a4 4 0 0 1 3 1 4 4 0 0 1 3-1h5v15h-5a4 4 0 0 0-3 1 4 4 0 0 0-3-1H4ZM12 5v15M7 8h2m6 0h2M7 12h2m6 0h2",
  agent: "M12 5V3m-6 6h12a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2Zm2 5h1m6 0h1M2 14h2m16 0h2",
  search: "M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0Zm-2 4 6 6",
  next: "m9 5 7 7-7 7",
  back: "m15 5-7 7 7 7",
  close: "m6 6 12 12M18 6 6 18",
  refresh: "M20 10a8 8 0 1 0 0 5m0-10v5h-5",
  shield: "m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3Z",
  info: "M12 8h.01M12 11v6M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0",
};

/** A resource glyph used inside DSH's native sidebar button and this panel. */
export function ResourceIcon({ name, size = 18 }) {
  return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.65,
    strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, h("path", { d: icons[name] }));
}

function resourceFailure(error, fallback) {
  const code = error?.code;
  const known = ["INVALID_REQUEST", "VALIDATION_FAILED", "PAYLOAD_TOO_LARGE", "CONFLICT", "UNAVAILABLE",
    "UNSUPPORTED_MEDIA_TYPE", "BAD_GATEWAY", "RATE_LIMITED", "GATEWAY_TIMEOUT", "NOT_FOUND"].includes(code);
  return h("div", null, failureText(error, fallback), failureDetails(error, known && code));
}

function ExtensionDetail({ snapshot, run }) {
  const { detail, result, runStatus } = snapshot;
  const pending = runStatus === "loading";
  return h("section", { className: "msr-detail-section" }, h("h3", null, detail.resource.extensionTitle),
    detail.version.current ? h("form", { className: "msr-extension-form", onSubmit: event => {
      event.preventDefault();
      run(Object.fromEntries(new FormData(event.currentTarget)));
    } }, Object.entries(detail.extensionInputs).map(([name, label]) =>
      h("label", { key: name }, label, h("input", { name, required: true, maxLength: 2048, readOnly: pending }))),
    h(Button, { type: "submit", disabled: pending }, pending ? msg("running") : msg("run")),
    runStatus === "error" && h(Notice, { tone: "error" }, resourceFailure(snapshot.runFailure, "couldNotRunCheckYourInputAnd")),
    runStatus === "ready" && h("pre", { className: "msr-code", role: "status" }, result))
      : h("p", { className: "msr-muted" }, msg("onlyAgentsPinnedToThisVersionCan")));
}

function Button({ children, icon, className = "", ...props }) {
  return h("button", { type: "button", className: `msr-button ${className}`, ...props }, icon && h(ResourceIcon, { name: icon, size: 15 }), children);
}

function Tag({ children, tone, className }) {
  return h("span", { className: className ? `msr-tag ${className}` : "msr-tag", "data-tone": tone }, children);
}

function Status({ children, tone = "success" }) {
  return h("span", { className: "msr-status", "data-tone": tone }, h("span", { className: "msr-dot", "aria-hidden": true }), children);
}

function Money({ value }) {
  return h("strong", null, currency().formatToParts(value).map((part, index) => part.type === "currency"
    ? h("span", { className: "msr-currency-symbol", key: index }, part.value) : part.value));
}

function Notice({ children, tone = "warning" }) {
  return h("div", { className: "msr-notice", "data-tone": tone, role: "status" }, children);
}

function Placeholder({ title, message, action, onAction }) {
  return h("div", { className: "msr-placeholder" }, h("strong", null, title), message && h("div", null, message),
    action && h(Button, { onClick: onAction }, action));
}

function Loading() {
  return h("div", { className: "msr-loading", role: "status", "aria-label": msg("loadingResourcesAndUsage") },
    h("div", { className: "msr-pair", "aria-hidden": true }, h("div", { className: "msr-skeleton msr-skeleton-card" }),
      h("div", { className: "msr-skeleton msr-skeleton-card" })),
    h("div", { className: "msr-skeleton msr-skeleton-line", "aria-hidden": true }),
    h("div", { className: "msr-skeleton msr-skeleton-card", "aria-hidden": true }),
    h("p", { className: "msr-muted" }, msg("loadingYourResourcesAndUsage")));
}

function Search({ label, value, onChange, placeholder }) {
  return h("label", { className: "msr-search" }, h(ResourceIcon, { name: "search", size: 16 }),
    h("input", { type: "search", "aria-label": label, value, placeholder, onChange: event => onChange(event.target.value) }));
}

function ResourceTabs({ category, id, catalog, select }) {
  function handleKey(event) {
    const index = categories.findIndex(tab => tab.id === category);
    const length = categories.length;
    const next = { ArrowLeft: (index + length - 1) % length, ArrowRight: (index + 1) % length, Home: 0, End: length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    select(categories[next].id);
    event.currentTarget.children[next]?.focus();
  }

  return h("div", { className: "msr-tabs", role: "tablist", "aria-label": msg("resourceCategories"), onKeyDown: handleKey }, categories.map(tab => {
    const selected = tab.id === category;
    return h(Button, { key: tab.id, id: `${id}-${tab.id}`, role: "tab", "aria-selected": selected, tabIndex: selected ? 0 : -1,
      "aria-controls": `${id}-content`, onClick: () => select(tab.id) }, h("span", null, tab.label), catalog &&
      h("span", { className: "msr-counter" }, catalog.unavailableKinds?.includes(tab.id) ? "—" : catalog.resources.filter(item => item.kind === tab.id).length));
  }));
}

function allowanceStatus(quota) {
  if (!quota) return null;
  if (quota.syncError) return msg("syncFailed");
  if (quota.paused) return msg("accessPaused");
  if (quota.budget <= 0) return quota.configuredBudget === null ? msg("budgetMissing") : msg("callsBlocked");
  return quota.remaining <= 0 ? msg("quotaExhausted") : null;
}

function BudgetCard({ quota, error, loading, retry }) {
  const allowance = allowanceStatus(quota);
  const amount = quota && h("div", { className: "msr-amount" }, h(Money, { value: quota.remaining }), h("span", null, msg("remaining")));
  return h("section", { className: "msr-card msr-budget-card", "aria-label": msg("personalModelQuota") },
    h("div", { className: "msr-card-header" }, h("h2", null, msg("personalModelQuota")), quota &&
      h(Status, { tone: allowance ? "error" : "success" }, allowance || msg("active"))),
    h("p", { className: "msr-muted" }, msg("personalSharedAcrossOrganizationsCNY")),
    quota ? h("div", null, amount, h("div", { className: "msr-metrics" },
      h("span", null, msg("used"), h("strong", null, money(quota.used))),
      h("span", null, msg("monthlyBudget"), h("strong", null, money(quota.budget)))),
      quota.budget > 0 && h("progress", { "aria-label": msg("monthlyBudgetUsage"), value: Math.max(0, Math.min(1, quota.used / quota.budget)), max: 1 }),
      h("p", { className: "msr-muted" }, msg("nextResetShanghaiTime", { v0: dateText(time, quota.nextResetAt) })),
      quota.resetCount > 0 && h("p", { className: "msr-muted" }, msg("resetsThisPeriodActualSpendingIsRetained", { v0: quantity(quota.resetCount) })),
      quota.syncError && h(Notice, { tone: "error" }, msg("couldNotSyncModelQuotaTryAgain")))
      : h(Placeholder, { title: loading ? msg("loadingQuota") : msg("quotaUnavailable"), message: !loading && error,
        action: loading || !retry ? null : msg("retryLoadingQuota"), onAction: retry }));
}

function UsageCard({ report, period, error, loading, retry }) {
  const totals = report?.totals;
  const hasSettled = totals && (totals.pending === 0 || totals.pending < totals.requests);
  return h("section", { className: "msr-card", "aria-label": msg("usageThisPeriod") },
    h("div", { className: "msr-card-header" }, h("h2", null, msg("usageThisPeriod")), period &&
      h("span", { className: "msr-muted" }, periodicRange(period))),
    h("p", { className: "msr-muted" }, msg("personalAllOrganizationsShanghaiTime"), report && msg("updated", { v0: dateText(time, report.updatedAt) })),
    report ? h("div", null,
      h("div", { className: "msr-amount" }, hasSettled ? h(Money, { value: totals.spend }) : h("strong", null, "—"), h("span", null, msg("settledCharges"))),
      h("dl", { className: "msr-usage-metrics" }, [
        [msg("inputTokens"), hasSettled ? compactQuantity(totals.inputTokens) : "—"],
        [msg("outputTokens"), hasSettled ? compactQuantity(totals.outputTokens) : "—"],
        [msg("requests"), quantity(totals.requests)],
      ].map(([label, value]) => h("div", { key: label }, h("dt", null, label), h("dd", null, value)))),
      totals.pending > 0 && h("p", { className: "msr-pending-note", role: "status" }, h(ResourceIcon, { name: "info", size: 14 }),
        msg("requestsAwaitingSettlementTheirChargesAndTokens", { v0: quantity(totals.pending) })))
      : h(Placeholder, { title: loading ? msg("loadingUsage") : msg("usageUnavailable"), message: !loading && error,
        action: loading || !retry ? null : msg("retryLoadingUsage"), onAction: retry }));
}

function UsageBuckets({ title, entries }) {
  return h("section", { className: "msr-buckets" }, h("h3", null, title), entries.length === 0
    ? h("p", { className: "msr-muted" }, msg("noUsageThisPeriod"))
    : h("table", null, h("thead", null, h("tr", null, [msg("nameTokens"), msg("requests2"), msg("settled")].map(label => h("th", { key: label, scope: "col" }, label)))),
      h("tbody", null, entries.map(item => {
        const hasSettled = item.pending === 0 || item.pending < item.requests;
        return h("tr", { key: item.id }, h("td", null, h("strong", null, item.name), h("span", { className: "msr-muted" },
          hasSettled ? msg("inputOutput", { v0: compactQuantity(item.inputTokens), v1: compactQuantity(item.outputTokens) }) : msg("pending"))),
        h("td", null, quantity(item.requests), item.pending > 0 && h("span", { className: "msr-muted" }, msg("pending2", { v0: quantity(item.pending) }))),
        h("td", null, hasSettled ? money(item.spend) : "—"));
      }))));
}

function Usage({ snapshot, expanded, toggle, retry }) {
  const { quota, report, period, errors, errorCodes, requestId } = snapshot.usage ?? {};
  const failed = snapshot.usageStatus === "error" ? snapshot.usageFailure ?? {} : null;
  function sectionFailure(section, fallback) {
    if (failed) return resourceFailure(failed, fallback);
    if (!errors?.[section] && !errorCodes?.[section]) return null;
    const known = errorCodes?.[section] === dshUsageReasons[section];
    return h("div", null, msg(fallback), failureDetails({ requestId }, known && dshUsageReasons[section]));
  }
  const loading = snapshot.usageStatus === "idle" || snapshot.usageStatus === "loading";
  const retryUsage = snapshot.status === "ready" ? retry : null;
  return h("section", { className: "msr-usage", "aria-label": msg("personalQuotaAndUsage") },
    h("div", { className: "msr-pair" }, h(BudgetCard, { quota, error: sectionFailure("quota", "quotaReadFailed"), loading, retry: retryUsage }),
      h(UsageCard, { report, period, error: sectionFailure("report", "usageReadFailed"), loading, retry: retryUsage })),
    allowanceStatus(quota) && h(Notice, { tone: "error" }, msg("personalModelCallsAreRestrictedYouCan", { v0: allowanceStatus(quota) })),
    report && h(Button, { className: "msr-breakdown", icon: "next", "aria-expanded": expanded, onClick: toggle }, expanded ? msg("hideUsageDetails") : msg("viewUsageDetails")),
    report && expanded && h("div", { className: "msr-pair" }, h(UsageBuckets, { title: msg("byModel"), entries: report.models }),
      h(UsageBuckets, { title: msg("byOrganization"), entries: report.organizations })));
}

function ResourceList({ category, snapshot, query, setQuery, open, refresh, changePreference }) {
  const { catalog, status, refreshing } = snapshot;
  const [filter, setFilter] = useState("all");
  const items = catalog.resources.filter(item => item.kind === category.id);
  const unavailable = catalog.unavailableKinds?.includes(category.id);
  const ordinary = ["skill", "mcp", "knowledge", "extensionResource"].includes(category.id);
  const controllable = items.filter(item => item.preference);
  const allowance = category.id === "model" && status === "ready" ? allowanceStatus(snapshot.usage?.quota) : null;
  const term = query.trim().toLocaleLowerCase();
  const results = items.filter(item => [item.name, item.key, item.description].some(value => value.toLocaleLowerCase().includes(term)) &&
    (filter === "all" || item.preference && item.preference.enabled === (filter === "on")));
  return h("section", { className: "msr-list-area", "aria-label": category.title },
    ordinary && h("div", { className: "msr-preference-explanation" }, h(ResourceIcon, { name: "info", size: 16 }),
      h("div", null, h("strong", null, msg("onlyAffectsStandardChatsInThisWorkspace")), h("p", null, msg("enabledOnFirstGrantChangesApplyAfter")))),
    h("div", { className: "msr-list-heading" }, h("div", null, h("h2", null, category.title),
      h("p", { className: "msr-muted" }, msg("providedByMothership", { v0: catalog.context.organizationName, v1: category.id === "model" ? msg("personalQuotaIsSharedAcrossOrganizations")
        : unavailable ? msg("verificationUnavailable") : ordinary ? msg("enabled2", { v0: controllable.filter(item => item.preference.enabled).length, v1: controllable.length }) : "" }))),
    h(Search, { label: msg("search", { v0: category.label }), value: query, onChange: setQuery, placeholder: msg("searchByNameKeyOrPurpose") })),
    ordinary && h("div", { className: "msr-filters", "aria-label": msg("standardChatAvailability") },
      ...[["all", msg("all")], ["on", msg("enabled")], ["off", msg("disabled")]].map(([value, text]) =>
        h(Button, { key: value, "aria-pressed": filter === value, onClick: () => setFilter(value) }, text)),
      h("span", { className: "msr-muted" }, msg("useInStandardChats"))),
    results.length > 0 ? h("div", { className: "msr-list" }, results.map(item => {
      const restrictionId = allowance ? `msr-model-allowance-${item.id}` : undefined;
      const closed = item.preference?.enabled === false;
      return h("article", { key: item.id, className: "msr-resource-row" },
        h("button", { className: "msr-resource", type: "button", disabled: status !== "ready",
        "aria-label": msg("viewDetailsFor", { v0: item.name }), "aria-describedby": restrictionId, onClick: event => open(item, event.currentTarget) },
        h("span", { className: "msr-resource-icon" }, h(ResourceIcon, { name: item.kind })),
        h("span", { className: "msr-resource-text" }, h("span", { className: "msr-resource-title" }, h("strong", null, item.name),
          item.kind !== "model" && h(Tag, null, `${item.kind === "knowledge" ? msg("pinnedTo") : ""}v${item.number}`), item.access === "agent"
            ? h(Tag, null, msg("pinnedAgentDependency")) : !item.current && h(Tag, null, msg("previousVersion"))),
          h("span", { className: "msr-description" }, item.description || (item.kind === "model" &&
            [[msg("toolCalls"), item.supportsTools], [msg("imageInput"), item.supportsImages]].filter(([, enabled]) => enabled).map(([name]) => msg("supports", { v0: name })).join(" · "))),
          h("span", { className: "msr-resource-meta" }, item.kind === "mcp" && Number.isFinite(item.toolCount)
            ? msg("publishedTools", { v0: quantity(item.toolCount) }) : item.kind === "agent" && Number.isFinite(item.skillCount) && Number.isFinite(item.mcpCount)
              ? msg("skillsMCP", { v0: quantity(item.skillCount), v1: quantity(item.mcpCount), v2: item.knowledgeCount ? msg("knowledgeBases2", { v0: quantity(item.knowledgeCount) }) : "", v3: item.extensionResourceCount ? msg("extensionResources2", { v0: quantity(item.extensionResourceCount) }) : "" })
              : item.kind === "extensionResource" ? item.extensionTitle
              : item.kind === "knowledge" ? msg("readOnlySearchAlwaysUsesCurrentDocuments")
              : `${item.key}${Number.isFinite(item.contextWindow) ? msg("context", { v0: compactQuantity(item.contextWindow) }) : ""}`)),
        !item.preference && h("span", { className: "msr-row-state", id: restrictionId }, h(Status, { tone: allowance ? "error" : status === "ready" ? "success" : "warning" },
          allowance || (status !== "ready" ? msg("statusUnknown") : item.kind === "model" ? msg("authorized") : item.current ? msg("currentRelease") : msg("pinnedPreviousVersion"))),
          allowance && h("span", { className: "msr-muted" }, msg("detailsStillAvailable")))),
        h("div", { className: "msr-resource-actions" }, item.preference &&
          h(ResourcePreference, { item, snapshot, compact: true, change: changePreference }),
          h(Button, { className: "msr-row-detail", icon: "next", "aria-label": msg("viewDetailsFor", { v0: item.name }), disabled: status !== "ready",
            onClick: event => open(item, event.currentTarget) })),
        closed && item.usedByAgents?.length > 0 && h("div", { className: "msr-agent-usage" }, msg("stillUsedByAgents"),
          ...item.usedByAgents.map(agent => h(Button, { key: agent.versionId, disabled: status !== "ready",
            onClick: event => open(agent, event.currentTarget) }, `${agent.name} · v${agent.number}`))));
    }))
      : h(Placeholder, { title: unavailable ? msg("couldNotLoad", { v0: category.label }) : term ? msg("noMatchingResources") : msg("noAccessibleResourcesInThisCategory"),
        message: unavailable ? msg("retryWhenReconnectedOtherResourcesAndPersonal") : term ? msg("tryADifferentNameKeyOrPurpose") : filter !== "all" ? msg("selectAllToSeeMore") : msg("yourOrganizationHasNotGrantedYouAccess"),
        action: term ? msg("clearSearch") : filter !== "all" ? msg("viewAll") : !refreshing && msg("retry"), onAction: term ? () => setQuery("") : filter !== "all" ? () => setFilter("all") : refresh }),
    h("div", { className: "msr-list-count" }, h("span", { "aria-live": "polite" }, unavailable ? msg("cannotVerifyThisCategoryRightNow") : msg("accessibleResources", { v0: term ? `${results.length} / ` : "", v1: items.length })),
      h("span", null, catalog.context.organizationName)));
}

function DetailFields({ fields }) {
  return h("dl", { className: "msr-fields" }, fields.map(([label, value]) => h("div", { key: label }, h("dt", null, label), h("dd", null, value))));
}

function ModelDetail({ model, quota }) {
  const capabilities = [[msg("toolCalls"), model.supportsTools], [msg("imageInput"), model.supportsImages]].filter(([, enabled]) => typeof enabled === "boolean");
  const allowance = allowanceStatus(quota);
  const notice = quota?.syncError ? msg("couldNotSyncModelQuotaTryAgain") : allowance;
  return h("section", { className: "msr-detail-section" }, h("h3", null, msg("overview")), h(DetailFields, { fields: [
    [msg("modelAlias"), model.alias], [msg("contextWindow"), `${quantity(model.contextWindow)} Tokens`],
    ...capabilities.map(([name, enabled]) => [name, enabled ? msg("supported") : msg("unsupported")]),
    ...[[msg("inputPrice"), model.inputCostPerMillion], [msg("outputPrice"), model.outputCostPerMillion]].filter(([, value]) => Number.isFinite(value))
      .map(([name, value]) => [name, msg("millionTokens", { v0: valueText(unitPrice, value) })]),
    [msg("callStatus"), allowance || msg("authorizedByOrganizationSubjectToPersonalQuota")],
  ] }), notice && h(Notice, null, notice));
}

function fileTree(files, query) {
  const root = { directories: new Map(), files: [] };
  const term = query.trim().toLocaleLowerCase();
  for (const file of files) {
    if (!file.path.toLocaleLowerCase().includes(term)) continue;
    const pieces = file.path.split("/");
    const name = pieces.pop();
    let branch = root;
    for (const directory of pieces) {
      if (!branch.directories.has(directory)) branch.directories.set(directory, { directories: new Map(), files: [] });
      branch = branch.directories.get(directory);
    }
    branch.files.push({ ...file, name });
  }
  return root;
}

function FileTree({ tree, selected, select }) {
  return h("ul", { className: "msr-tree" }, [
    ...Array.from(tree.directories, ([name, branch]) => h("li", { key: `dir:${name}` }, h("details", { open: true }, h("summary", null, name),
      h(FileTree, { tree: branch, selected, select })))),
    ...tree.files.map(file => h("li", { key: file.path }, h(Button, { "aria-pressed": selected === file.path, title: file.path,
      onClick: () => select(file.path), icon: "skill" }, h("span", null, file.name)))),
  ]);
}

const bytes = size => size < 1024 ? `${quantity(size)} B` : size < 1_048_576 ? `${(size / 1024).toFixed(1)} KiB` : `${(size / 1_048_576).toFixed(1)} MiB`;

function SkillDetail({ files, snapshot, select }) {
  const [query, setQuery] = useState("");
  const tree = fileTree(files, query);
  const { file, filePath, fileStatus } = snapshot;
  return h("section", { className: "msr-detail-section" }, h("h3", null, msg("filePreview")),
    files.length === 0 ? h("p", { className: "msr-muted" }, msg("thisVersionHasNoFiles")) : h("div", null,
      h(Search, { label: msg("searchFilePaths"), value: query, placeholder: msg("searchFilePaths"), onChange: setQuery }),
      tree.files.length || tree.directories.size ? h(FileTree, { tree, selected: filePath, select }) : h("p", { className: "msr-muted" }, msg("noMatchingFiles")),
      filePath && h("div", { className: "msr-file" }, h("p", { className: "msr-file-path" }, h("strong", null, filePath),
        file && h("span", { className: "msr-muted" }, bytes(file.size))),
      fileStatus === "loading" && h("p", { className: "msr-muted", role: "status" }, msg("loadingFile")),
      fileStatus === "error" && h(Placeholder, { title: msg("fileUnavailable"), message: resourceFailure(snapshot.fileFailure, "tryAgainLater"), action: msg("retryLoadingFile"), onAction: () => select(filePath) }),
      file && (file.text === null ? h(Notice, null, file.reason === "binary" ? msg("binaryFilesCannotBePreviewed") : msg("filesOver2MiBCannotBePreviewed"))
        : h("pre", { className: "msr-code", tabIndex: 0, "aria-label": msg("file", { v0: filePath }) }, file.text)))));
}

function McpDetail({ tools }) {
  return h("section", { className: "msr-detail-section" }, h("h3", null, msg("publishedTools2", { v0: tools.length })),
    h("p", { className: "msr-muted" }, msg("viewToolDefinitionsOnlyNoToolsWill")),
    tools.length === 0 ? h("p", { className: "msr-muted" }, msg("thisVersionHasNoPublishedTools")) : tools.map((tool, index) =>
      h("details", { className: "msr-tool", key: tool.name, open: index === 0 }, h("summary", null, tool.name),
        tool.description && h("p", null, tool.description), h("h4", null, msg("inputSchema")),
        h("pre", { className: "msr-code", tabIndex: 0, "aria-label": msg("inputSchemaFor", { v0: tool.name }) }, JSON.stringify(tool.inputSchema, null, 2)))));
}

function AgentDetail({ detail, catalog, openDependency }) {
  return h("div", null,
    h("section", { className: "msr-detail-section" }, h("h3", null, msg("pinnedDependencies")),
      h("p", { className: "msr-muted" }, msg("dependenciesUseThePublishedVersionsRegardlessOf")), detail.dependencies.length === 0
      ? h("p", { className: "msr-muted" }, msg("thisVersionHasNoPinnedDependencies")) : detail.dependencies.map(dep => {
        const resource = catalog.resources.find(item => item.id === dep.id && item.versions.some(version => version.versionId === dep.versionId));
        const available = !!resource;
        return h(Button, { className: "msr-dependency", key: `${dep.id}:${dep.versionId}`, icon: dep.kind, disabled: !available,
          onClick: () => openDependency(dep.id, dep.versionId) },
          h(Tag, { className: "msr-dependency-kind" }, kindLabel[dep.kind]),
          h("span", { className: "msr-dependency-name" }, dep.name, resource?.preference?.enabled === false &&
            h("span", { className: "msr-muted" }, msg("disabledInStandardChatsAvailableToThis"))),
          h(Tag, { className: "msr-dependency-version" }, `v${dep.number}`));
      })),
    h("section", { className: "msr-detail-section" }, h("h3", null, msg("agentInstructions")),
      h("pre", { className: "msr-code", tabIndex: 0, "aria-label": msg("agentInstructions") }, detail.instructions)));
}

function DetailDialog({ snapshot, viewer, launcher, fallback }) {
  const dialog = useRef(null);
  const heading = useRef(null);
  const content = useRef(null);
  const scrollPosition = useRef(null);
  const headingId = useId();
  const target = snapshot.stack.at(-1);
  const resource = target && snapshot.catalog?.resources.find(item => item.id === target.id);
  const version = resource?.versions.find(item => item.versionId === target.versionId);
  const previous = snapshot.stack.at(-2);
  const previousName = previous && snapshot.catalog.resources.find(item => item.id === previous.id)?.versions.find(item => item.versionId === previous.versionId)?.name;
  const open = !!version || snapshot.restoringDetail;

  useLayoutEffect(() => {
    const element = dialog.current;
    if (open && !element.open) element.showModal();
    if (!open && element.open) {
      element.close();
      const trigger = launcher.current;
      (trigger?.isConnected && !trigger.disabled ? trigger : fallback.current)?.focus({ preventScroll: true });
      launcher.current = null;
    }
  }, [open, launcher, fallback]);

  useLayoutEffect(() => {
    if (snapshot.restoringDetail && scrollPosition.current) scrollPosition.current.restore = true;
    if (!open) return;
    heading.current?.focus({ preventScroll: true });
    if (content.current) content.current.scrollTop = 0;
  }, [open, target?.id, previous?.id, snapshot.restoringDetail]);

  const detail = snapshot.detail;
  const bodyReady = !!detail && snapshot.fileStatus !== "loading";
  useLayoutEffect(() => {
    if (bodyReady && scrollPosition.current?.restore && scrollPosition.current.stack === snapshot.stack && content.current) {
      content.current.scrollTop = scrollPosition.current.top;
      scrollPosition.current.restore = false;
    }
  }, [snapshot.stack, bodyReady]);
  const selected = detail?.resource ?? (target?.versionId === resource?.versionId ? resource : null);
  const description = selected?.description;
  const bodies = {
    model: () => h(ModelDetail, { model: detail.model, quota: snapshot.usage?.quota }),
    skill: () => h(SkillDetail, { key: version.versionId, files: detail.files, snapshot, select: viewer.openFile }),
    mcp: () => h(McpDetail, { tools: detail.tools }),
    knowledge: () => h(KnowledgeDetail),
    extensionResource: () => h(ExtensionDetail, { key: version.versionId, snapshot, run: viewer.run }),
    agent: () => h(AgentDetail, { detail, catalog: snapshot.catalog, openDependency: viewer.openDependency }),
  };
  return h("dialog", { ref: dialog, className: "ms-dsh-resource-dialog", role: open ? "dialog" : undefined,
    "aria-modal": open || undefined, "aria-labelledby": open ? headingId : undefined,
    onCancel: event => { event.preventDefault(); viewer.close(); },
    onClick: event => {
      if (event.target !== event.currentTarget) return;
      const rect = event.currentTarget.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) viewer.close();
    } }, open && h("div", { className: "msr-dialog-frame" },
    h("div", { className: "msr-dialog-top" }, previousName ? h(Button, { icon: "back", onClick: viewer.back }, msg("backTo", { v0: previousName }))
      : h("span", { className: "msr-muted", id: version ? undefined : headingId }, msg("resourceDetails")),
    h(Button, { className: "msr-icon-button", icon: "close", "aria-label": msg("closeDetails"), onClick: viewer.close })),
    !version ? h(Placeholder, { title: msg("reloadingResource") }) :
    h("div", { className: "msr-dialog-content", ref: content, onScroll: event => {
      if (bodyReady) scrollPosition.current = { stack: snapshot.stack, top: event.currentTarget.scrollTop };
    } },
      h("div", { className: "msr-detail-heading" }, h("span", { className: "msr-resource-icon" }, h(ResourceIcon, { name: resource.kind, size: 22 })),
        h("div", null, h("h2", { id: headingId, tabIndex: -1, ref: heading }, version.name), h("p", { className: "msr-muted" },
          `${kindLabel[resource.kind]} · v${version.number} · ${version.current ? msg("currentRelease") : msg("previousVersion")}`))),
      description && h("p", { className: "msr-description" }, description),
      version.current && resource.preference && h(ResourcePreference, { item: resource, snapshot, change: viewer.setPreference }),
      snapshot.preferenceError && h(Notice, { tone: "error" }, resourceFailure(snapshot.preferenceFailure, snapshot.preferenceError)),
      snapshot.preferenceNotice && h("p", { className: "msr-muted", role: "status" }, msg(snapshot.preferenceNotice)),
      resource.versions.length > 1 && h("div", { className: "msr-version-controls" }, h("label", { className: "msr-version" },
          h("span", null, msg("viewVersion")), h("select", { value: version.versionId, onChange: event => viewer.openVersion(event.target.value) },
            resource.versions.map(item => h("option", { value: item.versionId, key: item.versionId }, `v${item.number} · ${item.current ? msg("currentRelease") : msg("previousVersion")}`)))),
        h("p", { className: "msr-preview-note" }, msg("switchingVersionsOnlyChangesThisPreviewIt"))),
      resource.kind !== "model" && h("section", { className: "msr-detail-section" }, h("h3", null, msg("overview")),
        h(DetailFields, { fields: [[msg("resourceKey"), resource.key], [msg("source"), `Mothership · ${snapshot.catalog.context.organizationName}`],
          [msg("viewVersion"), `v${version.number} · ${version.current ? msg("currentRelease") : msg("previousVersion")}`],
          [msg("scope"), ["skill", "mcp", "knowledge", "extensionResource"].includes(resource.kind) && !version.current ? msg("pinnedAgentDependency") : msg("organizationCatalog")]] })),
      snapshot.detailStatus === "loading" && h(Placeholder, { title: msg("loadingDetails") }),
      snapshot.detailStatus === "error" && h(Placeholder, { title: msg("detailsUnavailable"), message: resourceFailure(snapshot.detailFailure, "tryAgainLater"), action: msg("retryLoadingDetails"), onAction: viewer.retryDetail }),
      detail && bodies[detail.resource.kind](),
      resource.usedByAgents?.length > 0 && h("section", { className: "msr-detail-section" }, h("h3", null, msg("agentsUsingThisResource")),
        h("p", { className: "msr-muted" }, msg("theseAgentsUsePinnedSettingsRegardlessOf")),
        ...resource.usedByAgents.map(agent => h(Button, { key: agent.versionId, className: "msr-dependency", icon: "agent",
          disabled: snapshot.status !== "ready", onClick: () => viewer.openDependency(agent.id, agent.versionId) },
          h("span", { className: "msr-dependency-name" }, agent.name), h(Tag, { className: "msr-dependency-version" }, `v${agent.number}`)))),
      h("p", { className: "msr-detail-footer" }, h(ResourceIcon, { name: "shield", size: 14 }), msg("mothershipManagesResourceSettings")))));
}

/** Renders authorized resources, personal loading choices and usage within the native DSH main slot. */
export function ResourcePanel({ viewer, navigation, leave }) {
  useSyncExternalStore(subscribeLocale, displayLocale);
  const snapshot = useSyncExternalStore(viewer.subscribe, viewer.getSnapshot);
  const [categoryId, changeCategory] = useState(navigation.category);
  const [query, changeQuery] = useState(navigation.query);
  const [breakdown, changeBreakdown] = useState(navigation.breakdown);
  const scroll = useRef(null);
  const launcher = useRef(null);
  const fallback = useRef(null);
  const id = useId();
  const category = categories.find(item => item.id === categoryId);
  const { catalog, status, refreshing } = snapshot;

  useLayoutEffect(() => {
    viewer.setActive(true);
    return () => viewer.setActive(false);
  }, [viewer]);

  useLayoutEffect(() => {
    if (catalog && scroll.current) scroll.current.scrollTop = navigation.scroll;
  }, [!!catalog, navigation]);

  function setQuery(value) { navigation.query = value; changeQuery(value); }
  function selectCategory(value) {
    if (value === categoryId) return;
    navigation.category = value;
    changeCategory(value);
    setQuery("");
  }

  function open(item, button) {
    launcher.current = button;
    viewer.open(item.id, item.versionId);
  }

  return h("section", { className: "ms-dsh-resources", "aria-label": msg("resourcesUsage"), ref: scroll,
    onScroll: event => { if (catalog) navigation.scroll = event.currentTarget.scrollTop; } },
  h("header", { className: "msr-topbar" }, h("div", { className: "msr-crumb" },
    h("span", null, catalog?.context.organizationName || "Mothership"), h("span", { "aria-hidden": true }, "/"), h("span", null, msg("resourcesUsage"))),
    h(Button, { icon: "back", className: "msr-return", onClick: leave }, msg("backToChat"))),
  h("div", { className: "msr-page" },
    h("header", { className: "msr-top" }, h("div", null, h("p", { className: "msr-eyebrow" }, "MOTHERSHIP"),
      h("h1", { ref: fallback, tabIndex: -1 }, msg("resourcesUsage")),
      h("p", { className: "msr-intro" }, msg("viewEnterpriseResourcesAndChooseWhichTo"))),
    h("div", { className: "msr-refresh-controls" }, h("span", { className: "msr-muted", role: "status" }, refreshing ? msg("refreshing")
      : catalog ? msg("catalogUpdatedShanghaiTime", { v0: dateText(time, catalog.updatedAt) }) : ""), status !== "denied" &&
      h(Button, { icon: "refresh", className: "msr-refresh", "aria-label": msg("refreshResourcesAndUsage"), onClick: viewer.refresh, disabled: refreshing }))),
    status === "stale" && h(Notice, null, msg("cannotVerifyTheCatalogShowingTheLast"), failureDetails(snapshot.catalogFailure)),
    snapshot.notice === "revoked" && h(Notice, null, msg("thisVersionIsNoLongerAccessible")),
    snapshot.preferenceError && h(Notice, { tone: "error" }, resourceFailure(snapshot.preferenceFailure, snapshot.preferenceError)),
    snapshot.preferenceNotice && h("p", { className: "msr-preference-notice", role: "status" }, msg(snapshot.preferenceNotice)),
    status === "denied" ? h(Placeholder, { title: msg("workspaceAccessExpired"), message: msg("reconnectToTheWorkspace"),
      action: typeof window !== "undefined" && window.__MOTHERSHIP_WORKBENCH__?.consoleUrl ? msg("reconnect") : undefined,
      onAction: () => window.dispatchEvent(new Event(dshWorkbenchReconnectEvent)) })
      : status === "unavailable" ? h(Placeholder, { title: msg("openTheWorkspaceFromMothership"), message: resourceFailure(snapshot.catalogFailure, "resourcesAndPersonalUsageAreAvailableThrough") })
        : h("div", null, h(ResourceTabs, { category: categoryId, id, catalog, select: selectCategory }),
          h("div", { id: `${id}-content`, role: "tabpanel", "aria-labelledby": `${id}-${categoryId}`, "aria-busy": !catalog && status === "loading" },
            catalog ? h("div", null, categoryId === "model" && h(Usage, { snapshot, expanded: breakdown,
              toggle: () => { navigation.breakdown = !breakdown; changeBreakdown(!breakdown); }, retry: viewer.refreshUsage }),
            h(ResourceList, { key: category.id, category, snapshot, query, setQuery, open, refresh: viewer.refresh, changePreference: viewer.setPreference }))
              : status === "offline" ? h(Placeholder, { title: msg("resourcesAndUsageUnavailable"), message: resourceFailure(snapshot.catalogFailure, "returnWhenReconnected") })
                : h(Loading))),
  h("p", { className: "msr-page-foot" }, h(ResourceIcon, { name: "shield", size: 14 }),
    msg("mothershipManagesTheseResourcesViewPersonalConnections"))),
  h(DetailDialog, { snapshot, viewer, launcher, fallback }));
}
