import { useT } from "@mothership/ui/i18n";
import { Alert, Button, Descriptions, Dropdown, Space, Spin, Tabs, Typography } from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { OrganizationScope, ResourceReferenceList, SystemResourceDrawer } from "@mothership/publications/web";
import type { ResourceReference } from "@mothership/publications/contracts";
import { FailureText, usePermissions, WorkDrawer, type BrowserApi } from "@mothership/ui";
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
  const t = useT();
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
  const searchDisabled = !serviceReady ? t("knowledge.knowledgeServiceNotReady") : problem ?? (entry?.maintenance ? t("knowledge.searchResumesAfterMaintenance")
    : !entry?.enabled ? t("knowledge.enablePlatformAccessFirst") : undefined);
  function openDocument(documentId: string, referenceId?: string) { setChild({ kind: "preview", documentId, referenceId }); }
  function backToPreview() {
    setChild(current => current?.kind === "replace" || current?.kind === "editText" ? { kind: "preview", documentId: current.document.id } : undefined);
  }
  return <>
    <SystemResourceDrawer open={!hidden && !child && !history} title={entry ? knowledgeName(entry) : t("common.knowledgeBases")}
      subtitle={entry?.source?.description || t("knowledge.weknoraManagesDocumentsAndAdvancedSettings")} status={entry && <AccessStatus entry={entry}/>}
      onClose={onClose} dirty={!!query.trim()} actions={entry && <Space size={8} wrap>
        {permissions["knowledge.write"] && <Button disabled={!canEdit} onClick={() => setChild({ kind: "basic", entry })}>{t("knowledge.editNameAndDescription2")}</Button>}
        {permissions["knowledge.native"] && <Button disabled={nativeDisabled || entry.upstreamStatus !== "ready"} onClick={() => onNative(entry.id)}>{t("knowledge.configureInWeknora")}</Button>}
        <Button loading={detail.isFetching} onClick={() => void client.invalidateQueries({ queryKey: [knowledgePath] })}>{t("common.refresh")}</Button>
        <Dropdown trigger={["click"]} menu={{ items: [
          ...(permissions["knowledge.enable"] ? [{ key: "enabled", label: entry.enabled ? t("knowledge.disableKnowledgeBase") : t("knowledge.enableKnowledgeBase"), danger: entry.enabled,
            disabled: !serviceConfigured || !entry.enabled && (!canWrite || entry.maintenance) }] : []),
          ...(permissions["knowledge.write"] ? [{ key: "unlink", label: t("knowledge.unlink"), danger: true, disabled: !serviceConfigured || entry.maintenance }] : []),
          { key: "history", label: t("common.activityLog") },
        ], onClick: ({ key }) => {
          if (key === "history") setHistory(true);
          else onAction(entry, key === "unlink" ? "unlink" : entry.enabled ? "disable" : "enable");
        } }}><Button>{t("common.more")}</Button></Dropdown>
      </Space>}>
      {detail.isPending ? <Spin/> : detail.error ? <Alert showIcon type="error" title={<FailureText failure={detail.error}/>}
        action={<Button onClick={() => void detail.refetch()}>{t("common.retry")}</Button>}/> : entry && <Space orientation="vertical" size={20} className="ms-full-width">
        {problem && <Alert type="error" showIcon title={entry.upstreamStatus === "missing" ? t("common.upstreamLibraryMissing") : t("common.connectionError")} description={problem}/>}
        {entry.maintenance && <Alert type="warning" showIcon title={t("knowledge.documentMaintenanceInProgressSearchPaused")}
          description={t("knowledge.resolvePendingOperationsBeforeUnlinkingYou")}
          action={<Button onClick={() => setHistory(true)}>{t("knowledge.viewOperationsAndRecovery")}</Button>}/>}
        <Tabs activeKey={selected} onChange={setTab} items={[
          { key: "details", label: t("knowledge.knowledgeBaseDetails"), children: <Space orientation="vertical" size={20} className="ms-full-width">
            <Descriptions bordered size="small" column={1} items={[
              { key: "name", label: t("knowledge.knowledgeBaseName"), children: entry.source?.name ?? t("knowledge.couldNotLoad") },
              { key: "description", label: t("common.purpose2"), children: entry.source ? entry.source.description || "—" : t("knowledge.couldNotLoad") },
              { key: "type", label: t("knowledge.libraryType"), children: entry.source?.type ?? "—" },
              { key: "documents", label: t("knowledge.documentStatus2"), children: <DocumentCounts source={entry.source}/> },
              { key: "id", label: t("knowledge.platformResourceId"), children: <span className="knowledge-break">{entry.id}</span> },
              { key: "nativeId", label: t("knowledge.upstreamLibraryId"), children: <span className="knowledge-break">{entry.source?.id ?? entry.versions[0]?.definition.knowledgeBaseId ?? "—"}</span> },
            ]}/>
            <div><Typography.Title level={5}>{t("knowledge.currentWeknoraSettings")}</Typography.Title>
              {entry.source && <ConfigurationSummary configuration={entry.source.configuration}/>}
              <Typography.Paragraph className="knowledge-section" type="secondary">{t("knowledge.manageAdvancedSettingsInWeknoraAnd")}</Typography.Paragraph>
            </div>
          </Space> },
          { key: "documents", label: t("knowledge.documents2"), children: entry.upstreamStatus === "ready" ? <DocumentList api={api} entry={entry} canWrite={canEdit}
            onAdd={() => setChild({ kind: "add" })} onOpen={openDocument} onOperation={setOperation}/> : <Alert type="warning" title={t("knowledge.reconnectUpstreamToManageDocuments")}/> },
          { key: "search", label: t("knowledge.testSearch"), children: <KnowledgeSearch api={api} resourceId={resourceId} query={query} onQuery={setQuery} disabledReason={searchDisabled} onOpen={openDocument}/> },
          { key: "access", label: t("common.accessAndReferences"), children: <Space orientation="vertical" size={16} className="ms-full-width">
            <Descriptions bordered size="small" column={1} items={[
              { key: "scope", label: t("common.access"), children: <Space wrap><OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/>{permissions["knowledge.grant"] && <Button type="link" size="small" disabled={!serviceConfigured || !detail.isSuccess || detail.fetchStatus !== "idle"} onClick={() => onGrant(entry)}>{t("common.editAccess")}</Button>}</Space> },
              { key: "default", label: t("common.defaultRules"), children: t("knowledge.newResourcesStartWithNoGrants") },
              { key: "status", label: t("common.resourceStatus"), children: <><AccessStatus entry={entry}/>{t("knowledge.manageActivationAndAccessSeparately")}</> },
              { key: "impact", label: t("common.revocationImpact"), children: t("common.administratorsReviewAffectedOrganizationsUsersAnd") },
            ]}/>
            {permissions["knowledge.grant"] && permissions["extension.bindPolicy"] && <GroupPolicy api={api} entry={entry}/>}
            <Typography.Title level={5}>{t("common.currentReferences")}</Typography.Title>
            {references.isPending ? <Spin/> : references.error ? <Alert type="error" title={<FailureText failure={references.error}/>} action={<Button onClick={() => void references.refetch()}>{t("common.retry")}</Button>}/>
              : <ResourceReferenceList api={api} references={references.data ?? []}/>}
          </Space> },
          ...extras,
        ]}/>
      </Space>}
    </SystemResourceDrawer>
    {history && <WorkDrawer open={!hidden && !child} title={t("knowledge.activityLog", { value: entry ? knowledgeName(entry) : t("common.knowledgeBases") })} onClose={() => setHistory(false)} footer={null} size={960}>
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
