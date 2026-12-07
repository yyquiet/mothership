import { publicPluginLocation } from "@mothership/plugins/sensitive-path";
import { createElement as h } from "react";
import { describePluginDiagnostic, publicCompositionIssues } from "@mothership/plugins/diagnostics";
import { AuthorDiagnostic } from "./author-diagnostic.mjs";

const errors = {
  "unsafe-file": "项目含有链接、特殊文件或超限文件。请提供普通构建文件。",
  "unknown-project": "无法读取来源。请确认项目仍位于当前工作台的 home 或 workspace 中。",
  "source-changed": "项目文件已变化，请重新检查。",
  "pack-failed": "无法生成发布包，请检查 package.json 的发布配置。",
  "sensitive-file": "项目含有秘密配置，请移除后重新检查。",
  "missing-entry": "找不到构建入口，请先在工作台完成构建。",
  "install-script": "包需要安装脚本，请提供已构建的插件。",
  "open-dependency": "运行依赖或模块加载方式未通过分发检查。",
  "dsh-version": "请声明包含当前 DSH 的 engines.dsh 兼容范围。",
  reserved: "包名或配置行由工作台保留。",
  manifest: "原生 Bundle 声明或依赖清单无效。",
  "archive-limit": "项目超过部署的归档检查上限。",
};

/** Keeps source ownership in every copyable diagnosis, including failures without a detailed inspector rule. */
export function authorIssueDescription(issue, bundle = {}) {
  const info = describePluginDiagnostic(issue) ?? { title: "分发检查未通过", reason: errors[issue.code] ?? "操作未完成，请重新检查来源。", suggestions: ["在对应来源项目修复并完成构建，再重新检查完整 Bundle。"] };
  const location = info.location ?? publicPluginLocation(issue.location);
  const source = bundle.sources?.[issue.projectId];
  const context = [(bundle.name || bundle.packageName) && "整包目标：" + [bundle.name, bundle.packageName && bundle.packageName + (bundle.packageVersion ? "@" + bundle.packageVersion : "")].filter(Boolean).join(" · "),
    issue.scope === "source" ? "检查范围：来源项目" : "检查范围：完整 Bundle",
    source?.components?.items.length && "组件：" + source.components.items.map(row => row.name).join("、"),
    issue.projectId && "项目标识：" + issue.projectId, (issue.packageName ?? source?.packageName) && "包名：" + (issue.packageName ?? source.packageName),
    (issue.packageVersion ?? source?.packageVersion) && "版本：" + (issue.packageVersion ?? source.packageVersion),
    issue.relatedProjects?.length && "相关来源：" + issue.relatedProjects.join("、")].filter(Boolean);
  return { ...info, location, copyText: [...context, "", info.copyText ?? ["Mothership 插件投稿整改说明", "问题：" + info.reason, ...(location ? ["位置：" + location] : []), ...info.suggestions].join("\n")].join("\n") };
}

/** Reuses individual copy/recheck and manual clipboard fallback; aggregate copying includes every scoped diagnosis. */
export function AuthorIssues({ issues, busy, recheck, context }) {
  const safe = publicCompositionIssues(issues), values = safe.map(issue => authorIssueDescription(issue, context));
  return h("div", { className: "mp-issues" },
    values.length > 0 && h(AuthorDiagnostic, { key: "aggregate:" + values.map(row => row.copyText).join("\n"), busy, copyLabel: "复制全部整改说明", value: {
      title: "当前已定位 " + values.length + " 项问题", reason: "修复所列来源后，再检查完整 Bundle；修复后可能继续发现其他问题。", suggestions: ["可一次复制全部整改说明，也可逐项复制。"],
      copyText: values.map(row => row.copyText).join("\n\n────────\n\n"),
    }, recheck: () => recheck() }),
    ...values.map((value, index) => h("div", { key: "issue:" + index + ":" + value.copyText }, h("strong", null, safe[index].projectId ?? "完整 Bundle"), h(AuthorDiagnostic, { value, busy, recheck: () => recheck(safe[index].projectId) }))));
}
