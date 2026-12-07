import { createElement as h } from "react";
import { Button } from "../view.mjs";
import { AuthorTag } from "./author-steps.mjs";
import { authorSourceCheckState, authorSourceIsChecked, selectedAuthorComponents } from "./author-presentation.mjs";

/** Shows source and complete-context checks separately; interruption never becomes a successful check. */
export function AuthorCheckResults({ mode, sources, selection, existing, issues, busy, chosen, recheck }) {
  const ids = mode === "compose" ? Object.keys(selection) : existing ? [existing] : [];
  if (!ids.length && !issues.length) return null;
  const bundleIssue = issues.some(row => row.scope === "bundle");
  const entries = mode === "compose" ? selectedAuthorComponents(selection, sources) : (chosen?.components?.items ?? []).map(row => ({ ...row, projectId: existing }));
  const rows = entries.length ? entries : ids.map(projectId => ({ projectId }));
  return h("section", { className: "mp-author-checks", "aria-label": "投稿检查结果" },
    h("div", { className: "mp-section-heading" }, h("h3", null, "检查结果"), h(Button, { link: true, disabled: busy || !ids.length, onClick: recheck }, "重新检查全部")),
    h("h4", null, "组件检查"), h("div", { className: "mp-check-results" }, ...rows.map(row => {
      const id = row.projectId, source = sources[id] ?? (mode === "existing" && chosen ? chosen : undefined), state = authorSourceCheckState({ source: row.missing ? null : source, issue: issues.find(issue => issue.projectId === id), busy, checked: authorSourceIsChecked(chosen, id, row.id ? [row.id] : []) });
      return h("article", { key: JSON.stringify([id, row.id]), className: "mp-check-result" }, h("div", null, h("strong", null, row.name ?? source?.name ?? source?.packageName ?? id), h("p", { className: "mp-mono" }, (row.packageName ?? source?.packageName ?? id) + ((row.packageVersion ?? source?.packageVersion) ? " · v" + (row.packageVersion ?? source.packageVersion) : "")), h("p", null, id)), h(AuthorTag, { kind: state.kind }, state.label));
    })), h("h4", null, "Bundle 组合检查"), h("div", { className: "mp-check-result" }, h("div", null, h("strong", null, chosen ? chosen.packageName + " · v" + chosen.packageVersion : "完整 Bundle"), h("p", null, chosen ? "已在完整组合上下文中通过分发检查，仍需平台复检与人工审核。" : bundleIssue ? "在当前组合中未通过，请核对下方诊断及相关来源。" : busy ? "正在检查完整包及组件间的加载关系。" : "基础检查通过后，仍需检查完整包的加载关系与依赖覆盖。")), h(AuthorTag, { kind: chosen ? "success" : bundleIssue ? "error" : "warning" }, chosen ? "通过" : bundleIssue ? "未通过" : busy ? "检查中" : "待检查")),
    !!issues.length && h("p", { className: "mp-help" }, "当前仅显示已定位的问题，修复后可能继续发现其他问题；未完成项不代表通过。"));
}
