import { comparePluginComponents } from "@mothership/plugins/components";
import { createElement as h } from "react";
import { formatPluginSize } from "../format.mjs";

/** Frozen native entries; declared defaults never imply observed runtime health. */
export function BundleContents({ definition }) {
  const contents = definition?.components;
  return h("section", { className: "mp-bundle-contents" }, h("div", { className: "mp-section-heading" },
    h("h3", null, contents?.complete ? "包含组件 · " + contents.items.length + " 个" : "包含组件 · 信息不完整"), h("small", null, "冻结声明")),
    !contents && h("p", { className: "mp-help" }, "此历史版本未记录组件信息，无法确定组件数量。"),
    contents && !contents.complete && h("p", { className: "mp-help" }, "仅显示可识别的原生条目，不能作为完整数量。"),
    !!contents?.items.length && h("div", { className: "mp-review-components" }, ...contents.items.map((row, i) => h("article", { key: row.id ?? i, className: "mp-review-component" },
      h("div", null, h("strong", null, row.name), h("p", { className: "mp-mono" }, row.moduleName),
        h("p", null, [row.id && "原生 ID " + row.id, row.packageVersion && "v" + row.packageVersion].filter(Boolean).join(" · ")),
        h("p", { className: "mp-mono" }, [row.patch, row.entryFile].filter(Boolean).join(" · "))),
      h("span", { className: "mp-tag" }, row.defaultEnabled === null ? "条件启停" : row.defaultEnabled ? "默认开启" : "默认关闭")))),
    contents?.complete && !contents.items.length && h("p", null, "此 Bundle 仅含配置声明。"),
    h("small", { className: "mp-help" }, "默认状态来自包内声明，实际状态以工作台为准。"));
}

/** Summarizes actual entry changes without interpreting missing historical metadata as an empty Bundle. */
export function BundleChanges({ before, after }) {
  const diff = comparePluginComponents(before, after);
  return h("section", { className: "mp-bundle-changes" }, h("h3", null, "组件变化"), !diff.complete ? h("p", { className: "mp-help" }, "历史或本次组件信息不完整，无法比较增删。") : !diff.items.length ? h("p", { className: "mp-help" }, "组件声明无变化。") : h("div", { className: "mp-review-components" },
    ...diff.items.map(row => h("article", { key: row.id, className: "mp-review-component mp-change-" + row.kind }, h("div", null, h("strong", null, row.after?.name ?? row.before.name), h("p", null, row.changes.map(key => ({ module: "模块", version: "版本", default: "默认启停", config: "配置" }[key])).join("、") || (row.kind === "removed" ? "新版本将不再包含此组件" : "加入本次 Bundle")), row.changes.includes("version") && h("p", null, "v" + row.before.packageVersion + " → v" + row.after.packageVersion)), h("span", { className: "mp-tag mp-tag-" + (row.kind === "removed" ? "warning" : row.kind === "added" ? "success" : "default") }, ({ added: "新增", removed: "移除", changed: "变更" }[row.kind]))))));
}

/** Reuses the inspected/frozen archive facts in review and submission detail without fabricating absent legacy data. */
export function FrozenBundleDetails({ definition: value }) {
  if (!value) return null;
  return h("div", { className: "mp-frozen-details" },
    h("details", { className: "mp-disclosure" }, h("summary", null, "发布包信息 · 归档、兼容与摘要"),
      h("dl", { className: "mp-install-facts" }, h("dt", null, "DSH 兼容范围"), h("dd", null, value.dshRange ?? "未记录"), h("dt", null, "归档大小"), h("dd", null, value.size === undefined ? "未记录" : formatPluginSize(value.size)), h("dt", null, "SHA-256"), h("dd", { className: "mp-hash" }, value.sha256 ?? "未记录")), value.description && h("p", { className: "mp-help" }, value.description)),
    h("details", { className: "mp-disclosure" }, h("summary", null, "包内文件 · " + (value.files?.length ?? "未记录")), value.files ? h("ul", { className: "mp-files" }, ...value.files.map(file => h("li", { key: file.path }, h("code", null, file.path), h("small", null, formatPluginSize(file.size))))) : h("p", { className: "mp-help" }, "此版本未记录文件清单。")),
    h("details", { className: "mp-disclosure" }, h("summary", null, "随包 npm 依赖 · " + (value.bundledDependencies?.length ?? "未记录")),
      !value.bundledDependencies?.length && h("p", { className: "mp-help" }, value.bundledDependencies ? "没有随包 npm 依赖。组件清单在上方单独展示。" : "此版本未记录依赖清单。"),
      ...(value.bundledDependencies ?? []).map(row => h("article", { key: row.name, className: "mp-frozen-dependency" }, h("strong", { className: "mp-mono" }, row.name + "@" + row.version), h("p", { className: "mp-help" }, "许可证：" + (row.license ?? "未声明")), row.sha256 && h("p", { className: "mp-hash mp-help" }, "SHA-256：" + row.sha256)))),
    h("details", { className: "mp-disclosure" }, h("summary", null, "固定企业资源 · " + (value.dependencies?.length ?? "未记录")),
      !value.dependencies?.length && h("p", { className: "mp-help" }, value.dependencies ? "没有固定企业资源引用。" : "此版本未记录企业资源引用。"),
      ...(value.dependencies ?? []).map(row => h("article", { key: row.kind + row.resourceId + row.versionId, className: "mp-frozen-dependency" }, h("strong", null, row.kind), h("p", { className: "mp-mono" }, "资源 " + row.resourceId), h("p", { className: "mp-mono" }, "固定版本 " + row.versionId))), h("p", { className: "mp-help" }, "企业资源继续独立验权；整包授权不会扩大这些资源的权限。")),
    !!value.composition?.length && h("details", { className: "mp-disclosure" }, h("summary", null, "冻结来源 · " + value.composition.length), ...value.composition.map(row => h("article", { key: row.projectId, className: "mp-frozen-dependency" }, h("strong", null, row.packageName + "@" + row.packageVersion), h("p", { className: "mp-mono" }, row.projectId), h("p", { className: "mp-help" }, "原生组件：" + row.entryIds.join("、")), h("p", { className: "mp-hash mp-help" }, "SHA-256：" + row.sha256)))));
}
