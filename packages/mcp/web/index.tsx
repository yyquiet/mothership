import { useT, type MessageKey } from "@mothership/ui/i18n";
import { Alert, Button, Descriptions, Input, Select, Space, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { OrganizationGrantDrawer, OrganizationScope, type ResourcePageProps } from "@mothership/publications/web";
import { FailureText, ThemeEmblem, KeyOutlined, PageHeader, PlusOutlined, ReadinessList, ResourceActions, ResourceBrowser, useResourceSnapshot, ResourceInspector, ResourceRowContent, ResourceSection, SearchOutlined, StatusBadge, usePermissions } from "@mothership/ui";
import { mcpBrowserStatuses, mcpRowStatuses, mcpRuntimeStatus, type RuntimeSummary } from "./browser-status";
import { McpEditor } from "./config";
import { currentMcpVersion, type McpEntry } from "./config-fields";
import { McpDetail } from "./detail";
import { McpActionDialog, mcpLifecycleConfirmation, type McpConfirmation } from "./actions";
import "./mcp.css";

const path = "/api/mcp";
const listKey = [path];
const summaryKey = [path, "runtime-summary"];

function connectionType(entry: McpEntry, needsSetup: string) {
  const definition = currentMcpVersion(entry)?.definition ?? entry.draft?.definition;
  return definition?.transport === "http" ? "HTTP" : definition?.transport === "stdio" ? "stdio" : needsSetup;
}

function McpReadiness({ api, entry, runtime, grantAction }: {
  api: ResourcePageProps["api"]; entry: McpEntry; runtime?: RuntimeSummary; grantAction: ReactNode;
}) {
  const t = useT();
  const version = currentMcpVersion(entry);
  const definition = version?.definition ?? entry.draft?.definition;
  const tools = version?.definition.transport === "unconfigured" ? undefined : version?.definition.tools;
  const health = mcpRuntimeStatus(entry, runtime);
  return <>
    <ResourceSection title={t("mcp.inspectDetails")} extra={grantAction}>
      {definition && "description" in definition && definition.description && <Typography.Paragraph>{definition.description}</Typography.Paragraph>}
      {version && <ReadinessList items={[
        { label: t("mcp.runtime2"), value: t(health.key), tone: health.tone },
      ]}/>}
      <Descriptions column={1} size="small" items={[
        { key: "transport", label: !version && entry.draft ? t("mcp.draftConnectionType") : t("mcp.connectionType"), children: connectionType(entry, t("mcp.needsSetup")) },
        { key: "tools", label: t("mcp.tools2"), children: tools ? t("mcp.totalCount", { value: tools.length }) : t(version ? "mcp.noRecordedTestForThisVersion" : "common.pendingRelease") },
        { key: "sessions", label: t("mcp.currentSessions"), children: runtime?.sessions ?? "—" },
      ]}/>
      {health.key === "common.connectionError" && <Alert type="warning" showIcon title={t("mcp.reviewConnectionDiagnostics")}/>}
      {!entry.enabled && <Typography.Paragraph type="secondary">{t("common.resourceStaysDisabledEnableAndGrant")}</Typography.Paragraph>}
      {version && entry.draft && <Typography.Paragraph type="secondary">{t("mcp.showingThePublishedConnectionAnotherCandidate")}</Typography.Paragraph>}
      {tools && <details key={version?.id}>
        <summary>{t("mcp.publishedTools")}</summary>
        {tools.length ? <ul className="ms-mcp-wrap">{tools.map(tool => <li key={tool.name}><Typography.Text code>{tool.name}</Typography.Text></li>)}</ul>
          : <Typography.Text type="secondary">{t("mcp.noToolsDiscovered")}</Typography.Text>}
      </details>}
    </ResourceSection>
    <ResourceSection title={<><ThemeEmblem kind="organization"/>{t("common.access")}</>}>
      <Descriptions column={1} size="small" items={[
        { key: "organizations", label: t("common.organization"), children: <OrganizationScope api={api} organizationIds={entry.organizationIds}/> },
        { key: "users", label: t("publications.selectedUsers"), children: entry.userIds?.length
          ? <OrganizationScope api={api} organizationIds={[]} userIds={entry.userIds} expanded/> : t("common.none") },
      ]}/>
    </ResourceSection>
  </>;
}

/** Lists platform-managed MCP services and opens independent configuration and grant editors. */
export function McpPage({ api }: Pick<ResourcePageProps, "api">) {
  const t = useT();
  const permissions = usePermissions();
  const client = useQueryClient();
  const entries = useQuery({ queryKey: listKey, queryFn: () => api<McpEntry[]>(path) });
  const { data: resources, error: listError, canMerge } = useResourceSnapshot(entries, client, listKey);
  const unavailable = !!listError && !resources;
  const summaries = useQuery({ queryKey: summaryKey, queryFn: () => api<RuntimeSummary[]>(path + "/runtime-summary"),
    refetchInterval: 15_000 });
  const stats = new Map(useResourceSnapshot(summaries, client, summaryKey).data?.map(item => [item.versionId, item]));
  const runtimeFor = (entry: McpEntry) => stats.get(entry.currentVersionId ?? "");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<MessageKey | "all">("all");
  const [show, select] = useState<{ id: string; draft: boolean; generation: number; tab?: "runtime" }>();
  const [editor, setEditor] = useState<{ entry?: McpEntry }>(), [grantId, setGrantId] = useState<string>();
  const [pending, setPending] = useState<{ entry: McpEntry; action: McpConfirmation }>();
  const change = useMutation({ mutationFn: (action: McpConfirmation) => api(action.url, action.method, {
    revision: action.revision, ...(action.enabled !== undefined ? { enabled: action.enabled } : {}),
  }), onSuccess: async () => {
    await client.invalidateQueries({ queryKey: listKey });
    setPending(undefined);
  } });
  const ask = (entry: McpEntry, action: "toggle" | "delete") => {
    change.reset();
    setPending({ entry, action: mcpLifecycleConfirmation(entry, action) });
  };
  const selected = resources?.find(entry => entry.id === show?.id);
  const term = search.trim().toLocaleLowerCase();
  const filtered = !!term || statusFilter !== "all";
  const visible = (resources ?? []).filter(entry => {
    const terms = [entry.key, entry.name, entry.draft?.name, ...currentMcpVersion(entry)?.definition.tools.map(tool => tool.name) ?? []];
    return terms.some(value => value?.toLocaleLowerCase().includes(term)) &&
      (statusFilter === "all" || mcpBrowserStatuses(entry, runtimeFor(entry)).some(({ key }) => key === statusFilter));
  });
  const emptyText = unavailable ? t("common.couldNotLoadList") : filtered ? <Space orientation="vertical" size={8}>
    {t("mcp.noMatchingMcpServices")}
    <Button onClick={() => { setSearch(""); setStatusFilter("all"); }}>{t("mcp.clearFilters")}</Button>
  </Space> : t("mcp.noMcpServices");
  const saved = (value: McpEntry) => {
    if (canMerge()) {
      client.setQueryData<McpEntry[]>(listKey, prior => [...(prior ?? []).filter(entry => entry.id !== value.id), value].sort((a, b) => a.key.localeCompare(b.key)));
    }
    void client.invalidateQueries({ queryKey: listKey });
  };
  const releaseRuntime = (entry: McpEntry, versionNumber?: number) => {
    const statuses = mcpRowStatuses(entry, runtimeFor(entry));
    return <Space wrap size={4}>
      {statuses.map(({ key, tone }) => {
        const text = versionNumber !== undefined && (key === "common.currentRelease" || key === "common.currentVersionWithdrawn") ? `${t(key)} v${versionNumber}` : t(key);
        return <StatusBadge key={key} tone={tone}>{text}</StatusBadge>;
      })}
    </Space>;
  };
  const viewAction = (entry: McpEntry) => <Button data-resource-handoff type="primary" onClick={() => select({ id: entry.id, draft: false, generation: 0 })}>{t("common.view")}</Button>;
  const grantAction = (entry: McpEntry) => permissions["mcp.grant"] && <Button data-resource-handoff size="small" icon={<KeyOutlined aria-hidden="true"/>}
    onClick={() => setGrantId(entry.id)}>{t("mcp.manageAccess")}</Button>;
  const otherActions = (entry: McpEntry) => <>
    {permissions["mcp.write"] && <Button data-resource-handoff type="link" onClick={() => setEditor({ entry })}>{t("common.edit")}</Button>}
    {permissions["mcp.enable"] && <Button data-resource-handoff type="link" danger={entry.enabled} onClick={() => ask(entry, "toggle")}>{entry.enabled ? t("common.disable") : t("common.enable")}</Button>}
    {permissions["mcp.write"] && <Button data-resource-handoff type="link" danger onClick={() => ask(entry, "delete")}>{t("common.delete")}</Button>}
  </>;
  const toolbar = <div className="ms-toolbar">
    <Input className="ms-mcp-search" prefix={<SearchOutlined aria-hidden="true"/>} aria-label={t("mcp.searchMcp")} placeholder={t("mcp.searchNameKeyOrTool")} allowClear value={search} onChange={e => setSearch(e.target.value)}/>
    <Select<MessageKey | "all"> aria-label={t("common.status")} value={statusFilter} onChange={setStatusFilter} options={[
      { value: "all", label: t("common.allStatuses") },
      ...(["common.enabled", "common.disabled", "common.unpublished", "common.currentVersionWithdrawn", "mcp.draftAvailable", "mcp.needsSetup", "common.connectionError", "mcp.runtimeUnchecked"] as const).map(value => ({ value, label: t(value) })),
    ]}/>
  </div>;

  return <section className="ms-page">
    <PageHeader resourceType="mcp" title={t("common.mcp")} description={t("mcp.pageDescription")}
      extra={permissions["mcp.write"] && <Button type="primary" onClick={() => setEditor({})} icon={<PlusOutlined aria-hidden="true"/>}>{t("mcp.addMcp")}</Button>}/>
    {listError && <Alert type="error" showIcon title={<FailureText failure={listError}/>} action={<Button onClick={() => void entries.refetch()}>{t("common.retry")}</Button>}/>}
    {summaries.error && <Alert type="warning" showIcon title={<FailureText failure={summaries.error}/>}/>}
    <ResourceBrowser<McpEntry> items={visible} kind="mcp" label={t("common.mcp")} loading={entries.isPending} error={unavailable}
      toolbar={toolbar} emptyText={emptyText} columns={[t("mcp.serviceName"), t("common.access"), t("common.status")]}
      renderItem={entry => <ResourceRowContent identity={<>
        <Typography.Text strong>{entry.name}</Typography.Text>
        <small className="ms-cell-note">{entry.key}</small>
      </>} scope={<OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/>}
        status={releaseRuntime(entry, currentMcpVersion(entry)?.number)}/>}
      renderInspector={entry => {
        const version = currentMcpVersion(entry);
        return <ResourceInspector kind="mcp" title={entry.name} subtitle={entry.key}
          classification={<>{t("common.mcp")}{version && ` · v${version.number}`}</>}
          status={releaseRuntime(entry)}>
          <McpReadiness api={api} entry={entry} runtime={runtimeFor(entry)} grantAction={grantAction(entry)}/>
          <ResourceSection title={t("common.actions")}>
            <ResourceActions primary={viewAction(entry)}>
              {version && <Button data-resource-handoff type="link" onClick={() => select({ id: entry.id, draft: false, generation: 0, tab: "runtime" })}>{t("mcp.runtimeAndDiagnostics")}</Button>}
              {otherActions(entry)}
            </ResourceActions>
          </ResourceSection>
        </ResourceInspector>;
      }}/>
    {selected && show && <McpDetail open={!editor && !grantId} key={selected.id} generation={show.generation} initialTab={show.tab} api={api} entry={selected} previewDraft={show.draft} close={() => select(undefined)}
      edit={() => setEditor({ entry: selected })} grant={() => setGrantId(selected.id)}/>}
    {editor && <McpEditor api={api} entry={editor.entry} path={path} onClose={() => setEditor(undefined)} onSaved={saved}
      onPreview={entry => { select(prior => ({ id: entry.id, draft: true, generation: (prior?.generation ?? 0) + 1 })); setEditor(undefined); }}/>}
    <OrganizationGrantDrawer resourceFailure={unavailable ? { error: listError, refetch: entries.refetch, isFetching: entries.isFetching } : undefined}
      api={api} path={path} entry={entries.data?.find(entry => entry.id === grantId)} open={!!grantId}
      onClose={() => setGrantId(undefined)} onSaved={saved} checkImpact={(entry, organizationIds, userIds) => api(`${path}/${entry.id}/impact`, "POST", { organizationIds, userIds, revision: entry.revision })}/>
    {pending && <McpActionDialog api={api} {...pending} working={change.isPending} error={change.error}
      onClose={() => setPending(undefined)} onConfirm={() => change.mutate(pending.action)}/>}
  </section>;
}
