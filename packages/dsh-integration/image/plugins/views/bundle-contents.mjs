import { comparePluginComponents } from "@mothership/plugins/components";
import { createElement as h } from "react";

/** Frozen native entries; declared defaults never imply observed runtime health. */
export function BundleContents({ definition }) {
  const contents = definition?.components;
  return h("section", { className: "mp-bundle-contents" },
    h("h3", null, contents?.complete ? "包含组件 · " + contents.items.length + " 个" : "包含组件 · 信息不完整"),
    !contents && h("p", { className: "mp-help" }, "此历史版本未记录组件信息，无法确定组件数量。"),
    contents && !contents.complete && h("p", { className: "mp-help" }, "仅显示可识别的原生条目，不能作为完整数量。"),
    contents?.items.map((row, i) => h("div", { key: row.id ?? i, className: "mp-component" },
      h("strong", null, row.name), h("code", null, row.moduleName),
      h("small", null, [row.id, row.packageVersion && "v" + row.packageVersion, row.defaultEnabled === null ? "默认状态取决于条件" : row.defaultEnabled ? "默认开启" : "默认关闭"].filter(Boolean).join(" · ")))),
    contents?.complete && !contents.items.length && h("p", null, "此 Bundle 仅含配置声明。"),
    h("small", { className: "mp-help" }, "默认状态来自包内声明，实际状态以工作台为准。"));
}

/** Summarizes actual entry changes without interpreting missing historical metadata as an empty Bundle. */
export function BundleChanges({ before, after }) {
  const diff = comparePluginComponents(before, after);
  return h("section", null, h("h3", null, "组件变化"), !diff.complete ? h("p", null, "历史或本次组件信息不完整，无法比较增删。") : !diff.items.length ? h("p", null, "组件声明无变化。") :
    diff.items.map(row => h("p", { key: row.id }, ({added:"新增",removed:"移除",changed:"变更"}[row.kind]), " · ", row.after?.name ?? row.before.name,
      row.changes.length > 0 && " · " + row.changes.map(key => ({module:"模块",version:"版本",default:"默认启停",config:"配置"}[key])).join("、"),
      row.changes.includes("version") && "（" + row.before.packageVersion + " → " + row.after.packageVersion + "）")));
}
