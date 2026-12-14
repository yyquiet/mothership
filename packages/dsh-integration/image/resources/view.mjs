import { createElement as h, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { KnowledgeDetail, ResourcePreference } from "./preferences.mjs";
import { dshWorkbenchReconnectEvent } from "../../contracts.ts";

const categories = [
  { id: "model", label: "模型与用量", title: "可用模型" },
  { id: "skill", label: "Skills", title: "可访问的 Skills" },
  { id: "mcp", label: "MCP", title: "可访问的 MCP" },
  { id: "knowledge", label: "知识库", title: "可访问的知识库" },
  { id: "extensionResource", label: "扩展资源", title: "可使用的扩展资源" },
  { id: "agent", label: "Agents", title: "可访问的 Agents" },
];
const kindLabel = { model: "模型", skill: "Skill", mcp: "MCP", knowledge: "知识库", extensionResource: "扩展资源", agent: "Agent" };
const currency = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const unitPrice = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY", maximumFractionDigits: 8 });
const count = new Intl.NumberFormat("zh-CN");
const timeZone = "Asia/Shanghai";
const date = new Intl.DateTimeFormat("zh-CN", { timeZone, month: "numeric", day: "numeric" });
const time = new Intl.DateTimeFormat("zh-CN", { timeZone, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const valueText = (formatter, value) => Number.isFinite(value) ? formatter.format(value) : "—";
const dateText = (formatter, iso) => valueText(formatter, Date.parse(iso));
const money = value => valueText(currency, value);
const quantity = value => valueText(count, value);
const compactQuantity = value => value >= 1_000_000 ? `${Number((value / 1_000_000).toFixed(2))}M`
  : value >= 1_000 ? `${Number((value / 1_000).toFixed(2))}K` : quantity(value);
const periodicRange = ({ start, end }) => `${dateText(date, start)} – ${valueText(date, Date.parse(end) - 1)}`;

const icons = {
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

function ExtensionDetail({ snapshot, run }) {
  const { detail, result, runStatus } = snapshot;
  const pending = runStatus === "loading";
  return h("section", { className: "msr-detail-section" }, h("h3", null, detail.resource.extensionTitle),
    detail.version.current ? h("form", { className: "msr-extension-form", onSubmit: event => {
      event.preventDefault();
      run(Object.fromEntries(new FormData(event.currentTarget)));
    } }, Object.entries(detail.extensionInputs).map(([name, label]) =>
      h("label", { key: name }, label, h("input", { name, required: true, maxLength: 2048, readOnly: pending }))),
    h(Button, { type: "submit", disabled: pending }, pending ? "正在执行…" : "运行"),
    runStatus === "error" && h(Notice, { tone: "error" }, "无法执行，请核对输入和资源授权。"),
    runStatus === "ready" && h("pre", { className: "msr-code", role: "status" }, result))
      : h("p", { className: "msr-muted" }, "该历史版本仅供固定此版本的 Agent 使用。"));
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
  return h("strong", null, currency.formatToParts(value).map((part, index) => part.type === "currency"
    ? h("span", { className: "msr-currency-symbol", key: index }, part.value) : part.value));
}

function Notice({ children, tone = "warning" }) {
  return h("div", { className: "msr-notice", "data-tone": tone, role: "status" }, children);
}

function Placeholder({ title, message, action, onAction }) {
  return h("div", { className: "msr-placeholder" }, h("strong", null, title), message && h("p", null, message),
    action && h(Button, { onClick: onAction }, action));
}

function Loading() {
  return h("div", { className: "msr-loading", role: "status", "aria-label": "正在加载资源与用量" },
    h("div", { className: "msr-pair", "aria-hidden": true }, h("div", { className: "msr-skeleton msr-skeleton-card" }),
      h("div", { className: "msr-skeleton msr-skeleton-card" })),
    h("div", { className: "msr-skeleton msr-skeleton-line", "aria-hidden": true }),
    h("div", { className: "msr-skeleton msr-skeleton-card", "aria-hidden": true }),
    h("p", { className: "msr-muted" }, "正在读取你的资源与用量…"));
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

  return h("div", { className: "msr-tabs", role: "tablist", "aria-label": "资源分类", onKeyDown: handleKey }, categories.map(tab => {
    const selected = tab.id === category;
    return h(Button, { key: tab.id, id: `${id}-${tab.id}`, role: "tab", "aria-selected": selected, tabIndex: selected ? 0 : -1,
      "aria-controls": `${id}-content`, onClick: () => select(tab.id) }, h("span", null, tab.label), catalog &&
      h("span", { className: "msr-counter" }, catalog.unavailableKinds?.includes(tab.id) ? "—" : catalog.resources.filter(item => item.kind === tab.id).length));
  }));
}

function allowanceStatus(quota) {
  if (!quota) return null;
  if (quota.syncError) return "同步失败";
  if (quota.paused) return "访问已暂停";
  if (quota.budget <= 0) return quota.configuredBudget === null ? "预算未配置" : "禁止调用";
  return quota.remaining <= 0 ? "额度耗尽" : null;
}

function BudgetCard({ quota, error, loading, retry }) {
  const allowance = allowanceStatus(quota);
  const amount = quota && h("div", { className: "msr-amount" }, h(Money, { value: quota.remaining }), h("span", null, "剩余额度"));
  return h("section", { className: "msr-card msr-budget-card", "aria-label": "个人模型额度" },
    h("div", { className: "msr-card-header" }, h("h2", null, "个人模型额度"), quota &&
      h(Status, { tone: allowance ? "error" : "success" }, allowance || "正常")),
    h("p", { className: "msr-muted" }, "本人 · 所有组织共享 · 人民币"),
    quota ? h("div", null, amount, h("div", { className: "msr-metrics" },
      h("span", null, "额度已用 ", h("strong", null, money(quota.used))),
      h("span", null, "月预算 ", h("strong", null, money(quota.budget)))),
      quota.budget > 0 && h("progress", { "aria-label": "本月预算使用进度", value: Math.max(0, Math.min(1, quota.used / quota.budget)), max: 1 }),
      h("p", { className: "msr-muted" }, `下次重置 ${dateText(time, quota.nextResetAt)}（上海时间）`),
      quota.resetCount > 0 && h("p", { className: "msr-muted" }, `本周期已重置 ${quantity(quota.resetCount)} 次，实际消费保留。`),
      quota.syncError && h(Notice, { tone: "error" }, "模型额度同步失败，请稍后重试。"))
      : h(Placeholder, { title: loading ? "正在读取额度…" : "额度暂时不可用", message: error && "请稍后重试。",
        action: loading || !retry ? null : "重试额度", onAction: retry }));
}

function UsageCard({ report, period, error, loading, retry }) {
  const totals = report?.totals;
  const hasSettled = totals && (totals.pending === 0 || totals.pending < totals.requests);
  return h("section", { className: "msr-card", "aria-label": "本周期实际用量" },
    h("div", { className: "msr-card-header" }, h("h2", null, "本周期实际用量"), period &&
      h("span", { className: "msr-muted" }, periodicRange(period))),
    h("p", { className: "msr-muted" }, "本人 · 跨组织 · 上海时间", report && ` · 更新于 ${dateText(time, report.updatedAt)}`),
    report ? h("div", null,
      h("div", { className: "msr-amount" }, hasSettled ? h(Money, { value: totals.spend }) : h("strong", null, "—"), h("span", null, "已结算消费")),
      h("dl", { className: "msr-usage-metrics" }, [
        ["输入 Tokens", hasSettled ? compactQuantity(totals.inputTokens) : "—"],
        ["输出 Tokens", hasSettled ? compactQuantity(totals.outputTokens) : "—"],
        ["请求数", quantity(totals.requests)],
      ].map(([label, value]) => h("div", { key: label }, h("dt", null, label), h("dd", null, value)))),
      totals.pending > 0 && h("p", { className: "msr-pending-note", role: "status" }, h(ResourceIcon, { name: "info", size: 14 }),
        `${quantity(totals.pending)} 次请求待结算，费用与 Tokens 尚未计入。`))
      : h(Placeholder, { title: loading ? "正在读取用量…" : "用量暂时不可用", message: error && "请稍后重试。",
        action: loading || !retry ? null : "重试用量", onAction: retry }));
}

function UsageBuckets({ title, entries }) {
  return h("section", { className: "msr-buckets" }, h("h3", null, title), entries.length === 0
    ? h("p", { className: "msr-muted" }, "本周期暂无记录")
    : h("table", null, h("thead", null, h("tr", null, ["名称 / Tokens", "请求", "已结算"].map(label => h("th", { key: label, scope: "col" }, label)))),
      h("tbody", null, entries.map(item => {
        const hasSettled = item.pending === 0 || item.pending < item.requests;
        return h("tr", { key: item.id }, h("td", null, h("strong", null, item.name), h("span", { className: "msr-muted" },
          hasSettled ? `输入 ${compactQuantity(item.inputTokens)} · 输出 ${compactQuantity(item.outputTokens)}` : "待结算")),
        h("td", null, quantity(item.requests), item.pending > 0 && h("span", { className: "msr-muted" }, `${quantity(item.pending)} 待结算`)),
        h("td", null, hasSettled ? money(item.spend) : "—"));
      }))));
}

function Usage({ snapshot, expanded, toggle, retry }) {
  const { quota, report, period, errors } = snapshot.usage ?? {};
  const loading = snapshot.usageStatus === "idle" || snapshot.usageStatus === "loading";
  const retryUsage = snapshot.status === "ready" ? retry : null;
  return h("section", { className: "msr-usage", "aria-label": "个人额度与用量" },
    h("div", { className: "msr-pair" }, h(BudgetCard, { quota, error: errors?.quota || snapshot.usageStatus === "error", loading, retry: retryUsage }),
      h(UsageCard, { report, period, error: errors?.report || snapshot.usageStatus === "error", loading, retry: retryUsage })),
    allowanceStatus(quota) && h(Notice, { tone: "error" }, `个人模型调用受限：${allowanceStatus(quota)}。下方仍展示已授权的模型，其他资源可继续查看。`),
    report && h(Button, { className: "msr-breakdown", icon: "next", "aria-expanded": expanded, onClick: toggle }, expanded ? "收起用量明细" : "查看用量明细"),
    report && expanded && h("div", { className: "msr-pair" }, h(UsageBuckets, { title: "按模型统计", entries: report.models }),
      h(UsageBuckets, { title: "按组织统计", entries: report.organizations })));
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
      h("div", null, h("strong", null, "仅影响当前工作台的普通对话"), h("p", null, "首次授权默认开启。更改在下次同步成功后生效，不影响其他工作台或定制 Agent。"))),
    h("div", { className: "msr-list-heading" }, h("div", null, h("h2", null, category.title),
      h("p", { className: "msr-muted" }, `${catalog.context.organizationName} · Mothership 提供${category.id === "model" ? "；个人额度跨组织共享"
        : unavailable ? " · 暂时无法复核" : ordinary ? ` · 已开启 ${controllable.filter(item => item.preference.enabled).length} / ${controllable.length}` : ""}`)),
    h(Search, { label: `搜索${category.label}`, value: query, onChange: setQuery, placeholder: "搜索名称、标识或用途" })),
    ordinary && h("div", { className: "msr-filters", "aria-label": "普通对话启用状态" },
      ...[["all", "全部"], ["on", "已开启"], ["off", "已关闭"]].map(([value, text]) =>
        h(Button, { key: value, "aria-pressed": filter === value, onClick: () => setFilter(value) }, text)),
      h("span", { className: "msr-muted" }, "普通对话启用")),
    results.length > 0 ? h("div", { className: "msr-list" }, results.map(item => {
      const restrictionId = allowance ? `msr-model-allowance-${item.id}` : undefined;
      const closed = item.preference?.enabled === false;
      return h("article", { key: item.id, className: "msr-resource-row" },
        h("button", { className: "msr-resource", type: "button", disabled: status !== "ready",
        "aria-label": `查看${item.name}详情`, "aria-describedby": restrictionId, onClick: event => open(item, event.currentTarget) },
        h("span", { className: "msr-resource-icon" }, h(ResourceIcon, { name: item.kind })),
        h("span", { className: "msr-resource-text" }, h("span", { className: "msr-resource-title" }, h("strong", null, item.name),
          item.kind !== "model" && h(Tag, null, `${item.kind === "knowledge" ? "绑定 " : ""}v${item.number}`), item.access === "agent"
            ? h(Tag, null, "Agent 固定依赖") : !item.current && h(Tag, null, "历史版本")),
          h("span", { className: "msr-description" }, item.description || (item.kind === "model" &&
            [["工具调用", item.supportsTools], ["图片输入", item.supportsImages]].filter(([, enabled]) => enabled).map(([name]) => `支持${name}`).join(" · "))),
          h("span", { className: "msr-resource-meta" }, item.kind === "mcp" && Number.isFinite(item.toolCount)
            ? `${quantity(item.toolCount)} 个已发布工具` : item.kind === "agent" && Number.isFinite(item.skillCount) && Number.isFinite(item.mcpCount)
              ? `${quantity(item.skillCount)} 个 Skill · ${quantity(item.mcpCount)} 个 MCP${item.knowledgeCount ? ` · ${quantity(item.knowledgeCount)} 个知识库` : ""}${item.extensionResourceCount ? ` · ${quantity(item.extensionResourceCount)} 个扩展资源` : ""}`
              : item.kind === "extensionResource" ? item.extensionTitle
              : item.kind === "knowledge" ? "只读检索 · 资料随知识库更新"
              : `${item.key}${Number.isFinite(item.contextWindow) ? ` · ${compactQuantity(item.contextWindow)} 上下文` : ""}`)),
        !item.preference && h("span", { className: "msr-row-state", id: restrictionId }, h(Status, { tone: allowance ? "error" : status === "ready" ? "success" : "warning" },
          allowance || (status !== "ready" ? "状态未知" : item.kind === "model" ? "已授权" : item.current ? "当前发布" : "固定历史版本")),
          allowance && h("span", { className: "msr-muted" }, "仍可查看详情"))),
        h("div", { className: "msr-resource-actions" }, item.preference &&
          h(ResourcePreference, { item, snapshot, compact: true, change: changePreference }),
          h(Button, { className: "msr-row-detail", icon: "next", "aria-label": `查看${item.name}详情`, disabled: status !== "ready",
            onClick: event => open(item, event.currentTarget) })),
        closed && item.usedByAgents?.length > 0 && h("div", { className: "msr-agent-usage" }, "仍供 Agent 使用：",
          ...item.usedByAgents.map(agent => h(Button, { key: agent.versionId, disabled: status !== "ready",
            onClick: event => open(agent, event.currentTarget) }, `${agent.name} · v${agent.number}`))));
    }))
      : h(Placeholder, { title: unavailable ? `暂时无法读取${category.label}` : term ? "没有匹配的资源" : "此分类暂无可访问资源",
        message: unavailable ? "连接恢复后可重试，其他资源和个人用量可继续查看。" : term ? "尝试其他名称、标识或用途。" : filter !== "all" ? "可以切换到全部查看。" : "当前组织尚未向你开放此类资源。",
        action: term ? "清空搜索" : filter !== "all" ? "查看全部" : !refreshing && "重试", onAction: term ? () => setQuery("") : filter !== "all" ? () => setFilter("all") : refresh }),
    h("div", { className: "msr-list-count" }, h("span", { "aria-live": "polite" }, unavailable ? "此分类暂时无法复核" : `${term ? `${results.length} / ` : ""}${items.length} 个可访问资源`),
      h("span", null, catalog.context.organizationName)));
}

function DetailFields({ fields }) {
  return h("dl", { className: "msr-fields" }, fields.map(([label, value]) => h("div", { key: label }, h("dt", null, label), h("dd", null, value))));
}

function ModelDetail({ model, quota }) {
  const capabilities = [["工具调用", model.supportsTools], ["图片输入", model.supportsImages]].filter(([, enabled]) => typeof enabled === "boolean");
  const allowance = allowanceStatus(quota);
  const notice = quota?.syncError ? "模型额度同步失败，请稍后重试。" : allowance;
  return h("section", { className: "msr-detail-section" }, h("h3", null, "基本信息"), h(DetailFields, { fields: [
    ["调用别名", model.alias], ["上下文窗口", `${quantity(model.contextWindow)} Tokens`],
    ...capabilities.map(([name, enabled]) => [name, enabled ? "支持" : "不支持"]),
    ...[["输入价格", model.inputCostPerMillion], ["输出价格", model.outputCostPerMillion]].filter(([, value]) => Number.isFinite(value))
      .map(([name, value]) => [name, `${valueText(unitPrice, value)} / 百万 Tokens`]),
    ["调用状态", allowance || "组织已授权；受个人额度限制"],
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
  return h("section", { className: "msr-detail-section" }, h("h3", null, "文件预览"),
    files.length === 0 ? h("p", { className: "msr-muted" }, "此版本没有文件。") : h("div", null,
      h(Search, { label: "搜索文件路径", value: query, placeholder: "搜索文件路径", onChange: setQuery }),
      tree.files.length || tree.directories.size ? h(FileTree, { tree, selected: filePath, select }) : h("p", { className: "msr-muted" }, "没有匹配的文件"),
      filePath && h("div", { className: "msr-file" }, h("p", { className: "msr-file-path" }, h("strong", null, filePath),
        file && h("span", { className: "msr-muted" }, bytes(file.size))),
      fileStatus === "loading" && h("p", { className: "msr-muted", role: "status" }, "正在读取文件…"),
      fileStatus === "error" && h(Placeholder, { title: "文件暂时无法读取", action: "重试文件", onAction: () => select(filePath) }),
      file && (file.text === null ? h(Notice, null, file.reason === "binary" ? "二进制文件无法预览。" : "文件超过 2 MiB，无法预览。")
        : h("pre", { className: "msr-code", tabIndex: 0, "aria-label": `文件 ${filePath}` }, file.text)))));
}

function McpDetail({ tools }) {
  return h("section", { className: "msr-detail-section" }, h("h3", null, `已发布工具 · ${tools.length}`),
    h("p", { className: "msr-muted" }, "仅查看工具定义，不执行调用。"),
    tools.length === 0 ? h("p", { className: "msr-muted" }, "此版本没有已发布工具。") : tools.map((tool, index) =>
      h("details", { className: "msr-tool", key: tool.name, open: index === 0 }, h("summary", null, tool.name),
        tool.description && h("p", null, tool.description), h("h4", null, "输入 Schema"),
        h("pre", { className: "msr-code", tabIndex: 0, "aria-label": `${tool.name} 输入 Schema` }, JSON.stringify(tool.inputSchema, null, 2)))));
}

function AgentDetail({ detail, catalog, openDependency }) {
  return h("div", null,
    h("section", { className: "msr-detail-section" }, h("h3", null, "固定资源依赖"),
      h("p", { className: "msr-muted" }, "依赖使用发布时的版本，不受普通对话开关影响。模型沿用原生会话选择。"), detail.dependencies.length === 0
      ? h("p", { className: "msr-muted" }, "此版本没有固定资源依赖。") : detail.dependencies.map(dep => {
        const resource = catalog.resources.find(item => item.id === dep.id && item.versions.some(version => version.versionId === dep.versionId));
        const available = !!resource;
        return h(Button, { className: "msr-dependency", key: `${dep.id}:${dep.versionId}`, icon: dep.kind, disabled: !available,
          onClick: () => openDependency(dep.id, dep.versionId) },
          h(Tag, { className: "msr-dependency-kind" }, kindLabel[dep.kind]),
          h("span", { className: "msr-dependency-name" }, dep.name, resource?.preference?.enabled === false &&
            h("span", { className: "msr-muted" }, "普通对话已关闭 · 此 Agent 仍可用")),
          h(Tag, { className: "msr-dependency-version" }, `v${dep.number}`));
      })),
    h("section", { className: "msr-detail-section" }, h("h3", null, "Agent 指令"),
      h("pre", { className: "msr-code", tabIndex: 0, "aria-label": "Agent 指令" }, detail.instructions)));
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
    h("div", { className: "msr-dialog-top" }, previousName ? h(Button, { icon: "back", onClick: viewer.back }, `返回 ${previousName}`)
      : h("span", { className: "msr-muted", id: version ? undefined : headingId }, "资源详情"),
    h(Button, { className: "msr-icon-button", icon: "close", "aria-label": "关闭详情", onClick: viewer.close })),
    !version ? h(Placeholder, { title: "正在重新读取资源…" }) :
    h("div", { className: "msr-dialog-content", ref: content, onScroll: event => {
      if (bodyReady) scrollPosition.current = { stack: snapshot.stack, top: event.currentTarget.scrollTop };
    } },
      h("div", { className: "msr-detail-heading" }, h("span", { className: "msr-resource-icon" }, h(ResourceIcon, { name: resource.kind, size: 22 })),
        h("div", null, h("h2", { id: headingId, tabIndex: -1, ref: heading }, version.name), h("p", { className: "msr-muted" },
          `${kindLabel[resource.kind]} · v${version.number} · ${version.current ? "当前发布" : "历史版本"}`))),
      description && h("p", { className: "msr-description" }, description),
      version.current && resource.preference && h(ResourcePreference, { item: resource, snapshot, change: viewer.setPreference }),
      snapshot.preferenceError && h(Notice, { tone: "error" }, snapshot.preferenceError),
      snapshot.preferenceNotice && h("p", { className: "msr-muted", role: "status" }, snapshot.preferenceNotice),
      resource.versions.length > 1 && h("div", { className: "msr-version-controls" }, h("label", { className: "msr-version" },
          h("span", null, "查看版本"), h("select", { value: version.versionId, onChange: event => viewer.openVersion(event.target.value) },
            resource.versions.map(item => h("option", { value: item.versionId, key: item.versionId }, `v${item.number} · ${item.current ? "当前发布" : "历史版本"}`)))),
        h("p", { className: "msr-preview-note" }, "切换这里只改变预览，不更新会话或安装资源。")),
      resource.kind !== "model" && h("section", { className: "msr-detail-section" }, h("h3", null, "基本信息"),
        h(DetailFields, { fields: [["资源标识", resource.key], ["资源来源", `Mothership · ${snapshot.catalog.context.organizationName}`],
          ["查看版本", `v${version.number} · ${version.current ? "当前发布" : "历史版本"}`],
          ["使用范围", ["skill", "mcp", "knowledge", "extensionResource"].includes(resource.kind) && !version.current ? "Agent 固定依赖" : "组织授权目录"]] })),
      snapshot.detailStatus === "loading" && h(Placeholder, { title: "正在读取详情…" }),
      snapshot.detailStatus === "error" && h(Placeholder, { title: "详情暂时无法读取", action: "重试详情", onAction: viewer.retryDetail }),
      detail && bodies[detail.resource.kind](),
      resource.usedByAgents?.length > 0 && h("section", { className: "msr-detail-section" }, h("h3", null, "使用此资源的 Agent"),
        h("p", { className: "msr-muted" }, "这些 Agent 按固定配置加载，不受普通对话开关影响。"),
        ...resource.usedByAgents.map(agent => h(Button, { key: agent.versionId, className: "msr-dependency", icon: "agent",
          disabled: snapshot.status !== "ready", onClick: () => viewer.openDependency(agent.id, agent.versionId) },
          h("span", { className: "msr-dependency-name" }, agent.name), h(Tag, { className: "msr-dependency-version" }, `v${agent.number}`)))),
      h("p", { className: "msr-detail-footer" }, h(ResourceIcon, { name: "shield", size: 14 }), "资源配置由 Mothership 管理。"))));
}

/** Renders authorized resources, personal loading choices and usage within the native DSH main slot. */
export function ResourcePanel({ viewer, navigation, leave }) {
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

  return h("section", { className: "ms-dsh-resources", "aria-label": "资源与用量", ref: scroll,
    onScroll: event => { if (catalog) navigation.scroll = event.currentTarget.scrollTop; } },
  h("header", { className: "msr-topbar" }, h("div", { className: "msr-crumb" },
    h("span", null, catalog?.context.organizationName || "Mothership"), h("span", { "aria-hidden": true }, "/"), h("span", null, "资源与用量")),
    h(Button, { icon: "back", className: "msr-return", onClick: leave }, "返回会话")),
  h("div", { className: "msr-page" },
    h("header", { className: "msr-top" }, h("div", null, h("p", { className: "msr-eyebrow" }, "MOTHERSHIP"),
      h("h1", { ref: fallback, tabIndex: -1 }, "资源与用量"),
      h("p", { className: "msr-intro" }, "查看企业资源，选择普通对话中启用的能力。")),
    h("div", { className: "msr-refresh-controls" }, h("span", { className: "msr-muted", role: "status" }, refreshing ? "正在刷新…"
      : catalog ? `目录更新于 ${dateText(time, catalog.updatedAt)}（上海时间）` : ""), status !== "denied" &&
      h(Button, { icon: "refresh", className: "msr-refresh", "aria-label": "刷新资源与用量", onClick: viewer.refresh, disabled: refreshing }))),
    status === "stale" && h(Notice, null, "暂时无法复核目录，以下为上次结果。复核成功后可查看详情。"),
    snapshot.notice === "revoked" && h(Notice, null, "此资源版本已不可访问。"),
    snapshot.preferenceError && h(Notice, { tone: "error" }, snapshot.preferenceError),
    snapshot.preferenceNotice && h("p", { className: "msr-preference-notice", role: "status" }, snapshot.preferenceNotice),
    status === "denied" ? h(Placeholder, { title: "工作台访问已失效", message: "请重新连接工作台。",
      action: typeof window !== "undefined" && window.__MOTHERSHIP_APPEARANCE__?.consoleUrl ? "重新连接" : undefined,
      onAction: () => window.dispatchEvent(new Event(dshWorkbenchReconnectEvent)) })
      : status === "unavailable" ? h(Placeholder, { title: "请从 Mothership 进入工作台", message: "资源和个人用量通过 Mothership 工作台提供。" })
        : h("div", null, h(ResourceTabs, { category: categoryId, id, catalog, select: selectCategory }),
          h("div", { id: `${id}-content`, role: "tabpanel", "aria-labelledby": `${id}-${categoryId}`, "aria-busy": !catalog && status === "loading" },
            catalog ? h("div", null, categoryId === "model" && h(Usage, { snapshot, expanded: breakdown,
              toggle: () => { navigation.breakdown = !breakdown; changeBreakdown(!breakdown); }, retry: viewer.refreshUsage }),
            h(ResourceList, { key: category.id, category, snapshot, query, setQuery, open, refresh: viewer.refresh, changePreference: viewer.setPreference }))
              : status === "offline" ? h(Placeholder, { title: "暂时无法读取资源与用量", message: "连接恢复后可继续查看。" })
                : h(Loading))),
  h("p", { className: "msr-page-foot" }, h(ResourceIcon, { name: "shield", size: 14 }),
    "资源由 Mothership 管理；个人接入的资源请在 DSH 原生设置中查看。")),
  h(DetailDialog, { snapshot, viewer, launcher, fallback }));
}
