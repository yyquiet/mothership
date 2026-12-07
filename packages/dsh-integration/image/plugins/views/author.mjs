import { readAuthorSources } from "../author-sources.mjs";
import { authorTargetFields, missingAuthorSources } from "../author-info.mjs";
import { createElement as h, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { comparePluginVersions } from "@mothership/plugins/version";
import { Button, Dialog, Empty, Notice } from "../view.mjs";
import { formatPluginSize } from "../format.mjs";
import { createSubmissionAttempt, settleHiddenAuthorAttempt } from "../author-attempt.mjs";
import { AuthorIssues } from "./author-issues.mjs";
import { BundleChanges, BundleContents } from "./bundle-contents.mjs";

const message = e => e?.code === "existing-target-required" ? "此包已登记为现有插件。请明确改为更新，核对当前发布内容后继续。" : e?.code === "package-target-mismatch" ? "所选 Bundle 的原生包名与历史插件不一致，请选择正确来源；新插件请从第一步新建信息。" : ({ 401: "工作台访问已失效，请重新进入。", 403: "当前账号无权投稿此插件。", 409: "版本存在冲突或操作尚未确认，请重新核对。", 410: "上传意图已到期，请重新确认。", 422: "包未通过平台校验，请重新检查。" }[e?.status] ?? (e?.code === "maintainer-required" ? "此包已登记，当前账号无权投稿。" : "未收到成功回执，请重试。"));

/** A hidden write keeps its credential until the original receipt or confirmed abandonment is known. */
export function AuthorForm(props) {
  const [settling, setSettling] = useState(() => props.memory.settling);
  useLayoutEffect(() => {
    if (!settling) return;
    let mounted = true;
    settling.then(receipt => { if (mounted) { if (receipt?.submissionId) props.onSubmitted(receipt.submissionId); else setSettling(null); } });
    return () => { mounted = false; };
  }, [settling, props.onSubmitted]);
  return settling ? h("p", { role: "status" }, "正在确认上次投稿状态…") : h(EditableAuthorForm, props);
}

function EditableAuthorForm({ api, remote, locale, records, onSubmitted, onAbandoned, onDenied, onViewSubmission, onResubmit, draftRecord, memory }) {
  useSyncExternalStore(listener => locale?.subscribe(listener) ?? (() => {}), () => locale?.getSnapshot().revision ?? 0);
  const displayName = row => (row?.displayTitle !== undefined && locale?.resolveText(row.displayTitle)) || row?.name || row?.label || "";
  const saved = memory.recordId === draftRecord?.id ? memory : {};
  const [open, setOpen] = useState(!!saved.attempt || !!draftRecord || !!saved.open), [step, setStep] = useState(saved.step ?? 1);
  const [targets, setTargets] = useState(saved.attempt ? [] : null), [historyError, setHistoryError] = useState(false), [search, setSearch] = useState("");
  const [target, setTarget] = useState(saved.target ?? (draftRecord ? { ...draftRecord, recordId: draftRecord.id, highest: null, pendingId: null } : null));
  const [name, setName] = useState(saved.name ?? draftRecord?.name ?? ""), [notes, setNotes] = useState(saved.notes ?? draftRecord?.notes ?? "");
  const [mode, setMode] = useState(saved.mode ?? "compose"), [packageName, setPackageName] = useState(saved.packageName ?? draftRecord?.packageName ?? ""),
    [version, setVersion] = useState(saved.version ?? draftRecord?.packageVersion ?? "");
  const [sourceSearch, setSourceSearch] = useState("");
  const [projects, setProjects] = useState(saved.projects ?? []), [sources, setSources] = useState(saved.sources ?? {}),
    [selection, setSelection] = useState(saved.selection ?? Object.fromEntries((draftRecord?.definition?.composition ?? []).map(row => [row.projectId, row.entryIds])));
  const [existing, setExisting] = useState(saved.existing ?? ""), [chosen, choose] = useState(saved.chosen ?? null), [limits, setLimits] = useState(null);
  const [registered, setRegistered] = useState(null);
  const [busy, working] = useState(false), [error, report] = useState(""), [issues, setIssues] = useState([]),
    [dialog, show] = useState(saved.attempt ? "progress" : null), [progress, setProgress] = useState(saved.attempt ? "原投稿结果待确认 · " + saved.attempt.operationId : ""), [switchTo, askSwitch] = useState(null);
  const request = useRef(null), attempt = useRef(saved.attempt);
  const pending = records.find(row => row.status === "pending" && row.packageName === (target?.packageName ?? packageName));
  const highest = chosen?.highest ?? target?.highest;
  const newer = !chosen || ((!highest || comparePluginVersions(chosen.packageVersion, highest) > 0) && records.filter(row => row.status === "published" && row.packageName === chosen.packageName).every(row => comparePluginVersions(chosen.packageVersion, row.packageVersion) > 0));
  const textError = Array.from(name.trim()).length > 120 ? "插件名称最多 120 个字符。" : Array.from(notes.trim()).length > 2000 ? "更新说明最多 2,000 个字符。" : "";
  const dirty = !!(name || notes || chosen || Object.keys(selection).length);
  useLayoutEffect(() => { Object.assign(memory, { recordId: draftRecord?.id, open, step, target, name, notes, mode, packageName, version, projects, sources, selection, existing, chosen, attempt: attempt.current }); }, [open, step, target, name, notes, mode, packageName, version, projects, sources, selection, existing, chosen, dialog]);
  useLayoutEffect(() => () => { request.current?.abort(); request.current = null; if (attempt.current) void settleHiddenAuthorAttempt(memory, attempt.current); }, []);
  useLayoutEffect(() => {
    const guard = e => { if (dirty || busy) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", guard); return () => window.removeEventListener("beforeunload", guard);
  }, [dirty, busy]);
  async function action(fn) {
    if (request.current) return;
    const controller = new AbortController(); request.current = controller; working(true); report(""); setIssues([]);
    try { await fn(controller.signal); }
    catch (e) {
      if (!controller.signal.aborted) {
        if ([401, 403].includes(e?.status)) { for (const key of Object.keys(memory)) delete memory[key]; onDenied(); }
        else {
          report(message(e) + (attempt.current ? " " + attempt.current.stage + " · 投稿编号 " + attempt.current.operationId : ""));
          setIssues(e?.issues?.length ? e.issues : e?.code ? [{ scope: "bundle", code: e.code, diagnostic: e.diagnostic, location: e.location }] : []);
        }
        if (attempt.current && [410, 422].includes(e?.status)) { attempt.current = null; show(null); setStep(3); }
      }
    } finally { if (request.current === controller) { request.current = null; working(false); } }
  }
  async function loadHistory(signal) {
    setHistoryError(false);
    try { const rows = await api.authorTargets(signal); signal.throwIfAborted(); setTargets(rows); }
    catch (e) { setHistoryError(true); throw e; }
  }
  useLayoutEffect(() => { if (!attempt.current) void action(loadHistory); }, []);
  function selectTarget(row) {
    if (attempt.current) return;
    const fields = authorTargetFields(row, draftRecord);
    setTarget(row); setName(fields.name); setNotes(fields.notes);
    setPackageName(fields.packageName); setVersion(fields.version); setSelection(fields.selection);
    choose(null); setExisting(""); setStep(1); setOpen(true);
  }
  async function scan(signal) {
    const [rows, policy] = await Promise.all([remote("projects", {}, signal), remote("limits", {}, signal)]);
    signal.throwIfAborted(); setProjects(rows); setLimits(policy);
    if (mode === "existing") return;
    const result = await readAuthorSources(rows, (id, current) => remote("source", { projectId: id }, current), signal);
    signal.throwIfAborted(); setSources(result.sources); setIssues(result.issues);
  }
  async function readSource(id, signal) {
    choose(null);
    try {
      const source = await remote("source", { projectId: id }, signal);
      signal.throwIfAborted(); setSources(previous => ({ ...previous, [id]: source }));
    } catch (error) {
      throw { ...error, issues: [{ scope: "source", projectId: id, code: error.code, location: error.location, diagnostic: error.diagnostic }] };
    }
  }
  function prepare() { setStep(2); if (!projects.length) void action(scan); }
  const invalidate = () => { choose(null); setRegistered(null); report(""); setIssues([]); };
  function toggleSource(id, entry) {
    invalidate(); setSelection(previous => {
      const next = { ...previous }, info = sources[id];
      if (entry === undefined) { if (next[id]) delete next[id]; else next[id] = info.components.items.map(row => row.id); }
      else { const ids = new Set(next[id] ?? []); if (ids.has(entry)) ids.delete(entry); else ids.add(entry); if (ids.size) next[id] = [...ids]; else delete next[id]; }
      return next;
    });
  }
  const missing = missingAuthorSources(selection, sources);
  async function resolveTarget(preview, signal) {
    if (target?.packageName && target.packageName !== preview.packageName) throw { status: 409, code: "package-target-mismatch" };
    let current; try { current = await api.target(preview.packageName, signal); } catch (e) { if (e.status === 403) throw { code: "maintainer-required" }; throw e; }
    signal.throwIfAborted();
    if (target?.new && current.resourceId) {
      setRegistered({ ...current, packageName: preview.packageName });
      throw { code: "existing-target-required" };
    }
    return { ...preview, displayTitle: preview.displayTitle ?? projects.find(row => row.id === preview.projectId)?.displayTitle, ...current };
  }
  function checkBundle() {
    void action(async signal => {
      if (attempt.current) {
        const result = await attempt.current.cancel(); signal.throwIfAborted(); attempt.current = null;
        if (result?.submissionId) { complete(result.submissionId); return; }
      }
      choose(null);
      const next = await (mode === "compose" ? remote("compose", { composition: { target: { packageName, packageVersion: version }, sources: Object.entries(selection).map(([projectId, entryIds]) => ({ projectId, entryIds })) } }, signal) : remote("preview", { projectId: existing }, signal)).catch(error => {
        if (mode === "existing") throw { ...error, issues: [{ scope: "source", projectId: existing, code: error.code, location: error.location, diagnostic: error.diagnostic, packageName: sources[existing]?.packageName ?? (existing.startsWith("installed/") ? existing.slice(10) : undefined) }] };
        throw error;
      });
      const resolved = await resolveTarget(next, signal); choose(resolved); setName(current => current || displayName(next)); setStep(3);
    });
  }
  function complete(id) { for (const key of Object.keys(memory)) delete memory[key]; onSubmitted(id); }
  function confirm() {
    attempt.current = createSubmissionAttempt({ api, remote, preview: chosen, fields: { name: name.trim(), notes: notes.trim(), resourceId: chosen.resourceId ?? null } }); show("confirm");
  }
  function submit() {
    show("progress"); void action(async signal => {
      const result = await attempt.current.run(signal, label => { if (!signal.aborted) setProgress(label); });
      signal.throwIfAborted(); attempt.current = null;
      if (result.changed) { choose(await resolveTarget(result.changed, signal)); show(null); setStep(3); report("来源文件已变化，已重新生成预览。请核对新内容后再次确认提交。"); return; }
      complete(result.submissionId);
    });
  }
  async function abandon() {
    await action(async signal => {
      const result = await attempt.current?.cancel(); signal.throwIfAborted(); attempt.current = null;
      if (result?.submissionId) complete(result.submissionId); else { show(null); setOpen(false); onAbandoned(); }
    });
  }
  function changeMode(next) { setMode(next); setSelection({}); setExisting(""); invalidate(); askSwitch(null); }
  const issueView = () => h("div", null, error && h("p", { role: "alert" }, error), h(AuthorIssues, { issues, busy, recheck: id => mode === "compose" && step === 2 ? void action(signal => id ? readSource(id, signal) : scan(signal)) : checkBundle() }));
  const title = ["选择插件", "准备版本", "检查并提交"][step - 1];
  return h("div", { className: "mp-author" },
    h("div", { className: "mp-section-heading" }, h("h2", { className: "mp-section-title" }, "插件投稿"), h(Button, { primary: true, onClick: () => setOpen(true) }, dirty ? "继续投稿" : "新建投稿")),
    h("p", { className: "mp-help" }, "一个原生 Bundle 对应一份投稿，组件随整包审核、授权和安装。"),
    historyError ? h("p", { role: "alert" }, "历史插件信息读取失败。", h(Button, { disabled: busy, onClick: () => void action(loadHistory) }, "重新读取历史")) : targets === null ? h("p", { role: "status" }, "正在读取历史插件…") :
      h("div", { className: "mp-history-grid" }, ...targets.map(row => h("article", { key: row.packageName, className: "mp-card" }, h("strong", null, row.name), h("code", null, row.packageName), h("small", null, row.highest ? "上一发布版 v" + row.highest : "尚未发布"),
        h(Button, { disabled: !!attempt.current || busy, onClick: () => row.pendingId ? onViewSubmission(row.pendingId) : !row.resourceId ? onResubmit(row.recordId) : selectTarget(row) }, row.pendingId ? "查看待审投稿" : row.resourceId ? "提交新版本" : "修改后重新提交")))),
    open && h(Dialog, { title: "新建投稿 · " + title, subtitle: "① 选择插件　→　② 准备版本　→　③ 检查并提交", busy, close: () => dirty ? show("discard") : setOpen(false), footer: [
      h(Button, { key: "cancel", disabled: busy || !!attempt.current, onClick: () => dirty ? show("discard") : setOpen(false) }, "取消"),
      step > 1 && h(Button, { key: "back", disabled: busy || !!attempt.current, onClick: () => setStep(step - 1) }, "上一步"),
      step === 1 ? h(Button, { key: "next", primary: true, disabled: busy || !target || !name.trim() || !!textError || !!pending, onClick: prepare }, "下一步：准备版本") :
        step === 2 ? h(Button, { key: "check", primary: true, disabled: busy || !!pending || (mode === "compose" ? !packageName || !version || !Object.keys(selection).length || !!missing.length : !existing), onClick: checkBundle }, busy ? "正在检查…" : "检查完整 Bundle") :
          h(Button, { key: "submit", primary: true, disabled: busy || !chosen || !newer || !!pending || !!textError || !name.trim() || !notes.trim() || !!attempt.current, onClick: confirm }, "提交审核"),
    ] },
      h("p", { className: "mp-step-label", role: "status" }, "第 " + step + " 步 / 共 3 步"),
      pending && h(Notice, { title: "此插件已有待审投稿" }, "请查看并撤回后再准备新版本。", h(Button, { onClick: () => { setOpen(false); onViewSubmission(pending.id); } }, "查看待审投稿")),
      step === 1 && h("section", null,
        h("label", null, "搜索历史插件", h("input", { value: search, onChange: e => setSearch(e.target.value), placeholder: "插件名称或原生包名" })),
        targets?.filter(row => (row.name + row.packageName).toLowerCase().includes(search.toLowerCase())).map(row => h(Button, { key: row.packageName, className: "mp-history-option", onClick: () => row.pendingId ? (setOpen(false), onViewSubmission(row.pendingId)) : !row.resourceId ? onResubmit(row.recordId) : selectTarget(row) }, row.name, " · ", row.packageName, target?.packageName === row.packageName && " ✓")),
        !targets?.length && !historyError && h("p", null, "还没有可复用的历史插件信息。"),
        h(Button, { onClick: () => selectTarget({ new: true }) }, "＋ 新建插件信息"),
        target && h("div", { className: "mp-author-grid" }, h("label", { className: "mp-wide" }, "插件展示名称", h("input", { value: name, placeholder: "填写展示给使用者的名称", onChange: e => setName(e.target.value) })),
          target.packageName && h("p", { className: "mp-wide mp-mono" }, "固定包名：", target.packageName),
          h("p", { className: "mp-help mp-wide" }, target.highest ? "上一发布版 v" + target.highest + "；本次填写新的版本号与说明。" : "展示名称可修改，选择来源不会覆盖。"),
          draftRecord?.reason && h(Notice, { title: "原审核意见" }, draftRecord.reason))),
      step === 2 && h("section", null,
        h("div", { className: "mp-mode" }, ...[["compose", "组合多个组件"], ["existing", "使用已有 Bundle"]].map(([key, text]) => h(Button, { key, primary: mode === key, disabled: busy, onClick: () => key !== mode && (chosen || Object.keys(selection).length || existing ? askSwitch(key) : changeMode(key)) }, text))),
        h("p", { className: "mp-help" }, "首次刷新自动检查前 32 个来源，其余可逐项读取。先在工作台构建来源。本页只读取实际发布文件，不执行构建或安装脚本。"),
        h(Button, { disabled: busy, onClick: () => { choose(null); void action(scan); } }, "刷新来源并检查"),
        limits && h("p", { className: "mp-help" }, "投稿限制：压缩包 " + formatPluginSize(limits.compressedBytes) + " · 解压后 " + formatPluginSize(limits.unpackedBytes) + " · 单文件 " + formatPluginSize(limits.fileBytes) + " · " + limits.files + " 文件"),
        mode === "compose" && h("div", { className: "mp-author-grid" }, h("label", null, "整包原生包名", h("input", { className: "mp-mono", value: packageName, disabled: busy, readOnly: !!target?.packageName, placeholder: "@team/contract-review", onChange: e => { setPackageName(e.target.value); invalidate(); } })), h("label", null, "整包版本", h("input", { value: version, disabled: busy, placeholder: "例如 1.1.0", onChange: e => { setVersion(e.target.value); invalidate(); } }))),
        target?.definition && !target.definition.composition && h(Notice, { title: "历史版本未记录组件来源" }, "已回填插件信息，请重新选择本次内容；不自动推测旧代码。"),
        mode === "compose" && missing.map(({projectId, entryId}) => h(Notice, { key: JSON.stringify([projectId, entryId]), title: "历史来源或组件缺失：" + projectId + (entryId ? " · " + entryId : "") }, "补齐来源后刷新，或明确移除此成员。", h(Button, { onClick: () => { setSelection(previous => { const next = { ...previous }; if (entryId !== undefined) { next[projectId] = next[projectId].filter(value => value !== entryId); if (!next[projectId].length) delete next[projectId]; } else delete next[projectId]; return next; }); invalidate(); } }, "从本次移除"))),
        projects.length === 0 && !busy && h(Empty, { title: "没有可选来源" }, "准备已声明 dsh.bundle 的构建项目后刷新。"),
        h("label", null, "搜索来源或组件", h("input", { value: sourceSearch, onChange: e => setSourceSearch(e.target.value), placeholder: "搜索不会清除已选内容" })),
        ...projects.filter(project => (displayName(project) + project.id + (sources[project.id]?.components.items.map(row => row.name).join(" ") ?? "")).toLowerCase().includes(sourceSearch.toLowerCase())).map(project => {
          const source = sources[project.id];
          return h("article", { key: project.id, className: "mp-card mp-source" }, h("strong", null, displayName(project)), h("small", null, project.id),
            mode === "existing" ? h(Button, { disabled: busy, primary: existing === project.id, onClick: () => { setExisting(project.id); invalidate(); } }, existing === project.id ? "已选择" : "选择此 Bundle") :
              !source ? h("div", null, h("p", null, "此来源尚未读取或检查未通过。"), h(Button, { disabled: busy, onClick: () => void action(signal => readSource(project.id, signal)) }, "读取 / 重新检查此来源")) : source.selectionMode === "unsupported" ? h("p", null, "此来源暂不能安全拆分组合，请切换「使用已有 Bundle」。") : h("div", null,
                h("p", null, source.packageName + " · v" + source.packageVersion),
                h("label", { className: "mp-check-row" }, h("input", { type: "checkbox", checked: !!selection[project.id], disabled: busy, onChange: () => toggleSource(project.id) }), source.selectionMode === "whole" ? "整体加入（保留关联声明）" : "选择此来源全部组件"),
                ...source.components.items.map((component, index) => h("label", { key: component.id ?? index, className: "mp-check-row" }, source.selectionMode === "entries" && h("input", { type: "checkbox", checked: !!selection[project.id]?.includes(component.id), disabled: busy, onChange: () => toggleSource(project.id, component.id) }),
                  h("span", null, h("strong", null, component.name), h("small", null, component.id + " · " + (component.defaultEnabled === null ? "条件启停" : component.defaultEnabled ? "默认开启" : "默认关闭")))))));
        }),
        mode === "compose" && h("p", { role: "status" }, "已选 " + Object.values(selection).reduce((sum, rows) => sum + rows.length, 0) + " 个组件，来自 " + Object.keys(selection).length + " 个来源。", ...Object.entries(selection).map(([id, entries]) => h("small", { key: id, className: "mp-cell-note" }, id + "：" + entries.join("、"))))),
      step === 3 && chosen && h("section", null,
        h("h3", null, name, " · v", chosen.packageVersion), h("code", null, chosen.packageName),
        h(BundleContents, { definition: chosen }),
        h(BundleChanges, { before: target?.new ? {complete:true,items:[]} : target?.definition?.components, after: chosen.components }),
        h("dl", { className: "mp-install-facts" }, h("dt", null, "DSH 兼容范围"), h("dd", null, chosen.dshRange), h("dt", null, "归档大小"), h("dd", null, formatPluginSize(chosen.size)), h("dt", null, "SHA-256"), h("dd", { className: "mp-hash" }, chosen.sha256)),
        h("details", null, h("summary", null, "包内文件 · " + chosen.files.length), h("ul", { className: "mp-files" }, ...chosen.files.map(file => h("li", { key: file.path }, h("code", null, file.path), h("small", null, formatPluginSize(file.size)))))),
        h("details", null, h("summary", null, "随包 npm 依赖 · " + (chosen.bundledDependencies?.length ?? 0)), ...(chosen.bundledDependencies ?? []).map(row => h("p", { key: row.name }, row.name + "@" + row.version))),
        h("details", null, h("summary", null, "固定企业资源 · " + (chosen.dependencies?.length ?? 0)), ...(chosen.dependencies ?? []).map(row => h("p", { key: row.resourceId }, row.kind + " · " + row.resourceId + " · " + row.versionId))),
        h("label", null, "本次更新说明", h("textarea", { value: notes, onChange: e => setNotes(e.target.value), placeholder: "说明本次功能变化、兼容性和使用影响" })),
        !newer && h("p", { role: "alert" }, "版本必须高于已发布的最高版本。")),
      registered && h(Notice, { title: "改为更新现有插件" }, "将以当前发布为比较基线，保留本次填写的名称、说明与来源。", h(Button, { disabled: busy, onClick: () => { setTarget({ packageName: registered.packageName, resourceId: registered.resourceId, highest: registered.highest, name: registered.current?.name, definition: registered.current?.definition }); setRegistered(null); choose(null); setStep(2); } }, "确认改为更新")),
      textError && h("p", { role: "alert" }, textError), busy && h("p", { role: "status" }, "正在检查，请稍候…"), issueView()),
    switchTo && h(Dialog, { title: "切换准备方式？", confirm: true, close: () => askSwitch(null), footer: [h(Button, { key: "cancel", onClick: () => askSwitch(null) }, "继续编辑"), h(Button, { key: "switch", primary: true, onClick: () => changeMode(switchTo) }, "确认切换")] }, h("p", null, "清空本次来源和预览，保留插件信息及更新说明。")),
    dialog === "discard" && h(Dialog, { title: "放弃本次投稿？", confirm: true, close: () => show(null), footer: [h(Button, { key: "keep", onClick: () => show(null) }, "继续编辑"), h(Button, { key: "drop", onClick: abandon }, "放弃投稿")] }, h("p", null, "未提交的选择和输入将清空。")),
    dialog === "confirm" && h(Dialog, { title: "提交此版本审核？", confirm: true, close: () => { attempt.current = null; show(null); }, footer: [h(Button, { key: "back", onClick: () => { attempt.current = null; show(null); } }, "取消"), h(Button, { key: "submit", primary: true, onClick: submit }, "确认提交")] },
      h("strong", null, name + " v" + chosen.packageVersion), h("p", null, chosen.packageName), h("p", null, "整包及 " + (chosen.components?.complete ? chosen.components.items.length : "已声明的") + " 个组件、依赖和说明将冻结为一份投稿。"), h("p", null, notes), h("p", null, chosen.resourceId ? "更新不会自动扩大已有授权。" : "首次审核后仍需管理员上架并配置组织授权。")),
    dialog === "progress" && h(Dialog, { title: "提交插件版本", confirm: true, busy, close: abandon, footer: !busy && [h(Button, { key: "cancel", disabled: busy, onClick: abandon }, "取消"), h(Button, { key: "retry", primary: true, disabled: busy, onClick: submit }, "核对原投稿")] }, h("p", { role: "status" }, progress), issueView()));
}
