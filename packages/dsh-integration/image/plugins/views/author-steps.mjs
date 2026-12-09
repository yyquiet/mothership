import { createElement as h } from "react";
import { Button, Empty, Notice } from "../view.mjs";
import { ResourceIcon } from "../../resources/view.mjs";
import { formatPluginSize } from "../format.mjs";
import { selectedAuthorComponents, authorSourceCheckState, authorSourceIsChecked } from "./author-presentation.mjs";
import { BundleChanges, BundleContents, FrozenBundleDetails } from "./bundle-contents.mjs";
import { SourceCodeBadges, SourceCodePanel } from "./source-code.mjs";

const statuses = { pending: "待审核", published: "已发布", rejected: "已驳回", withdrawn: "已撤回" };
/** Shared status badges keep the complete state name visible without relying on color. */
export function AuthorTag({ kind = "default", children }) { return h("span", { className: "mp-tag mp-tag-" + kind }, children); }
/** Steps belong to the fixed drawer heading so long forms retain their position. */
export function AuthorSteps({ step }) {
  return h("nav", { className: "mp-author-steps", "aria-label": "投稿步骤" }, ...["选择插件", "准备版本", "检查并提交"].map((label, index) => h("div", {
    key: label, className: "mp-author-step" + (step === index + 1 ? " is-active" : step > index + 1 ? " is-done" : ""), "aria-current": step === index + 1 ? "step" : undefined,
  }, h("span", { className: "mp-step-number" }, step > index + 1 ? "✓" : index + 1), h("span", null, label))));
}
/** History remains one card per Bundle; each action reuses the actual submission or author target. */
export function AuthorHistory({ targets, busy, records, select, view, history }) {
  return h("section", { className: "mp-author-history" }, h("div", { className: "mp-section-heading" }, h("h3", null, "历史插件信息"), h("small", null, "按插件归并 · " + targets.length + " 个")),
    !targets.length ? h(Empty, { title: "还没有投稿过插件" }, "从“新建投稿”开始，创建插件信息并选择本次内容。") : h("div", { className: "mp-history-grid" }, ...targets.map(row => {
      const record = records.find(value => value.id === row.recordId), status = row.pendingId ? "pending" : row.highest ? "published" : record?.status;
      return h("article", { key: row.packageName, className: "mp-card mp-history-card" }, h("span", { className: "mp-history-icon" }, h(ResourceIcon, { name: "layers", size: 22 })),
        h("div", null, h("div", { className: "mp-row mp-wrap" }, h("h3", null, row.name), status && h(AuthorTag, { kind: status === "pending" ? "warning" : status === "rejected" ? "error" : status === "published" ? "success" : "default" }, statuses[status])),
          h("p", { className: "mp-mono mp-help" }, row.packageName), h("small", null, (row.highest ? "当前发布 v" + row.highest : record ? "最近投稿 v" + record.packageVersion : "尚未发布") + " · " + componentCount(row.definition?.components))),
        h("div", { className: "mp-history-actions" }, h(Button, { link: true, disabled: busy, onClick: () => row.pendingId ? view(row.pendingId) : select(row) }, row.pendingId ? "查看待审投稿" : row.resourceId ? "提交新版本 →" : "修改后重新提交 →"),
          h(Button, { link: true, disabled: busy, onClick: () => history(row.packageName) }, "投稿记录")));
    })));
}
/** A complete count is only shown when the frozen native inventory proves it. */
export function componentCount(contents) { return !contents ? "组件未记录" : contents.complete ? contents.items.length + " 个组件" : "组件信息不完整"; }
/** First-step radio cards make the selected identity and metadata source explicit. */
export function AuthorIdentity({ targets, records, target, search, setSearch, select, name, setName, busy, historyError, retryHistory, draftRecord }) {
  const rows = targets?.filter(row => (row.name + " " + row.packageName).toLowerCase().includes(search.toLowerCase())) ?? [];
  return h("section", { className: "mp-author-identity" }, h("h3", null, "本次投稿使用哪一个插件信息？"), h("p", { className: "mp-help" }, "继续投稿可直接沿用历史名称和包名，无需重复填写。"),
    historyError ? h(Notice, { title: "历史插件信息暂时读取失败" }, "请重试后再选择，避免把已有插件误建为新插件。", h(Button, { disabled: busy, onClick: retryHistory }, "重新读取历史")) : targets === null ? h("p", { role: "status" }, "正在读取历史插件…") : h("div", null,
      h("label", { className: "mp-field" }, h("span", { className: "mp-sr-only" }, "搜索历史插件"), h("input", { type: "search", value: search, onChange: e => setSearch(e.target.value), placeholder: "搜索插件名称或原生包名" })),
      h("div", { className: "mp-target-list" }, ...rows.map(row => {
        const record = records.find(value => value.id === row.recordId), status = row.pendingId ? "pending" : row.highest ? "published" : record?.status;
        const selected = !target?.new && target?.packageName === row.packageName;
        return h("label", { key: row.packageName, className: "mp-target-option" + (selected ? " is-selected" : "") }, h("input", { type: "radio", name: "author-target", checked: selected, disabled: busy, onChange: () => select(row) }), h("div", null,
          h("div", { className: "mp-row mp-wrap" }, h("strong", null, row.name), status && h(AuthorTag, { kind: row.pendingId ? "warning" : status === "rejected" ? "error" : "success" }, statuses[status])),
          h("p", { className: "mp-mono" }, row.packageName), h("p", null, row.highest ? "当前发布 v" + row.highest + " · 选择后自动回填插件信息" : record ? "最近投稿 v" + record.packageVersion : "选择后自动回填插件信息")));
      }), !rows.length && h(Empty, { title: targets.length ? "没有找到匹配的插件" : "还没有历史插件" }, "可以在下方新建插件信息。")),
      h("label", { className: "mp-target-option mp-target-new" + (target?.new ? " is-selected" : "") }, h("input", { type: "radio", name: "author-target", checked: !!target?.new, disabled: busy, onChange: () => select({ new: true }) }), h("div", null, h("strong", null, "＋ 新建插件信息"), h("p", null, "用于首次投稿；更新已有插件请使用上方历史信息。")))),
    target && h("div", { className: "mp-identity-fields" }, h(Notice, { title: draftRecord ? "已回填这次投稿的信息" : target.new ? "正在创建新的插件信息" : "已沿用历史插件信息" }, draftRecord?.reason ?? (target.new ? "先填写展示名称，包名和版本在下一步准备。" : "保留你之前设置的展示名称，后续选择项目不会覆盖。")),
      h("label", { className: "mp-field" }, h("span", { className: "mp-required" }, "插件展示名称"), h("input", { value: name, disabled: busy, placeholder: "例如：法务合同审查助手", onChange: e => setName(e.target.value) }), h("small", null, "使用者在企业插件目录看到的名称，可与项目默认名称不同。")),
      h("label", { className: "mp-field" }, h("span", null, "原生包名"), target.packageName ? h("input", { value: target.packageName, readOnly: true }) : h("small", null, "下一步从已有 Bundle 读取，或为组合包填写。")),
      target.highest && h("p", { className: "mp-help" }, "上一发布版 v" + target.highest + "；本次填写新的版本号与说明。")));
}

/** Second-step preparation mirrors the prototype while all source actions remain Host-backed. */
export function AuthorPreparation(p) {
  const { mode, setMode, name, target, packageName, setPackageName, version, setVersion, projects, sources, selection, existing, setExisting, sourceSearch, setSourceSearch, displayName, busy, refresh, readSource, toggleSource, limits, missing, removeMissing, issues, chosen } = p;
  const selected = selectedAuthorComponents(selection, sources, target?.definition?.components);
  const visible = projects.filter(project => (displayName(project) + " " + project.id + " " + sources[project.id]?.packageName + " " + (sources[project.id]?.components?.items.map(row => row.name).join(" ") ?? "")).toLowerCase().includes(sourceSearch.toLowerCase()));
  return h("section", { className: "mp-author-preparation" }, h("div", { className: "mp-section-heading" }, h("div", null, h("h3", null, name), h("p", { className: "mp-help" }, target?.packageName ? "沿用历史信息 · " + target.packageName : "新插件 · 准备本次交付内容")), h(AuthorTag, null, target?.highest ? "上一版 v" + target.highest : "首次投稿")),
    h("div", { className: "mp-mode-choice", "aria-label": "准备版本方式" }, ...[["compose", "组合多个组件", "多选组件，生成一个原生 Bundle"], ["existing", "使用已有 Bundle", "选择一个已经组装好的项目"]].map(([key, label, text]) => h(Button, { key, className: "mp-mode-option" + (mode === key ? " is-selected" : ""), "aria-label": label, "aria-pressed": mode === key, disabled: busy, onClick: () => setMode(key) }, h("strong", null, label), h("small", null, text)))),
    target?.definition && !target.definition.composition && h(Notice, { title: "历史版本未记录组件来源" }, "名称和包名已回填。请重新选择本次内容；不自动推测旧代码。"),
    limits && h("details", { className: "mp-disclosure" }, h("summary", null, "投稿限制 · 沿用平台当前配置"), h("dl", { className: "mp-limits" }, ...[["压缩包", formatPluginSize(limits.compressedBytes)], ["解压后", formatPluginSize(limits.unpackedBytes)], ["单文件", formatPluginSize(limits.fileBytes)], ["文件数量", limits.files.toLocaleString() + " 个"]].map(([label, value]) => h("div", { key: label }, h("dt", null, label), h("dd", null, value)))), h("p", { className: "mp-help" }, "对完整 Bundle 生效。本页读取实际发布文件，不执行构建或安装脚本。")),
    mode === "compose" && h("div", { className: "mp-author-grid mp-version-fields" }, h("label", { className: "mp-field" }, h("span", { className: "mp-required" }, "整包原生包名"), h("input", { className: "mp-mono", value: packageName, disabled: busy, readOnly: !!target?.packageName, placeholder: "@team/contract-review", onChange: e => setPackageName(e.target.value) }), h("small", null, target?.packageName ? "与历史插件保持一致" : "整个 Bundle 的唯一包名")), h("label", { className: "mp-field" }, h("span", { className: "mp-required" }, "整包版本"), h("input", { value: version, disabled: busy, placeholder: "例如 1.1.0", onChange: e => setVersion(e.target.value) }), h("small", null, target?.highest ? "必须高于已发布 " + target.highest : "独立于组件各自的版本"))),
    h("div", { className: "mp-section-heading" }, h("h3", null, mode === "compose" ? "选择包含的组件" : "选择已构建的 Bundle 项目"), h(Button, { link: true, disabled: busy, onClick: refresh }, "刷新来源")),
    h("div", { className: "mp-source-tabs", "aria-label": "来源范围" }, ...[["installed", "本地已安装"], ["directory", "从指定目录查找"]].map(([key, label]) => h(Button, { key, disabled: busy, "aria-pressed": p.discovery.view === key, className: p.discovery.view === key ? "is-selected" : "", onClick: () => p.setDiscovery(key) }, label))),
    p.discovery.view === "installed" ? h("p", { className: "mp-help" }, "当前工作台的已安装插件，包含已关闭的插件。首次刷新检查前 32 个来源，其余可逐项读取。") :
      h("div", { className: "mp-directory-summary" }, h("div", null, h("strong", null, p.discovery.directory ? "当前查找目录" : "选择工作台目录"), p.discovery.directory && h("p", { className: "mp-mono mp-help" }, p.discovery.directory.path), h("p", { className: "mp-help" }, "仅查找所选目录自身及直接子目录，最多向下 1 层。")), h(Button, { disabled: busy, onClick: p.openDirectory }, p.discovery.directory ? "更换目录" : "选择目录")),
    p.discovery.partial && p.discovery.view === "directory" && h(Notice, { title: "仅显示部分查找结果" }, "目录达到读取上限，请选择范围更小的目录继续。"),
    h("div", { className: mode === "compose" ? "mp-compose-layout" : "" }, h("div", { className: "mp-source-list" },
      h("label", { className: "mp-field" }, h("span", { className: "mp-sr-only" }, "搜索来源或组件"), h("input", { type: "search", value: sourceSearch, onChange: e => setSourceSearch(e.target.value), placeholder: "搜索组件名称、包名或来源项目" })),
      ...missing.map(({ projectId, entryId }) => h("article", { key: JSON.stringify([projectId, entryId]), className: "mp-missing-source" }, h("div", { className: "mp-row mp-spread" }, h("strong", null, selected.find(row => row.projectId === projectId && (!entryId || row.id === entryId))?.name ?? entryId ?? projectId), h(AuthorTag, { kind: "error" }, "来源缺失")), h("p", { className: "mp-mono mp-help" }, projectId), h("p", { className: "mp-help" }, "补齐来源后刷新，或明确移除此成员。"), h(Button, { link: true, disabled: busy, onClick: () => removeMissing(projectId, entryId) }, "从本次移除"))),
      !projects.length && !busy && h(Empty, { title: p.discovery.view === "installed" ? "没有已安装的插件来源" : "当前目录没有可选项目" }, "可选择其他工作台目录；项目需已构建并声明 dsh.bundle。已选组件会保留。"),
      !!projects.length && !visible.length && h(Empty, { title: "没有找到匹配的来源或组件" }, "搜索只过滤列表，已选内容保留在本次组成中。"),
      ...visible.map(project => {
        const source = sources[project.id], single = source?.components.items.length === 1, selectedIds = selection[project.id] ?? [], issue = issues.find(row => row.projectId === project.id), state = authorSourceCheckState({ source, issue, busy, checked: authorSourceIsChecked(chosen, project.id, source?.components.items.map(row => row.id) ?? []) });
        if (mode === "existing") return h("label", { key: project.id, className: "mp-target-option mp-source" + (existing === project.id ? " is-selected" : "") }, h("input", { type: "radio", name: "author-bundle", checked: existing === project.id, disabled: busy, onChange: () => setExisting(project.id) }), h("div", null, h("strong", null, displayName(project)), h("p", { className: "mp-mono" }, (source?.packageName ?? project.packageName ?? project.id) + (source?.packageVersion ? " · v" + source.packageVersion : "")), h("p", null, project.location ?? project.id), source?.components && h("p", null, componentCount(source.components))));
        return h("article", { key: project.id, className: "mp-source-group" }, h("div", { className: "mp-row mp-spread mp-wrap" }, h("strong", null, displayName(project)), h(AuthorTag, { kind: state.kind }, state.label)), h("p", { className: "mp-source-location mp-help" }, (project.location ?? "来源项目") + " · " + (project.path ?? project.id)),
          source && h("div", { className: "mp-source-git-summary" }, h(SourceCodeBadges, { source: p.sourceCode.find(row => row.projectId === project.id) }), h(Button, { link: true, disabled: busy || p.gitBusy, onClick: () => p.inspectGit(source) }, "检查 Git")),
          !source ? h("div", { className: "mp-source-unavailable" }, h("p", { className: "mp-help" }, issue ? "此来源检查未通过，下方提供诊断与修复说明。" : "此来源尚未完成读取。"), h(Button, { disabled: busy, onClick: () => readSource(project.id) }, "读取 / 重新检查此来源")) : source.selectionMode === "unsupported" ? h(Notice, { title: "此来源暂不能安全拆分组合" }, "请切换“使用已有 Bundle”保留关联声明。") : h("div", null,
            !single && h("label", { className: "mp-check-row mp-select-all" }, h("input", { type: "checkbox", checked: !!selectedIds.length && selectedIds.length === source.components.items.length, disabled: busy, onChange: () => toggleSource(project.id) }), h("span", null, source.selectionMode === "whole" ? "整体加入 " + source.components.items.length + " 个组件（保留关联声明）" : "选择此来源全部组件")),
            ...source.components.items.map((component, index) => {
              const old = target?.definition?.components?.items.find(row => row.id && row.id === component.id), checked = selectedIds.includes(component.id);
              return h("label", { key: component.id ?? index, className: "mp-component-option" + (checked ? " is-selected" : "") }, (source.selectionMode === "entries" || single) && h("input", { type: "checkbox", checked, disabled: busy, onChange: () => toggleSource(project.id, source.selectionMode === "entries" ? component.id : undefined) }), h("div", null,
                h("div", { className: "mp-row mp-spread mp-wrap" }, h("strong", null, component.name), h(AuthorTag, null, "v" + (component.packageVersion ?? source.packageVersion))), h("p", { className: "mp-mono" }, component.moduleName ?? source.packageName), h("p", null, component.id), h("p", null, component.defaultEnabled === null ? "默认状态取决于条件" : component.defaultEnabled ? "默认开启" : "默认关闭"), single && source.selectionMode === "whole" && h("p", null, "连同关联配置一起加入"), old?.packageVersion && h("p", { className: old.packageVersion !== (component.packageVersion ?? source.packageVersion) ? "mp-version-changed" : "" }, "上一版 " + old.packageVersion + (old.packageVersion === (component.packageVersion ?? source.packageVersion) ? " · 保持版本" : " → 当前构建 " + (component.packageVersion ?? source.packageVersion)))));
            })));
      })), mode === "compose" && h("aside", { className: "mp-selection-summary", "aria-label": "本次组成" }, h("div", { className: "mp-row mp-spread" }, h("strong", null, "本次组成"), h("span", { className: "mp-selection-count", role: "status" }, selected.length)), h("p", null, "个组件 → 1 个 Bundle"), selected.length ? h("ul", null, ...selected.map(row => h("li", { key: JSON.stringify([row.projectId, row.id]) }, h("strong", null, row.name), h("small", null, row.missing ? "来源缺失" : "v" + row.packageVersion)))) : h("p", { className: "mp-help" }, "至少选择一个组件"), h("p", { className: "mp-summary-version" }, "Bundle v" + (version || "待填写")), h("p", { className: "mp-help" }, "组件无需先单独发布"))),
    h("details", { className: "mp-disclosure" }, h("summary", null, "为什么有些项目不能直接选？"), h("p", { className: "mp-help" }, "需要已构建文件与可解析的原生组件声明。仅有代码、没有挂载配置的模块需先补齐原生声明；无法拆分的关联组件整体加入，不自动猜测配置。")));
}
/** Final review reuses the exact inspected package and frozen metadata previews. */
export function AuthorReview({ chosen, target, name, mode, notes, setNotes, newer, draftRecord, sourceCode, gitBusy, gitError, refreshGit }) {
  return h("section", { className: "mp-author-review" }, h("div", { className: "mp-section-heading" }, h("h3", null, "核对本次投稿"), h(AuthorTag, { kind: "success" }, "检查通过")), h("p", { className: "mp-help" }, "以下是本次 Bundle 的实际组成。确认提交后作为一个版本一起审核。"),
    h("dl", { className: "mp-author-facts" }, ...[["展示名称", name], ["原生包名", chosen.packageName], ["整包版本", (target?.highest ? "v" + target.highest + " → " : "") + "v" + chosen.packageVersion], ["准备方式", (mode === "compose" ? "组合多个组件" : "使用已有 Bundle") + " · " + componentCount(chosen.components) + " · 1 个制品"]].map(([key, value]) => h("div", { key }, h("dt", null, key), h("dd", { className: key === "原生包名" ? "mp-mono" : "" }, value)))),
    h(SourceCodePanel, { sources: sourceCode, refreshing: gitBusy, error: gitError, refresh: refreshGit }),
    h(BundleContents, { definition: chosen }), h(BundleChanges, { before: target?.new ? { complete: true, items: [] } : target?.definition?.components, after: chosen.components }), h(FrozenBundleDetails, { definition: chosen }),
    h("label", { className: "mp-field" }, h("span", { className: "mp-required" }, "本次更新说明"), h("textarea", { value: notes, onChange: e => setNotes(e.target.value), placeholder: "说明本次功能变化、组件增删和使用影响" }), h("small", null, draftRecord ? "已沿用原投稿的说明，请根据审核意见修改。" : "本次单独填写，不自动复制上一版更新说明。")),
    !newer && h("p", { role: "alert", className: "mp-error-text" }, "版本必须高于已发布的最高版本。"));
}
