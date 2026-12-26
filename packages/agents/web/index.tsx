import { useT, type MessageKey } from "@mothership/ui/i18n";
import { FailureText, KeyOutlined, PageHeader, PlusOutlined, ResourceActions, ResourceBrowser, useResourceSnapshot, ResourceInspector, ResourceRowContent, ResourceSection, SearchOutlined, StatusBadge, usePermissions, WorkDrawer } from "@mothership/ui";
import { Alert, Button, Input, Select, Space, Typography } from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { OrganizationGrantDrawer, OrganizationScope, ResourceHistory, type ResourcePageProps } from "@mothership/publications/web";

import { AgentActionModal, type AgentAction } from "./actions";
import { dependencyKinds, dependencyUpdates, toAgentDraft,
  type AgentDependencyCatalog, type DependencyResource } from "./dependencies";
import { AgentDetails, AgentReadiness, agentBrowserStatuses, agentRowStatuses, currentAgentVersion, type AgentTab, type AgentVersion } from "./details";
import { AgentEditor, type AgentEntry } from "./editor";
import type { ResourceDependencyImpact } from "@mothership/publications/contracts";
import "./agents.css";

const path = "/api/agents";

type PendingAction = { entry: AgentEntry; action: AgentAction };
type EditorTarget = { entry?: AgentEntry; refreshDependencies?: boolean };
type PublicationNotes = { id: string; revision: number; notes: string };

function canEdit(entry: AgentEntry, catalog: AgentDependencyCatalog) {
  const definition = entry.draft?.definition ?? currentAgentVersion(entry)?.definition;
  return dependencyKinds.every((kind) => !definition?.[kind]?.length || !!catalog[kind]);
}

/** Administers platform Agent configurations, immutable versions and organization grants. */
export function AgentsPage({ api }: Pick<ResourcePageProps, "api"> & Partial<Omit<ResourcePageProps, "api">>) {
  const t = useT();
  const permissions = usePermissions();
  const client = useQueryClient();
  const entries = useQuery({ queryKey: [path], queryFn: () => api<AgentEntry[]>(path) });
  const { data: resources } = useResourceSnapshot(entries, client, [path]);
  const unavailable = entries.isError && !resources;
  const skills = useQuery({ queryKey: ["/api/skills"], enabled: !!permissions["skill.read"], queryFn: () => api<DependencyResource[]>("/api/skills") });
  const mcp = useQuery({ queryKey: ["/api/mcp"], enabled: !!permissions["mcp.read"], queryFn: () => api<DependencyResource[]>("/api/mcp") });
  const knowledge = useQuery({ queryKey: ["/api/knowledge"], enabled: !!permissions["knowledge.read"], queryFn: () => api<DependencyResource[]>("/api/knowledge") });
  const extensions = useQuery({ queryKey: ["/api/extension-resources"], enabled: !!permissions["extensionResource.read"],
    queryFn: () => api<DependencyResource[]>("/api/extension-resources") });
  const catalog = { skills: skills.isError ? undefined : skills.data, mcp: mcp.isError ? undefined : mcp.data,
    knowledge: knowledge.isError ? undefined : knowledge.data, extensionResources: extensions.isError ? undefined : extensions.data };
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<MessageKey | "all">("all");
  const [shownId, setShownId] = useState<string>();
  const [selection, setSelection] = useState<string>();
  const [tab, setTab] = useState<AgentTab>("overview");
  const [editing, setEditing] = useState<EditorTarget>();
  const [grant, setGrant] = useState<AgentEntry>();
  const [pending, setPending] = useState<PendingAction>();
  const [publicationNotes, setPublicationNotes] = useState<PublicationNotes>();
  const selected = resources?.find(({ id }) => id === shownId);
  const refresh = () => client.invalidateQueries({ queryKey: [path] });
  async function reloadCatalog() {
    await Promise.all([permissions["skill.read"] && skills.refetch(), permissions["mcp.read"] && mcp.refetch(), permissions["knowledge.read"] && knowledge.refetch(),
      permissions["extensionResource.read"] && extensions.refetch()]);
  }
  function show(id: string, nextTab: AgentTab = "overview", versionId?: string) {
    setShownId(id);
    setSelection(versionId);
    setTab(nextTab);
  }
  function view(versionId: string) {
    setSelection(versionId);
    setTab("overview");
  }
  function notesFor(entry: AgentEntry) {
    return publicationNotes?.id === entry.id && publicationNotes.revision === entry.revision ? publicationNotes.notes : undefined;
  }
  async function saveEditor(entry: AgentEntry, check: boolean) {
    const notes = editing?.entry && notesFor(editing.entry);
    if (notes !== undefined) setPublicationNotes({ id: entry.id, revision: entry.revision, notes });
    setEditing(undefined);
    show(entry.id, "versions", "draft");
    if (check) setPending({ entry, action: { type: "publish" } });
    await refresh();
  }
  function backToEditor(entry: AgentEntry, notes: string) {
    setPublicationNotes({ id: entry.id, revision: entry.revision, notes });
    setPending(undefined);
    if (permissions["agent.write"]) setEditing({ entry });
  }
  async function saveAction(result: unknown) {
    if (!pending) return;
    const { entry, action } = pending;
    setPending(undefined);
    if (action.type === "publish") show(entry.id, "overview", (result as AgentVersion).id);
    if (action.type === "copy") show(entry.id, "versions", "draft");
    if (action.type === "discard") {
      if (entry.versions.length) show(entry.id, "versions");
      else setShownId(undefined);
    }
    if (action.type === "delete") setShownId(undefined);
    if (action.type === "publish" || action.type === "discard" || action.type === "copy" || action.type === "delete") {
      setPublicationNotes((value) => value?.id === entry.id ? undefined : value);
    }
    await refresh();
  }
  const term = search.trim().toLocaleLowerCase();
  const filtered = !!term || statusFilter !== "all";
  const matches = (resources ?? []).filter((entry) => [entry.name, entry.key, entry.draft?.definition.description, currentAgentVersion(entry)?.definition.description]
    .some((field) => field?.toLocaleLowerCase().includes(term)) &&
    (statusFilter === "all" || agentBrowserStatuses(entry, catalog).some(({ key }) => key === statusFilter)));
  const emptyText = unavailable ? t("common.couldNotLoadList") : filtered ? <Space orientation="vertical" size={8}>
    {t("agents.noMatchingAgents")}
    <Button onClick={() => { setSearch(""); setStatusFilter("all"); }}>{t("agents.clearFilters")}</Button>
  </Space> : t("agents.noCustomAgentsYet");
  const fail = entries.error ?? skills.error ?? mcp.error;
  const selectedVersion = selected && currentAgentVersion(selected);
  const selectedDraftPins = selected?.draft?.definition.pins ?? (selectedVersion && toAgentDraft(selectedVersion.definition, catalog).pins);
  const hasUpdates = !!dependencyUpdates(selectedDraftPins, catalog).length;
  const renderStatus = (entry: AgentEntry) => <Space size={4} wrap>
    {agentRowStatuses(entry, catalog).map(({ key, tone }) => <StatusBadge key={key} tone={tone}>{t(key)}</StatusBadge>)}
  </Space>;
  const viewAction = (entry: AgentEntry) => <Button data-resource-handoff type="primary" onClick={() => show(entry.id)}>{t("common.view")}</Button>;
  const grantAction = (entry: AgentEntry) => permissions["agent.grant"] && <Button data-resource-handoff size="small" icon={<KeyOutlined aria-hidden="true"/>}
    onClick={() => setGrant(entry)}>{t("agents.manageAccess")}</Button>;
  const otherActions = (entry: AgentEntry) => <>
    {permissions["agent.write"] && <Button data-resource-handoff type="link" disabled={!canEdit(entry, catalog)} onClick={() => setEditing({ entry })}>{t("common.edit")}</Button>}
    {permissions["agent.enable"] && <Button data-resource-handoff type="link" danger={entry.enabled} onClick={() => setPending({ entry, action: { type: "enabled", enabled: !entry.enabled } })}>{entry.enabled ? t("common.disable") : t("common.enable")}</Button>}
    {permissions["agent.write"] && <Button data-resource-handoff type="link" danger onClick={() => setPending({ entry, action: { type: "delete" } })}>{t("common.delete")}</Button>}
  </>;
  const toolbar = <div className="ms-toolbar">
    <Input prefix={<SearchOutlined aria-hidden="true"/>} aria-label={t("agents.searchAgents")} placeholder={t("agents.searchNameKeyOrPurpose")} allowClear
      value={search} onChange={(event) => setSearch(event.target.value)} className="agent-search"/>
    <Select<MessageKey | "all"> aria-label={t("common.status")} value={statusFilter} onChange={setStatusFilter} options={[
      { value: "all", label: t("common.allStatuses") },
      ...(["common.enabled", "common.disabled", "common.unpublished", "common.currentVersionWithdrawn", "common.unpublishedDraftAvailable",
        "agents.dependencyUnavailable", "agents.dependenciesUnverified", "agents.updatesAvailable"] as const).map(value => ({ value, label: t(value) })),
    ]}/>
  </div>;
  return <section className="ms-page">
    <PageHeader resourceType="agent" title={t("common.customAgents")} description={t("agents.pageDescription")}
      extra={permissions["agent.write"] && <Button type="primary" onClick={() => setEditing({})} icon={<PlusOutlined aria-hidden="true"/>}>{t("agents.createAgent")}</Button>}/>
    {fail && <Alert type="error" showIcon title={<FailureText failure={fail}/>} className="ms-section-error"
      action={<Button size="small" onClick={() => void Promise.all([entries.refetch(), reloadCatalog()])}>{t("common.retry")}</Button>}/>}
    <ResourceBrowser<AgentEntry> kind="agent" label={t("common.customAgents")} items={matches} loading={entries.isPending} error={unavailable} toolbar={toolbar} emptyText={emptyText}
      columns={[t("agents.agentName"), t("common.access"), t("common.status")]}
      renderItem={entry => <ResourceRowContent identity={<>
        <Typography.Text strong>{entry.name}</Typography.Text>
        <small className="ms-cell-note">{entry.key}</small>
      </>} scope={<OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/>}
        status={renderStatus(entry)}/>}
      renderInspector={entry => {
        const version = currentAgentVersion(entry);
        return <ResourceInspector kind="agent" title={entry.name} subtitle={entry.key}
          classification={<>{t("common.customAgents")}{version && ` · v${version.number}`}</>}
          status={renderStatus(entry)}>
          <AgentReadiness api={api} entry={entry} catalog={catalog} grantAction={grantAction(entry)}/>
          <ResourceSection title={t("common.actions")}>
            <ResourceActions primary={viewAction(entry)}>{otherActions(entry)}</ResourceActions>
          </ResourceSection>
        </ResourceInspector>;
      }}/>
    {selected && <AgentDetails open={!editing && pending?.action.type !== "history" && !grant} key={selected.id} api={api} entry={selected} catalog={catalog} selectedId={selection} tab={tab}
      onTab={setTab} onView={view} onClose={() => setShownId(undefined)} editEnabled={canEdit(selected, catalog)} hasUpdates={hasUpdates}
      onEdit={(refreshDependencies) => setEditing({ entry: selected, refreshDependencies })}
      onGrant={() => setGrant(selected)} onAction={(action) => setPending({ entry: selected, action })}/>}
    {editing && <AgentEditor key={editing.entry ? `${editing.entry.id}:${editing.entry.revision}` : "new"}
      api={api} path={path} entry={editing.entry} refreshDependencies={editing.refreshDependencies} catalog={catalog}
      reloadCatalog={reloadCatalog} onClose={() => setEditing(undefined)} onSaved={saveEditor}/>}
    <OrganizationGrantDrawer resourceFailure={unavailable ? entries : undefined} checkDependencies api={api} path={path} entry={grant} open={!!grant}
      checkImpact={(current, organizationIds, userIds) => api<ResourceDependencyImpact[]>(path + "/" + current.id + "/impact", "POST", { organizationIds, userIds, revision: current.revision })} onClose={() => setGrant(undefined)} onSaved={refresh}/>
    {pending?.action.type === "history" && <WorkDrawer open title={t("common.activity", { name: pending.entry.name })} footer={null} onClose={() => setPending(undefined)}>
      <ResourceHistory api={api} path={path} resourceId={pending.entry.id}/>
    </WorkDrawer>}
    {pending && pending.action.type !== "history" && <AgentActionModal api={api} path={path} {...pending} catalog={catalog}
      initialNotes={notesFor(pending.entry)} onBack={(notes) => backToEditor(pending.entry, notes)}
      onClose={() => setPending(undefined)} onSaved={saveAction}/>}
  </section>;
}
