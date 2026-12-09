import { createElement as h, useState } from "react";
import { createRoot } from "react-dom/client";
import { AuthorForm } from "../image/plugins/views/author.mjs";
import { Submissions } from "../image/plugins/views/submissions.mjs";
import { Catalog } from "../image/plugins/views/catalog.mjs";
import { InstalledActions } from "../image/plugins/views/installed.mjs";
import { AuthorIssues } from "../image/plugins/views/author-issues.mjs";
import { marketStyles } from "../image/plugins/styles.mjs";

const parameters = new URLSearchParams(location.search);
let language = parameters.get("language") ?? "zh", localeRevision = 0;
const localeListeners = new Set();
const locale = {
  getSnapshot: () => ({ revision: localeRevision }),
  subscribe: listener => { localeListeners.add(listener); return () => localeListeners.delete(listener); },
  resolveText: text => typeof text === "string" ? text : text[language] ?? text.en ?? Object.values(text)[0],
};
globalThis.__setAuthorLocale = value => { language = value; localeRevision++; for (const listener of localeListeners) listener(); };
const id = "10000000-0000-4000-8000-000000000001";
const versionId = "20000000-0000-4000-8000-000000000001";
const preview = {
  projectId: parameters.has("multipleProjects") ? "installed/@team/weekly-helper" : "weekly", name: "工作周报助手", packageName: "@team/weekly-helper", packageVersion: "1.1.0",
  components: { complete: true, items: [{id:"weekly", name:"周报生成", moduleName:"@team/weekly-helper",packageName:"@team/weekly-helper",packageVersion:"1.1.0",defaultEnabled:true,patch:"cordis.patch.yml",entryFile:"dist/host.mjs",configSha256:"a".repeat(64)}] },
  bundledDependencies: [], dependencies: [],
  dshRange: ">=0.2.2-rc.5 <0.3.0", size: 2516582, sha256: "a".repeat(64),
  files: [{ path: "package.json", size: 384 }, { path: "cordis.patch.yml", size: 220 }, { path: "dist/host.mjs", size: 2097152 }, { path: "dist/client.js", size: 262144 }],
};
const row = { resourceId: id, versionId, current: true, reason: "allowed", name: preview.name, packageName: preview.packageName,
  packageVersion: preview.packageVersion, publishedAt: "2026-12-05T06:00:00Z", notes: "增加 Markdown 导出操作，优化长标题换行。",
  definition: { sha256: preview.sha256, description: "按项目整理本周进展、问题与下周计划，生成可分享的工作周报。", dshRange: preview.dshRange, bundledDependencies: [] } };
const records = parameters.has("historyChoices") ? ["withdrawn", "published", "published"].map((status, i) => ({
  ...row, id: "40000000-0000-4000-8000-00000000000" + i,
  resourceId: i ? "10000000-0000-4000-8000-00000000000" + i : null,
  name: ["已撤回组合", "已发布插件二", "已发布插件三"][i], packageName: ["@team/withdrawn-bundle", "@team/plugin-two", "@team/plugin-three"][i],
  packageVersion: "1.0.0", notes: i ? "已发布说明" : "撤回后继续修改的说明", status, revision: 1, submittedAt: row.publishedAt,
  definition: { ...preview, composition: [{ projectId: "weekly", entryIds: ["weekly"] }] },
})) : parameters.has("records") ? (parameters.has("pending") ? ["pending", "published", "rejected", "withdrawn"] : ["published", "rejected", "withdrawn"]).map((status, i) => ({
  ...row, id: "40000000-0000-4000-8000-00000000000" + i, packageVersion: "1.0." + i,
  submittedAt: row.publishedAt, status, revision: 1, reason: status === "rejected" ? "请补充新增功能的使用说明。" : null,
})) : [];
const catalogRows = parameters.has("longCatalog") ? [
  { ...row, name: "文件预览（增强版）", packageName: "@local/file-preview-plus", definition: { ...row.definition, description: "在浏览器中预览文档、选择文字并引用到对话。" } },
  { ...row, resourceId: "10000000-0000-4000-8000-000000000002", name: "工作区文件（增强版）", packageName: "@local/workspace-files-plus", definition: { ...row.definition, description: ("A fuller file page for the right Sidebar. Select files, download folders, upload files, rename and move items. 工作区文件支持多选、拖动与文件预览。\n").repeat(12) + "完整描述末尾" } },
] : [row];
let uploadState="uploading", confirmedFields, confirmedPreview;
let submissionReads = 0;
const api = {
  authorTargets: async () => parameters.has("historyChoices") ? records.map(record => ({ packageName: record.packageName, name: record.name, recordId: record.id, highest: record.resourceId ? "1.0.0" : null, resourceId: record.resourceId, pendingId: null, definition: record.definition })) : parameters.has("records") ? [{packageName: preview.packageName,name:"我的自定义周报",recordId:records.find(row=>row.status==="published").id,highest:"1.0.0",resourceId:id,pendingId:parameters.has("pending")?records[0].id:null,definition:preview}] : [],
  currentBinding: () => "visual-fixture",
  submissions: async () => {
    if (++submissionReads > 1) {
      if (parameters.has("pauseOnReturn")) await new Promise(resolve => { globalThis.finishCatalogRead = resolve; });
      if (parameters.has("denyOnReturn")) throw { status: 403 };
      if (parameters.has("withdrawOnReturn")) records[0] = { ...records[0], status: "withdrawn" };
    }
    return records;
  },
  submission: async id => records.find(row => row.id === id),
  target: async () => parameters.has("existingTarget") ? ({resourceId:id,highest:"1.0.0",current:{name:"已有名称",definition:preview}}) : ({ resourceId: null, highest: null }),
  intent: async fields => {
    confirmedFields=fields;
    if(!parameters.has("uploadDiagnostic")&&!parameters.has("uploadSuccess")) throw Error("Visual fixture only");
    uploadState="uploading";
    return {id:"50000000-0000-4000-8000-000000000001",token:"A".repeat(43),status:uploadState};
  },
  uploadStatus: async () => {
    if(globalThis.__uploadReady){
      const submissionId="60000000-0000-4000-8000-000000000001";
      if(!records.some(record=>record.id===submissionId))records.push({...row,id:submissionId,name:confirmedFields?.name??row.name,packageName:confirmedFields?.packageName??preview.packageName,packageVersion:confirmedFields?.packageVersion??preview.packageVersion,status:"pending",revision:1,notes:confirmedFields?.notes??"上传前检查失败后保留说明。",submittedAt:row.publishedAt,reason:null,definition:confirmedPreview??preview});
      return {status:"ready",claimed:true,submissionId};
    }
    return {status:uploadState,claimed:parameters.has("claimedUpload")||!!globalThis.__claimUpload};
  },
  abandon: async () => {
    if(globalThis.__claimUpload)throw {status:409};
    if(parameters.has("uncertainAbandon"))throw {status:503};
    uploadState="invalid";
    return {status:uploadState};
  },
  withdraw: async record => { const current = records.find(row => row.id === record.id); if (current) { current.status = "withdrawn"; current.revision++; } return current; },
  catalog: async () => parameters.has("empty") ? [] : catalogRows,
  installed: async () => [],
  version: async resourceId => catalogRows.find(item => item.resourceId === resourceId) ?? row,
  history: async resourceId => [catalogRows.find(item => item.resourceId === resourceId) ?? row, { ...row, versionId: "20000000-0000-4000-8000-000000000002", packageVersion: "1.0.0", current: false, notes: "首个发布版本。" }],
};
const connection = { generation: { getSnapshot: () => true, subscribe: () => () => {} } };
let memory = {};
const draft = { get: () => memory, clear: () => { memory = {}; } };
const remote = async (method, input) => {
  if (method === "limits") return { compressedBytes: 104857600, unpackedBytes: 268435456, fileBytes: 52428800, files: 5000 };
  if (method === "projects") return parameters.has("empty") ? [] : parameters.has("multipleProjects")
    ? ["@team/weekly-helper", "@local/file-preview-plus"].map(name => ({ id: "installed/" + name, label: name, location: "已安装原生包",
      displayTitle: name === "@team/weekly-helper" ? { zh: "工作周报助手", en: "Weekly helper" } : { zh: "文档预览（增强）", en: "Document preview (enhanced)" } }))
    : [{ id: "weekly", label: "工作周报助手", location: "/data/workspace/weekly-helper" }];
  if (method === "source" && parameters.has("sourceFailures")) throw {code:"missing-entry",diagnostic:{rule:"missing-file",file:"host.mjs",reference:"./missing.mjs",line:2,column:3}};
  if (method === "source") return {...preview,projectId:input.projectId,selectionMode:parameters.get("sourceMode") === "whole" ? "whole" : "entries",components:{complete:true,items:Array.from({length:parameters.has("twoEntries")?2:1},(_,index)=>({...preview.components.items[0],id:index?"second":input.projectId===preview.projectId?"weekly":"extra",moduleName:input.projectId,name:index?"第二个组件":input.projectId===preview.projectId?"周报生成":"文件预览"}))}};
  if (method === "compose") return confirmedPreview = {...preview,packageName:input.composition.target.packageName,packageVersion:input.composition.target.packageVersion,compositionInput:structuredClone(input.composition),components:{complete:true,items:input.composition.sources.flatMap(source=>source.entryIds.map(entry=>({...preview.components.items[0],id:entry,name:entry})))}};
  if (method === "preview") {
    if (parameters.has("delayPreview")) await new Promise(resolve => setTimeout(() => { globalThis.__previewFinished=true; resolve(); }, 500));
    const problem=parameters.get("projectError");
    if (["client-native-import", "missing-dependency"].includes(problem) && (!parameters.has("multipleProjects") || input.projectId === "installed/@local/file-preview-plus")) {
      if (parameters.has("fixedOnRetry") && remote.checked) return preview;
      remote.checked=true;
      throw {code:"open-dependency",diagnostic:{rule:problem,file:problem==="client-native-import"?"client.js":"package.json",...(problem==="client-native-import"?{line:168,column:30}:{reference:"@team/notes"})}};
    }
    if (["unknown-project", "dsh-version"].includes(parameters.get("projectError"))) throw { code: parameters.get("projectError") };
    return preview;
  }
  if(method==="upload"&&parameters.has("uploadSuccess")){globalThis.__uploadReady=true;return {submissionId:"60000000-0000-4000-8000-000000000001"};}
  if(method==="upload"&&parameters.has("uploadDiagnostic"))throw {code:"open-dependency",diagnostic:{rule:"client-native-import",file:"client.js",line:168,column:30}};
  if(method==="reconcile"&&(parameters.has("claimedUpload")||globalThis.__claimUpload))throw {status:503};
  throw Error("Visual fixture does not upload or install packages");
};
let localPresent = parameters.has("local") && parameters.get("local") !== "missing";
globalThis.__removeLocalPackage = () => { localPresent = false; };
const actions = {
  resolveManaged: async () => {
    globalThis.__ownershipRequests = (globalThis.__ownershipRequests ?? 0) + 1;
    if (!globalThis.__ownershipResolved)
      await new Promise(resolve => { globalThis.__completeOwnership = () => { globalThis.__ownershipResolved = true; resolve(); }; });
    if (globalThis.__ownershipError || parameters.get("ownership") === "error") throw Error("Ownership temporarily unavailable");
    return parameters.get("ownership") === "enterprise" ? { policy: "allowed", observed: "running", nativeEnabled: true } : null;
  },
  install: async () => {
    if (!parameters.has("installProgress")) throw Error("Visual preview only");
    localPresent = true;
    return new Promise(resolve => { globalThis.__finishInstallation = () => resolve({ observed: "running", policy: "allowed" }); });
  },
  inventory: async () => {
    if (parameters.get("local") === "error") throw Error("Native inventory unavailable");
    if ((!parameters.has("local") && !parameters.has("installProgress")) || !localPresent) return [];
    return [{ packageName: catalogRows[0].packageName, packageVersion: parameters.has("installProgress") ? row.packageVersion : "1.3.0", enabled: !parameters.has("shared"), running: true,
      observed: parameters.has("shared") ? "unknown" : "running", runningVia: parameters.has("shared") ? ["@ly/workspace-file-plus"] : [] }];
  },
};
function PreviewAuthor(props) { return h(AuthorForm, { ...props, locale, remote }); }
function App() {
  const [tab, setTab] = useState(parameters.get("tab") ?? "submissions");
  if (tab === "diagnostics") {
    const patchIssue = { scope: "source", code: "open-dependency", projectId: "installed/@mothership/dsh-peri", packageName: "@mothership/dsh-peri", packageVersion: "0.4.0",
      diagnostic: { rule: "invalid-patch-module", file: "patch.json", line: 2, column: 29, reference: "./src/host-driver.js" } };
    const loaderIssue = { scope: "source", code: "open-dependency", projectId: "installed/@local/file-preview-plus", packageName: "@local/file-preview-plus",
      diagnostic: { rule: "unsupported-module-loader", file: "client.viewer.js", line: 5, column: 352 } };
    const cases = { patch: [patchIssue], loader: [loaderIssue], multiple: [patchIssue, loaderIssue] };
    return h("div", { className: "ms-plugin-market" }, h(AuthorIssues, { issues: cases[parameters.get("diagnostic")] ?? cases.patch,
      context: { name: "Peri", packageName: "@mothership/dsh-peri", packageVersion: "0.4.0" }, recheck() {} }));
  }
  if (tab === "installed") return h("div", null, h("h3", null, "原生插件详情 · 标签归属检查"),
    h(InstalledActions, { subject: { pkg: { name: preview.packageName } }, actions, connection }));
  return h("div", null,
    h("nav", { className: "preview-tabs", "aria-label": "扩展内容预览" }, ...[["catalog", "企业插件"], ["submissions", "我的投稿"]].map(([id, label]) =>
      h("button", { key: id, "aria-pressed": id === tab, onClick: () => setTab(id) }, label))),
    tab === "catalog" ? h(Catalog, { api, connection, actions })
      : h(Submissions, { api, connection, AuthorForm: PreviewAuthor, authorDraft: draft }));
}
const style = document.createElement("style");
style.textContent = marketStyles;
document.head.append(style);
createRoot(document.querySelector("#app")).render(h(App));
