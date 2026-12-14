import { createElement as h } from "react";

/** Personal ordinary-preset selection, separate from platform policy and Agent dependency loading. */
export function ResourcePreference({ item, snapshot, change, compact = false }) {
  if (!item.preference) return null;
  const pending = snapshot.preferencePending === item.id;
  const disabled = snapshot.status !== "ready" || !!snapshot.preferencePending;
  const enabled = item.preference.enabled;
  const control = h("button", { type: "button", role: "switch", className: "msr-switch", "aria-checked": enabled,
    "aria-label": `在普通对话中${enabled ? "关闭" : "开启"}${item.name}`, disabled, "aria-busy": pending || undefined,
    onClick: () => change(item.id, !enabled) }, h("span", { "aria-hidden": true }));
  if (compact) return h("div", { className: "msr-preference-compact" },
    h("span", { className: "msr-preference-state", "data-enabled": enabled }, pending ? "保存中…" : enabled ? "已开启" : "普通对话已关闭"), control);
  return h("section", { className: "msr-preference-card", "aria-label": "普通对话资源偏好" },
    h("div", null, h("h3", null, "普通对话启用"), h("p", { className: "msr-muted" },
      "开关仅影响当前工作台的普通对话。定制 Agent 继续按管理员配置使用。")), control);
}

/** A knowledge binding exposes read-only retrieval capabilities, never upstream administration data. */
export function KnowledgeDetail() {
  return h("section", { className: "msr-detail-section" }, h("h3", null, "知识库能力"),
    h("ul", { className: "msr-knowledge-capabilities" }, ["查看当前知识库信息", "语义检索知识", "列出可访问资料", "读取资料正文与来源"]
      .map(label => h("li", { key: label }, label))),
    h("p", { className: "msr-muted" }, "仅供检索与阅读，资料维护由管理员完成。绑定版本不冻结资料，始终读取知识库当前内容。"));
}
