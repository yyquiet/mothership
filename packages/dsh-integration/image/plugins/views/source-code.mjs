import { createElement as h } from "react";
import { pluginSourceNotices, sourceDirectoryLabel, sourceRepository } from "@mothership/plugins/source-code";
import { Button, pluginDate } from "../view.mjs";

/** Compact source states share the same independent semantics as the frozen detail. */
export function SourceCodeBadges({ source }) {
  return source ? h("span", { className: "mp-source-code-badges" }, ...pluginSourceNotices(source).map(row =>
    h("span", { key: row.state, className: "mp-tag mp-tag-" + row.kind, title: row.detail }, row.label)))
    : h("span", { className: "mp-tag mp-tag-default" }, "Git 信息待检查");
}

/** Author-only provenance remains separate from distribution results and cannot disable submission. */
export function SourceCodePanel({ sources = [], refreshing, refresh, frozen = false, error }) {
  return h("section", { className: "mp-source-code", "aria-label": "源码与 Git 信息" },
    h("div", { className: "mp-section-heading" }, h("div", null, h("h3", null, "源码与 Git 信息"),
      h("p", { className: "mp-help" }, frozen ? "投稿时记录 · 不查询远端当前状态" : "自动识别，随本次投稿保存。Git 状态仅提醒，不影响投稿。")),
    refresh && h(Button, { disabled: refreshing, onClick: refresh }, refreshing ? "正在读取 Git…" : "重新检查 Git")),
    error && h("p", { className: "mp-help", role: "status" }, "Git 信息未能读取，可重试或直接继续投稿。"),
    !sources.length && h("p", { className: "mp-help" }, refreshing ? "正在读取；无需等待 Git 检查即可继续。" : "尚未记录源码信息，不影响投稿。"),
    ...sources.map(source => {
      const repository = sourceRepository(source.repository), notices = pluginSourceNotices(source);
      const fields = [["源码仓库", repository ? /^https?:/.test(repository)
        ? h("a", { href: repository, target: "_blank", rel: "noreferrer" }, repository, " ↗") : repository : "未识别"],
        ["项目目录", sourceDirectoryLabel(source.directory)],
        ["当前提交", source.commit ? h("code", { title: source.commit }, source.commit.slice(0, 12)) : "未记录"],
        ["分支 / 远端", [source.branch, source.remote].filter(Boolean).join(" · ") || "未识别"],
        ["检查时间", pluginDate(source.checkedAt, true)]];
      return h("article", { key: source.projectId, className: "mp-source-code-card" },
        h("div", { className: "mp-source-code-heading" }, h("strong", { className: "mp-mono" }, source.packageName), h(SourceCodeBadges, { source })),
        h("dl", { className: "mp-source-code-facts" }, ...fields.flatMap(([label, value]) => [
          h("dt", { key: label + ":label" }, label), h("dd", { key: label }, value)])),
        ...notices.filter(row => row.kind !== "success").map(row => h("p", { key: row.state, className: "mp-source-code-note" }, row.detail)));
    }),
    h("p", { className: "mp-help" }, "源码来处用于后续维护，不替代发布包检查，也不证明源码与构建产物完全一致。"));
}

