import { MessageError, errorMessage, useIssue, useT } from "@mothership/ui/i18n";
import { Alert, Button, Input, Select, Space, Table, Typography, message } from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { OrganizationScope } from "@mothership/publications/web";
import { FailureText, usePermissions, PageHeader, type BrowserApi } from "@mothership/ui";
import type { KnowledgeEntry, KnowledgeServiceStatus } from "../contracts";
import { KnowledgeActionDialog, type KnowledgeAction } from "./actions";
import { LibraryCreateDrawer, type LibraryCreationAttempt } from "./library-editor";
import { KnowledgeGrantDrawer } from "./grants";
import { AccessStatus, DocumentCounts, ServiceDrawer } from "./presentation";
import { filteredEntries, knowledgeName, knowledgePath } from "./view";
import { KnowledgeWorkspace, type KnowledgeTab } from "./workspace";
import "./knowledge.css";

/** Manages system libraries; organization filtering only selects authorization audiences. */
export function KnowledgePage({ api, detailTabs }: { api: BrowserApi; detailTabs?: (id: string) => { key:string; label:string; children:React.ReactNode }[] }) {
  const t = useT();
  const permissions = usePermissions();
  const client = useQueryClient();
  const [messages, messageHolder] = message.useMessage();
  const [search, setSearch] = useState("");
  const [organizationId, setOrganizationId] = useState("");
  const [workspace, setWorkspace] = useState<{ id: string; tab: KnowledgeTab }>();
  const [creating, setCreating] = useState<"create" | "associate">();
  const [creationAttempt, setCreationAttempt] = useState<LibraryCreationAttempt>();
  const [grant, setGrant] = useState<KnowledgeEntry>();
  const [pending, setPending] = useState<{ entry: KnowledgeEntry; action: KnowledgeAction }>();
  const [serviceOpen, setServiceOpen] = useState(false);
  const [nativeBusy, setNativeBusy] = useState(false);
  const [nativeError, setNativeError] = useIssue();
  const service = useQuery({ queryKey: [knowledgePath, "service"], queryFn: () => api<KnowledgeServiceStatus>(`${knowledgePath}/service`) });
  const entries = useQuery({ queryKey: [knowledgePath], queryFn: () => api<KnowledgeEntry[]>(knowledgePath),
    refetchInterval: query => query.state.data?.some(entry => entry.maintenance || (entry.source?.documents?.processing ?? 0) > 0) ? 4000 : false });
  const organizations = useQuery({ queryKey: ["organizations"], queryFn: () => api<{ id: string; name: string; active: boolean }[]>("/api/organizations") });
  const serviceConfigured = service.data?.configured === true;
  const serviceReady = serviceConfigured && service.data?.state === "ready";
  const nativeDisabled = !serviceReady || nativeBusy;
  const visible = filteredEntries(entries.data ?? [], search, organizationId);
  const reload = () => client.invalidateQueries({ queryKey: [knowledgePath] });
  useEffect(() => {
    // Native configuration may change while a platform form is open; never reset that form on focus.
    const focus = () => { void client.invalidateQueries({ queryKey: [knowledgePath] }); };
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, [client]);
  async function openNative(id?: string) {
    if (nativeDisabled) return;
    const tab = window.open("about:blank", "_blank");
    if (!tab) { void messages.error(t("knowledge.popUpBlockedAllowPopUps")); return; }
    tab.opener = null;
    setNativeBusy(true);
    setNativeError(undefined);
    try {
      const { url } = await api<{ url: string }>(id ? `${knowledgePath}/${id}/native` : `${knowledgePath}/native`, "POST");
      const destination = new URL(url, window.location.href);
      if (!["http:", "https:"].includes(destination.protocol)) throw new MessageError("knowledge.invalidRedirectFromTheAdminPortal");
      tab.location.replace(destination.href);
    } catch (error) {
      tab.close();
      const text = error instanceof Error ? errorMessage(error) : t("knowledge.couldNotOpenAdminPortal");
      setNativeError(error instanceof Error ? error : "knowledge.couldNotOpenAdminPortal");
      void messages.error(text);
    } finally { setNativeBusy(false); }
  }
  function open(id: string, tab: KnowledgeTab) { setWorkspace({ id, tab }); }
  return <section className="ms-page">
    {messageHolder}
    <PageHeader title={t("common.knowledgeBases")} description={t("knowledge.platformAllOrganizationsWeknoraManagesDocuments")}
      extra={<Space size={8} wrap>
        <Button onClick={() => setServiceOpen(true)}>{t("knowledge.serviceStatus")}</Button>
        {permissions["knowledge.write"] && permissions["knowledge.publish"] && <Button disabled={!serviceReady} onClick={() => setCreating("associate")}>{t("knowledge.linkExistingLibrary")}</Button>}
        {permissions["knowledge.write"] && permissions["knowledge.publish"] && <Button type="primary" disabled={!serviceReady && !creationAttempt} onClick={() => setCreating("create")}>{t("knowledge.createKnowledgeBase")}</Button>}
      </Space>}/>
    {service.error && <Alert className="knowledge-section" type="error" showIcon title={<FailureText failure={service.error}/>}
      action={<Button onClick={() => void service.refetch()}>{t("knowledge.retryStatusCheck")}</Button>}/>}
    {service.data && service.data.state !== "ready" && <Alert className="knowledge-section" showIcon type={service.data.configured ? "error" : "info"}
      title={service.data.configured ? t("knowledge.knowledgeServiceConnectionFailed") : t("knowledge.knowledgeModuleDisabled")}
      description={(service.data.configured ? t("knowledge.settingsAndDocumentCountsUnavailableYou") : t("knowledge.deployAndConfigureTheKnowledgeService"))}
      action={<Button onClick={() => setServiceOpen(true)}>{t("knowledge.viewStatus")}</Button>}/>}
    {nativeError && <Alert className="knowledge-section" showIcon type="error" title={nativeError} closable onClose={() => setNativeError(undefined)}/>}
    <div className="ms-toolbar">
      <Input allowClear value={search} onChange={event => setSearch(event.target.value)} className="knowledge-search" aria-label={t("knowledge.searchKnowledgeBases")} placeholder={t("knowledge.searchUpstreamNameOrPurpose")}/>
      <Select aria-label={t("knowledge.filterByAuthorizedOrganization")} className="knowledge-organization-filter" value={organizationId} showSearch optionFilterProp="label"
        onChange={setOrganizationId} loading={organizations.isPending} options={[
          { value: "", label: t("knowledge.allAccessScopes") }, ...(organizations.data ?? []).map(organization => ({ value: organization.id,
            label: organization.name + (organization.active ? "" : t("common.disabled2")) })),
        ]}/>
      <Button onClick={() => void reload()} loading={entries.isFetching || service.isFetching}>{t("common.refresh")}</Button>
      <Typography.Text type="secondary">{t("knowledge.thisFilterChecksGrantRecipientsOnly")}</Typography.Text>
    </div>
    {organizations.error && <Alert className="knowledge-section" type="error" title={t("knowledge.couldNotLoadOrganizations")} description={<FailureText failure={organizations.error}/>}
      action={<Button onClick={() => void organizations.refetch()}>{t("common.retry")}</Button>}/>}
    {entries.error && <Alert className="knowledge-section" type="error" showIcon title={<FailureText failure={entries.error}/>}
      action={<Button onClick={() => void entries.refetch()}>{t("common.retry")}</Button>}/>}
    <Table<KnowledgeEntry> rowKey="id" dataSource={visible} loading={entries.isPending} scroll={{ x: 1080 }}
      pagination={{ hideOnSinglePage: true }} locale={{ emptyText: entries.isError ? t("knowledge.couldNotLoadKnowledgeBases") : !serviceConfigured ? t("knowledge.knowledgeModuleNotEnabled") : search || organizationId ? t("knowledge.noMatchingKnowledgeBases") : t("knowledge.noKnowledgeBasesYetLinkOne") }} columns={[
        { title: t("knowledge.knowledgeBasePurpose"), width: 300, render: (_, entry) => <>
          <Button className="knowledge-name" type="link" onClick={() => open(entry.id, "details")}>{knowledgeName(entry)}</Button>
          <div className="ms-cell-note knowledge-break">{entry.source?.description || (entry.upstreamStatus === "ready" ? t("knowledge.noDescription") : t("knowledge.upstreamConfigurationUnavailable"))}</div>
        </> },
        { title: t("knowledge.documentStatus2"), width: 220, render: (_, entry) => <DocumentCounts source={entry.source}/> },
        { title: t("common.access"), width: 160, render: (_, entry) => <OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/> },
        { title: t("knowledge.platformAccess"), width: 150, render: (_, entry) => <AccessStatus entry={entry}/> },
        { title: t("common.actions"), width: 224, fixed: "right", render: (_, entry) => <Space size={8} wrap>
          <Button type="link" onClick={() => open(entry.id, "details")}>{t("common.view")}</Button>
          <Button type="link" onClick={() => open(entry.id, "documents")}>{t("knowledge.manageDocuments")}</Button>
          {permissions["knowledge.native"] && <Button type="link" disabled={nativeDisabled || entry.upstreamStatus !== "ready"} onClick={() => void openNative(entry.id)}>WeKnora ↗</Button>}
          {permissions["knowledge.grant"] && <Button type="link" disabled={!serviceConfigured} onClick={() => setGrant({ ...entry, name: knowledgeName(entry) })}>{t("common.access2")}</Button>}
          {permissions["knowledge.enable"] && <Button type="link" danger={entry.enabled} disabled={!serviceConfigured || !entry.enabled && (!serviceReady || entry.upstreamStatus !== "ready" || entry.maintenance)}
            onClick={() => setPending({ entry, action: entry.enabled ? "disable" : "enable" })}>{entry.enabled ? t("common.disable") : t("common.enable")}</Button>}
        </Space> },
      ]}/>
    {workspace && <KnowledgeWorkspace detailTabs={detailTabs} key={workspace.id} api={api} resourceId={workspace.id} initialTab={workspace.tab}
      hidden={!!grant || !!creating} serviceConfigured={serviceConfigured} serviceReady={serviceReady} nativeDisabled={nativeDisabled}
      onClose={() => setWorkspace(undefined)} onGrant={entry => setGrant({ ...entry, name: knowledgeName(entry) })}
      onAction={(entry, action) => setPending({ entry, action })} onNative={id => void openNative(id)}/>}
    {creating && <LibraryCreateDrawer api={api} mode={creating} onClose={() => setCreating(undefined)} nativeDisabled={nativeDisabled} serviceReady={serviceReady}
      attempt={creating === "create" ? creationAttempt : undefined} onAttempt={setCreationAttempt}
      onNative={id => void openNative(id)} onSaved={entry => { setCreating(undefined); void reload(); open(entry.id, "documents"); }}/ >}
    {grant && <KnowledgeGrantDrawer api={api} entry={grant} onClose={() => setGrant(undefined)} serviceReady={serviceReady} configured={serviceConfigured}/>}
    {pending && <KnowledgeActionDialog api={api} entry={pending.entry} action={pending.action} onClose={() => setPending(undefined)}
      onUnlinked={id => { if (workspace?.id === id) setWorkspace(undefined); }}/ >}
    {serviceOpen && <ServiceDrawer service={service.data} error={service.error} loading={service.isPending} onRetry={() => void service.refetch()} onClose={() => setServiceOpen(false)}/>}
  </section>;
}
