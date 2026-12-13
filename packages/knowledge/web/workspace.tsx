import { Alert, Button, Descriptions, Dropdown, Space, Spin, Tabs, Typography } from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { OrganizationScope, ResourceReferenceList, SystemResourceDrawer } from "@mothership/publications/web";
import type { ResourceReference } from "@mothership/publications/contracts";
import { usePermissions, WorkDrawer, type BrowserApi } from "@mothership/ui";
import type { KnowledgeDocument, KnowledgeEntry, KnowledgeTextDraft } from "../contracts";
import type { KnowledgeAction } from "./actions";
import { DocumentPreview } from "./document-preview";
import { DocumentEditor } from "./document-editor";
import { DocumentList, DocumentOperationDialog, type DocumentOperation } from "./documents";
import { KnowledgeHistory } from "./history";
import { GroupPolicy } from "./group-policy";
import { LibraryBasicDrawer } from "./library-editor";
import { AccessStatus, ConfigurationSummary, DocumentCounts, type NativeAction } from "./presentation";
import { KnowledgeSearch } from "./search";
import { knowledgeName, knowledgePath, upstreamProblem } from "./view";

export type KnowledgeTab = "details" | "documents" | "search" | "access";
type Child = { kind: "basic"; entry: KnowledgeEntry } | { kind: "add" } | { kind: "preview"; documentId: string; referenceId?: string }
  | { kind: "replace"; document: KnowledgeDocument } | ({ kind: "editText" } & KnowledgeTextDraft);

/** Uses the shared resource details shell and keeps underlying work intact while a child drawer is open. */
export function KnowledgeWorkspace({ detailTabs, api, resourceId, initialTab, hidden, serviceReady, serviceConfigured, nativeDisabled, onClose, onGrant, onAction, onNative }: {
  detailTabs?: (id: string) => { key:string; label:string; children:React.ReactNode }[];
  api: BrowserApi; resourceId: string; initialTab: KnowledgeTab; hidden: boolean; serviceReady: boolean; serviceConfigured: boolean; nativeDisabled: boolean;
  onClose: () => void; onGrant: (entry: KnowledgeEntry) => void;
  onAction: (entry: KnowledgeEntry, action: KnowledgeAction) => void; onNative: NativeAction;
}) {
  const permissions = usePermissions();
  const client = useQueryClient();
  const [tab, setTab] = useState<string>(initialTab);
  const extras = detailTabs?.(resourceId) ?? [];
  const selected = tab.startsWith("extension:") && !extras.some(t => t.key === tab) ? "details" : tab;
  const [child, setChild] = useState<Child>();
  const [history, setHistory] = useState(false);
  const [query, setQuery] = useState("");
  const [operation, setOperation] = useState<DocumentOperation>();
  const detail = useQuery({ queryKey: [knowledgePath, resourceId], staleTime: 0,
    queryFn: () => api<KnowledgeEntry>(`${knowledgePath}/${resourceId}`),
    refetchInterval: query => query.state.data?.maintenance ? 3000 : false });
  const references = useQuery({ queryKey: [knowledgePath, resourceId, "references"], enabled: tab === "access", staleTime: 0,
    queryFn: () => api<ResourceReference[]>(`${knowledgePath}/${resourceId}/references`) });
  const entry = detail.data;
  const problem = entry && upstreamProblem(entry);
  const canWrite = serviceReady && !!entry && entry.upstreamStatus === "ready" && !detail.isError;
  const canEdit = canWrite && !entry?.maintenance;
  const searchDisabled = !serviceReady ? "知识库服务尚未就绪。" : problem ?? (entry?.maintenance ? "知识库正在维护，恢复后可继续检索。"
    : !entry?.enabled ? "平台访问未启用，请先启用。" : undefined);
  function openDocument(documentId: string, referenceId?: string) { setChild({ kind: "preview", documentId, referenceId }); }
  function backToPreview() {
    setChild(current => current?.kind === "replace" || current?.kind === "editText" ? { kind: "preview", documentId: current.document.id } : undefined);
  }
  return <>
    <SystemResourceDrawer open={!hidden && !child && !history} title={entry ? knowledgeName(entry) : "知识库"}
      subtitle={entry?.source?.description || "资料与高级配置由 WeKnora 维护"} status={entry && <AccessStatus entry={entry}/>}
      onClose={onClose} dirty={!!query.trim()} actions={entry && <Space size={8} wrap>
        {permissions["knowledge.write"] && <Button disabled={!canEdit} onClick={() => setChild({ kind: "basic", entry })}>编辑名称与说明</Button>}
        {permissions["knowledge.native"] && <Button disabled={nativeDisabled || entry.upstreamStatus !== "ready"} onClick={() => onNative(entry.id)}>在 WeKnora 配置 ↗</Button>}
        <Button loading={detail.isFetching} onClick={() => void client.invalidateQueries({ queryKey: [knowledgePath] })}>刷新</Button>
        <Dropdown trigger={["click"]} menu={{ items: [
          ...(permissions["knowledge.enable"] ? [{ key: "enabled", label: entry.enabled ? "停用知识库" : "启用知识库", danger: entry.enabled,
            disabled: !serviceConfigured || !entry.enabled && (!canWrite || entry.maintenance) }] : []),
          ...(permissions["knowledge.write"] ? [{ key: "unlink", label: "解除关联", danger: true, disabled: !serviceConfigured || entry.maintenance }] : []),
          { key: "history", label: "操作记录" },
        ], onClick: ({ key }) => {
          if (key === "history") setHistory(true);
          else onAction(entry, key === "unlink" ? "unlink" : entry.enabled ? "disable" : "enable");
        } }}><Button>更多</Button></Dropdown>
      </Space>}>
      {detail.isPending ? <Spin/> : detail.error ? <Alert showIcon type="error" title={detail.error.message}
        action={<Button onClick={() => void detail.refetch()}>重试</Button>}/> : entry && <Space orientation="vertical" size={20} className="ms-full-width">
        {problem && <Alert type="error" showIcon title={entry.upstreamStatus === "missing" ? "上游库不存在" : "连接异常"} description={problem}/>}
        {entry.maintenance && <Alert type="warning" showIcon title="资料维护中，整库暂不可检索"
          description="存在未完成资料操作，暂不能解除关联。仍可停用或收窄授权；未知或中断的操作请先核实原生结果。"
          action={<Button onClick={() => setHistory(true)}>查看操作与恢复</Button>}/>}
        <Tabs activeKey={selected} onChange={setTab} items={[
          { key: "details", label: "知识库详情", children: <Space orientation="vertical" size={20} className="ms-full-width">
            <Descriptions bordered size="small" column={1} items={[
              { key: "name", label: "知识库名称", children: entry.source?.name ?? "无法读取" },
              { key: "description", label: "用途说明", children: entry.source ? entry.source.description || "—" : "无法读取" },
              { key: "type", label: "知识库类型", children: entry.source?.type ?? "—" },
              { key: "documents", label: "资料状态", children: <DocumentCounts source={entry.source}/> },
              { key: "id", label: "平台资源 ID", children: <span className="knowledge-break">{entry.id}</span> },
              { key: "nativeId", label: "上游知识库 ID", children: <span className="knowledge-break">{entry.source?.id ?? entry.versions[0]?.definition.knowledgeBaseId ?? "—"}</span> },
            ]}/>
            <div><Typography.Title level={5}>WeKnora 当前配置</Typography.Title>
              {entry.source && <ConfigurationSummary configuration={entry.source.configuration}/>}
              <Typography.Paragraph className="knowledge-section" type="secondary">高级配置在 WeKnora 维护，返回后重新读取；修改处理配置不会自动重解析旧资料。</Typography.Paragraph>
            </div>
          </Space> },
          { key: "documents", label: "资料管理", children: entry.upstreamStatus === "ready" ? <DocumentList api={api} entry={entry} canWrite={canEdit}
            onAdd={() => setChild({ kind: "add" })} onOpen={openDocument} onOperation={setOperation}/> : <Alert type="warning" title="恢复上游连接后可管理资料"/> },
          { key: "search", label: "检索测试", children: <KnowledgeSearch api={api} resourceId={resourceId} query={query} onQuery={setQuery} disabledReason={searchDisabled} onOpen={openDocument}/> },
          { key: "access", label: "授权与引用", children: <Space orientation="vertical" size={16} className="ms-full-width">
            <Descriptions bordered size="small" column={1} items={[
              { key: "scope", label: "使用授权", children: <Space wrap><OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/>{permissions["knowledge.grant"] && <Button type="link" size="small" disabled={!serviceConfigured} onClick={() => onGrant(entry)}>修改授权</Button>}</Space> },
              { key: "default", label: "默认规则", children: "新资源默认无授权；管理员仍可管理与测试。全部组织包含以后新增的启用组织。" },
              { key: "status", label: "资源状态", children: <><AccessStatus entry={entry}/>启停与使用授权分别管理。</> },
              { key: "impact", label: "撤权影响", children: "收窄授权前列出受影响的组织、用户与受影响的引用，再由管理员确认。" },
            ]}/>
            {permissions["knowledge.grant"] && permissions["extension.bindPolicy"] && <GroupPolicy api={api} entry={entry}/>}
            <Typography.Title level={5}>当前引用</Typography.Title>
            {references.isPending ? <Spin/> : references.error ? <Alert type="error" title={references.error.message} action={<Button onClick={() => void references.refetch()}>重试</Button>}/>
              : <ResourceReferenceList api={api} references={references.data ?? []}/>}
          </Space> },
          ...extras,
        ]}/>
      </Space>}
    </SystemResourceDrawer>
    {history && <WorkDrawer open={!hidden && !child} title={`操作记录 · ${entry ? knowledgeName(entry) : "知识库"}`} onClose={() => setHistory(false)} footer={null} size={960}>
      <KnowledgeHistory api={api} resourceId={resourceId} configured={serviceConfigured} onNative={onNative} nativeDisabled={nativeDisabled}/>
    </WorkDrawer>}
    {child?.kind === "basic" && <LibraryBasicDrawer api={api} entry={child.entry} canWrite={canEdit} onClose={() => setChild(undefined)}/>}
    {entry && child?.kind === "add" && <DocumentEditor api={api} entry={entry} canWrite={canEdit} onClose={() => setChild(undefined)}/>}
    {entry && child?.kind === "replace" && <DocumentEditor api={api} entry={entry} replace={child.document} canWrite={canEdit} onClose={backToPreview}/>}
    {entry && child?.kind === "editText" && <DocumentEditor api={api} entry={entry} editText={child} canWrite={canEdit} onClose={backToPreview}/>}
    {child?.kind === "preview" && <DocumentPreview key={`${child.documentId}:${child.referenceId ?? "current"}`} api={api} resourceId={resourceId} documentId={child.documentId} referenceId={child.referenceId} canWrite={canEdit}
      onShowCurrent={() => openDocument(child.documentId)} onClose={() => setChild(undefined)} onReplace={document => setChild({ kind: "replace", document })}
      onEdit={target => setChild({ kind: "editText", ...target })} onDelete={document => setOperation({ operation: "delete", documents: [document] })}
      onRetry={document => setOperation({ operation: "retry", documents: [document] })}/>}
    {operation && <DocumentOperationDialog api={api} resourceId={resourceId} operation={operation} onClose={() => setOperation(undefined)}
      onDeleted={ids => { if (child?.kind === "preview" && ids.includes(child.documentId)) setChild(undefined); }}/ >}
  </>;
}
