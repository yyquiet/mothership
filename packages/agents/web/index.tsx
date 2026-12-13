import { usePermissions, WorkDrawer } from "@mothership/ui";
import { Alert, Button, Empty, Input, Space, Table, Tag, Typography } from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { OrganizationGrantDrawer, OrganizationScope, ResourceHistory, type ResourcePageProps } from "@mothership/publications/web";
import { PageHeader } from "@mothership/ui";
import { AgentActionModal, type AgentAction } from "./actions";
import { dependencyKinds, dependencyUpdates, findUnavailableDependencies, toAgentDraft,
  type AgentDependencyCatalog, type DependencyResource } from "./dependencies";
import { AgentDetails, currentAgentVersion, type AgentTab, type AgentVersion } from "./details";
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
  const permissions = usePermissions();
  const client = useQueryClient();
  const entries = useQuery({ queryKey: [path], queryFn: () => api<AgentEntry[]>(path) });
  const skills = useQuery({ queryKey: ["/api/skills"], enabled: !!permissions["skill.read"], queryFn: () => api<DependencyResource[]>("/api/skills") });
  const mcp = useQuery({ queryKey: ["/api/mcp"], enabled: !!permissions["mcp.read"], queryFn: () => api<DependencyResource[]>("/api/mcp") });
  const knowledge = useQuery({ queryKey: ["/api/knowledge"], enabled: !!permissions["knowledge.read"], queryFn: () => api<DependencyResource[]>("/api/knowledge") });
  const extensions = useQuery({ queryKey: ["/api/extension-resources"], enabled: !!permissions["extensionResource.read"],
    queryFn: () => api<DependencyResource[]>("/api/extension-resources") });
  const catalog = { skills: skills.isError ? undefined : skills.data, mcp: mcp.isError ? undefined : mcp.data,
    knowledge: knowledge.isError ? undefined : knowledge.data, extensionResources: extensions.isError ? undefined : extensions.data };
  const [search, setSearch] = useState("");
  const [shownId, setShownId] = useState<string>();
  const [selection, setSelection] = useState<string>();
  const [tab, setTab] = useState<AgentTab>("overview");
  const [editing, setEditing] = useState<EditorTarget>();
  const [grant, setGrant] = useState<AgentEntry>();
  const [pending, setPending] = useState<PendingAction>();
  const [publicationNotes, setPublicationNotes] = useState<PublicationNotes>();
  const selected = entries.data?.find(({ id }) => id === shownId);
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
  const matches = (entries.data ?? []).filter((entry) => [entry.name, entry.key, entry.draft?.definition.description, currentAgentVersion(entry)?.definition.description]
    .some((field) => field?.toLocaleLowerCase().includes(term)));
  const fail = entries.error ?? skills.error ?? mcp.error;
  const selectedVersion = selected && currentAgentVersion(selected);
  const selectedDraftPins = selected?.draft?.definition.pins ?? (selectedVersion && toAgentDraft(selectedVersion.definition, catalog).pins);
  const hasUpdates = !!dependencyUpdates(selectedDraftPins, catalog).length;
  return <section className="ms-page">
    <PageHeader title="定制 Agent" description="定义职责和指令，组合 Skill、MCP、知识库和扩展资源。运行时沿用 DSH 当前选择的模型。"
      extra={permissions["agent.write"] && <Button type="primary" onClick={() => setEditing({})}>新建 Agent</Button>}/>
    <Space wrap className="ms-toolbar">
      <Input.Search aria-label="搜索 Agent" placeholder="搜索名称、标识、用途" allowClear
        value={search} onChange={(event) => setSearch(event.target.value)} className="agent-search"/>
      <Typography.Text type="secondary">模型不进入 Agent 配置。</Typography.Text>
    </Space>
    {fail && <Alert type="error" showIcon title={fail.message} className="ms-section-error"
      action={<Button size="small" onClick={() => void Promise.all([entries.refetch(), reloadCatalog()])}>重试</Button>}/>}
    <Table<AgentEntry> rowKey="id" scroll={{ x: 970 }} dataSource={matches} loading={entries.isPending}
      locale={{ emptyText: <Empty description={term ? "没有匹配的 Agent" : "暂无定制 Agent"}/> }} columns={[
        { title: "名称 / 标识", width: 220, render: (_, entry) => <div>
          <Button type="link" className="agent-name-link" onClick={() => show(entry.id)}>{entry.name}</Button>
          <div className="ms-cell-note">{entry.key}</div>
        </div> },
        { title: "资源组合", width: 172, render: (_, entry) => {
          const definition = currentAgentVersion(entry)?.definition ?? entry.draft?.definition;
          return `${definition?.skills?.length ?? 0} Skill · ${definition?.mcp?.length ?? 0} MCP · ${definition?.knowledge?.length ?? 0} 知识库` +
            (definition?.extensionResources?.length ? ` · ${definition.extensionResources.length} 扩展资源` : "");
        } },
        { title: "使用授权", width: 130, render: (_, entry) => <OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/> },
        { title: "当前版本", width: 92, render: (_, entry) => {
          const version = currentAgentVersion(entry);
          return version ? `v${version.number}` : "—";
        } },
        { title: "状态", render: (_, entry) => {
          const version = currentAgentVersion(entry);
          const refs = version?.definition ?? {
            skills: Object.values(entry.draft?.definition.pins?.skills ?? {}),
            mcp: Object.values(entry.draft?.definition.pins?.mcp ?? {}),
            knowledge: Object.values(entry.draft?.definition.pins?.knowledge ?? {}),
            extensionResources: Object.values(entry.draft?.definition.pins?.extensionResources ?? {}),
          };
          const pins = version ? toAgentDraft(version.definition, catalog).pins : entry.draft?.definition.pins;
          const issues = findUnavailableDependencies(refs, catalog);
          return <Space size={4} wrap>
            {version ? <Tag color={version.withdrawnAt ? "error" : "success"}>{version.withdrawnAt ? "当前版本已撤回" : "已发布"}</Tag>
              : <Tag>未发布</Tag>}
            {entry.draft && <Tag color="warning">{version ? "有待发布草稿" : "草稿"}</Tag>}
            {!entry.enabled && <Tag color="warning">已停用</Tag>}
            {!!issues.length && <Tag color="error">依赖不可用</Tag>}
            {!!dependencyUpdates(pins, catalog).length && <Tag color="warning">依赖可更新</Tag>}
          </Space>;
        } },
        { title: "操作", fixed: "right", width: 170, render: (_, entry) => <Space size={8} wrap>
          <Button type="link" onClick={() => show(entry.id)}>查看</Button>
          {permissions["agent.write"] && <Button type="link" disabled={!canEdit(entry, catalog)} onClick={() => setEditing({ entry })}>编辑</Button>}
          {permissions["agent.grant"] && <Button type="link" onClick={() => setGrant(entry)}>授权</Button>}
          {permissions["agent.enable"] && <Button type="link" danger={entry.enabled} onClick={() => setPending({ entry, action: { type: "enabled", enabled: !entry.enabled } })}>{entry.enabled ? "停用" : "启用"}</Button>}
          {permissions["agent.write"] && <Button type="link" danger onClick={() => setPending({ entry, action: { type: "delete" } })}>删除</Button>}
        </Space> },
      ]}/>
    {selected && <AgentDetails open={!editing && pending?.action.type !== "history" && !grant} key={selected.id} api={api} entry={selected} catalog={catalog} selectedId={selection} tab={tab}
      onTab={setTab} onView={view} onClose={() => setShownId(undefined)} editEnabled={canEdit(selected, catalog)} hasUpdates={hasUpdates}
      onEdit={(refreshDependencies) => setEditing({ entry: selected, refreshDependencies })}
      onGrant={() => setGrant(selected)} onAction={(action) => setPending({ entry: selected, action })}/>}
    {editing && <AgentEditor key={editing.entry ? `${editing.entry.id}:${editing.entry.revision}` : "new"}
      api={api} path={path} entry={editing.entry} refreshDependencies={editing.refreshDependencies} catalog={catalog}
      reloadCatalog={reloadCatalog} onClose={() => setEditing(undefined)} onSaved={saveEditor}/>}
    <OrganizationGrantDrawer checkDependencies api={api} path={path} entry={grant} open={!!grant}
      checkImpact={(current, organizationIds, userIds) => api<ResourceDependencyImpact[]>(path + "/" + current.id + "/impact", "POST", { organizationIds, userIds, revision: current.revision })} onClose={() => setGrant(undefined)} onSaved={refresh}/>
    {pending?.action.type === "history" && <WorkDrawer open title={`操作记录 · ${pending.entry.name}`} footer={null} onClose={() => setPending(undefined)}>
      <ResourceHistory api={api} path={path} resourceId={pending.entry.id}/>
    </WorkDrawer>}
    {pending && pending.action.type !== "history" && <AgentActionModal api={api} path={path} {...pending} catalog={catalog}
      initialNotes={notesFor(pending.entry)} onBack={(notes) => backToEditor(pending.entry, notes)}
      onClose={() => setPending(undefined)} onSaved={saveAction}/>}
  </section>;
}
