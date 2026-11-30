import { Alert, Button, Descriptions, Space, Spin, Tabs, Typography } from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { OrganizationScope } from "@mothership/publications/web";
import { WorkDrawer, type BrowserApi } from "@mothership/ui";
import type { KnowledgeDocument, KnowledgeEntry, KnowledgeTextDraft } from "../contracts";
import type { KnowledgeAction } from "./actions";
import { DocumentPreview } from "./document-preview";
import { DocumentEditor } from "./document-editor";
import { DocumentList, DocumentOperationDialog, type DocumentOperation } from "./documents";
import { KnowledgeHistory } from "./history";
import { LibraryBasicDrawer } from "./library-editor";
import { AccessStatus, ConfigurationSummary, DocumentCounts, type NativeAction } from "./presentation";
import { KnowledgeSearch } from "./search";
import { knowledgeName, knowledgePath, upstreamProblem } from "./view";

export type KnowledgeTab = "details" | "documents" | "search" | "events";
type Child = { kind: "basic"; entry: KnowledgeEntry } | { kind: "add" } | { kind: "preview"; documentId: string; referenceId?: string }
  | { kind: "replace"; document: KnowledgeDocument } | ({ kind: "editText" } & KnowledgeTextDraft);

/** Keeps one library workspace mounted while temporarily displaying editors, grants, or confirmations. */
export function KnowledgeWorkspace({ api, resourceId, initialTab, hidden, serviceReady, serviceConfigured, nativeDisabled, onClose, onGrant, onAction, onNative }: {
  api: BrowserApi; resourceId: string; initialTab: KnowledgeTab; hidden: boolean; serviceReady: boolean; serviceConfigured: boolean; nativeDisabled: boolean;
  onClose: () => void; onGrant: (entry: KnowledgeEntry) => void;
  onAction: (entry: KnowledgeEntry, action: KnowledgeAction) => void; onNative: NativeAction;
}) {
  const client = useQueryClient();
  const [tab, setTab] = useState<KnowledgeTab>(initialTab);
  const [child, setChild] = useState<Child>();
  const [query, setQuery] = useState("");
  const [operation, setOperation] = useState<DocumentOperation>();
  const detail = useQuery({ queryKey: [knowledgePath, resourceId], staleTime: 0,
    queryFn: () => api<KnowledgeEntry>(`${knowledgePath}/${resourceId}`),
    refetchInterval: query => query.state.data?.maintenance ? 3000 : false });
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
    <WorkDrawer open={!hidden && !child} title={entry ? `知识库 · ${knowledgeName(entry)}` : "知识库"} onClose={onClose} size={1080}
      dirty={!!query.trim()} footer={null}>
      {detail.isPending ? <Spin/> : detail.error ? <Alert showIcon type="error" title={detail.error.message}
        action={<Button onClick={() => void detail.refetch()}>重试</Button>}/> : entry && <Space orientation="vertical" size={20} className="ms-full-width">
        <div className="knowledge-section-heading"><AccessStatus entry={entry}/><Space size={8} wrap>
          <Button onClick={() => void client.invalidateQueries({ queryKey: [knowledgePath] })} loading={detail.isFetching}>刷新</Button>
          <Button disabled={nativeDisabled || entry.upstreamStatus !== "ready"} onClick={() => onNative(entry.id)}>在 WeKnora 配置 ↗</Button>
        </Space></div>
        {problem && <Alert type="error" showIcon title={entry.upstreamStatus === "missing" ? "上游库不存在" : "连接异常"} description={problem}/>}
        {entry.maintenance && <Alert type="warning" showIcon title="资料维护中，整库暂不可检索" description="等待处理与一致性检查完成；未知或中断的操作请先到 WeKnora 核实，再通过操作记录恢复。"
          action={<Button onClick={() => setTab("events")}>查看操作与恢复</Button>}/>}
        <Tabs activeKey={tab} onChange={value => setTab(value as KnowledgeTab)} items={[
          { key: "details", label: "知识库详情", children: <Space orientation="vertical" size={24} className="ms-full-width">
            <div className="knowledge-panel"><div className="knowledge-section-heading"><Typography.Title level={5}>WeKnora 当前配置</Typography.Title>
              <Button disabled={!canEdit} onClick={() => setChild({ kind: "basic", entry })}>编辑名称与说明</Button></div>
              <Descriptions size="small" column={1} items={[
                { key: "name", label: "真实名称", children: entry.source?.name ?? "无法读取" },
                { key: "description", label: "用途说明", children: entry.source ? entry.source.description || "—" : "无法读取" },
                { key: "type", label: "知识库类型", children: entry.source?.type ?? "—" },
                { key: "documents", label: "资料状态", children: <DocumentCounts source={entry.source}/> },
              ]}/>
              {entry.source && <ConfigurationSummary configuration={entry.source.configuration}/>}
              <Typography.Paragraph className="knowledge-section" type="secondary">高级配置由 WeKnora 维护，返回此页面后重新读取。修改处理配置不会自动重解析旧资料；如有需要，请在原生后台重解析。</Typography.Paragraph>
            </div>
            <div className="knowledge-panel"><Typography.Title level={5}>平台访问</Typography.Title>
              <Descriptions size="small" column={1} items={[
                { key: "scope", label: "组织授权", children: <OrganizationScope api={api} organizationIds={entry.organizationIds}/> },
                { key: "enabled", label: "访问状态", children: <AccessStatus entry={entry}/> },
                { key: "id", label: "平台资源 ID", children: <span className="knowledge-break">{entry.id}</span> },
                { key: "nativeId", label: "上游知识库 ID", children: <span className="knowledge-break">{entry.source?.id ?? entry.versions[0]?.definition.knowledgeBaseId ?? "—"}</span> },
              ]}/>
              <Space wrap size={8} className="knowledge-section">
                <Button disabled={!serviceConfigured} onClick={() => onGrant(entry)}>组织授权</Button>
                <Button danger={entry.enabled} disabled={!serviceConfigured || !entry.enabled && (!canWrite || entry.maintenance)} onClick={() => onAction(entry, entry.enabled ? "disable" : "enable")}>{entry.enabled ? "停用平台访问" : "启用平台访问"}</Button>
                <Button danger disabled={!serviceConfigured || entry.maintenance} onClick={() => onAction(entry, "unlink")}>解除关联</Button>
              </Space>
              {entry.maintenance && <Typography.Paragraph type="warning">存在未完成资料操作，暂不能解除关联。请到操作记录核实并恢复；仍可停用平台访问或收窄授权。</Typography.Paragraph>}
              <Typography.Paragraph className="knowledge-section" type="secondary">授权与启停独立于原生配置。解除关联只撤销平台接入，不删除 WeKnora 资料。</Typography.Paragraph>
            </div>
          </Space> },
          { key: "documents", label: "资料管理", children: entry.upstreamStatus === "ready" ? <DocumentList api={api} entry={entry} canWrite={canEdit}
            onAdd={() => setChild({ kind: "add" })} onOpen={openDocument} onOperation={setOperation}/> : <Alert type="warning" title="恢复上游连接后可管理资料"/> },
          { key: "search", label: "检索测试", children: <KnowledgeSearch api={api} resourceId={resourceId} query={query} onQuery={setQuery} disabledReason={searchDisabled} onOpen={openDocument}/> },
          { key: "events", label: "操作记录", children: <KnowledgeHistory api={api} resourceId={resourceId} configured={serviceConfigured} onNative={onNative} nativeDisabled={nativeDisabled}/> },
        ]}/>
      </Space>}
    </WorkDrawer>
    {child?.kind === "basic" && <LibraryBasicDrawer api={api} entry={child.entry} canWrite={canEdit} onClose={() => setChild(undefined)}/>}
    {entry && child?.kind === "add" && <DocumentEditor api={api} entry={entry} canWrite={canEdit} onClose={() => setChild(undefined)}/>}
    {entry && child?.kind === "replace" && <DocumentEditor api={api} entry={entry} replace={child.document} canWrite={canEdit} onClose={backToPreview}/>}
    {entry && child?.kind === "editText" && <DocumentEditor api={api} entry={entry} editText={child} canWrite={canEdit} onClose={backToPreview}/>}
    {child?.kind === "preview" && <DocumentPreview key={`${child.documentId}:${child.referenceId ?? "current"}`} api={api} resourceId={resourceId} documentId={child.documentId} referenceId={child.referenceId} canWrite={canEdit}
      onShowCurrent={() => openDocument(child.documentId)}
      onClose={() => setChild(undefined)} onReplace={document => setChild({ kind: "replace", document })}
      onEdit={target => setChild({ kind: "editText", ...target })} onDelete={document => setOperation({ operation: "delete", documents: [document] })}
      onRetry={document => setOperation({ operation: "retry", documents: [document] })}/>}
    {operation && <DocumentOperationDialog api={api} resourceId={resourceId} operation={operation} onClose={() => setOperation(undefined)}
      onDeleted={ids => { if (child?.kind === "preview" && ids.includes(child.documentId)) setChild(undefined); }}/ >}
  </>;
}
