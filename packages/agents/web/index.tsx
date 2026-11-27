import { Alert, Button, Drawer, Empty, Input, Modal, Select, Space, Spin, Table, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { SystemPublicationEvent, SystemVersion } from "@mothership/publications/contracts";
import { OrganizationGrantModal, resourceScopeLabel, type ResourcePageProps } from "@mothership/publications/web";
import { PageHeader } from "@mothership/ui";
import type { AgentDefinition } from "../contracts";
import { dependencyLabels, dependencyProblem, dependencyUpdates, findUnavailableDependencies, findVersion, toAgentDraft,
  type AgentDependencyCatalog, type DependencyResource } from "./dependencies";
import { AgentEditor, type AgentEntry } from "./editor";

const path = "/api/agents";
type Api = ResourcePageProps["api"];
type AgentVersion = SystemVersion<AgentDefinition>;
type Action = { type: "publish" | "delete" } | { type: "enabled"; enabled: boolean } |
  { type: "withdraw" | "restore"; version: AgentVersion };

const current = (entry: AgentEntry) => entry.versions.find(({ id }) => id === entry.currentVersionId);
const currentPins = (entry: AgentEntry, catalog: AgentDependencyCatalog) => {
  const published = current(entry);
  return entry.draft?.definition.pins ?? (published && toAgentDraft(published.definition, catalog).pins);
};
const endpoint = (entry: AgentEntry) => `${path}/${entry.id}`;

function AgentActionModal({ api, entry, action, onClose, onSaved }: {
  api: Api; entry: AgentEntry; action: Action; onClose: () => void; onSaved: (result: unknown) => void | Promise<void>;
}) {
  const check = useQuery({
    queryKey: [path, entry.id, "publish-check", entry.revision], enabled: action.type === "publish", staleTime: 0,
    queryFn: () => api<{ issues: string[] }>(endpoint(entry) + "/publish-check"),
  });
  const organizations = useQuery({
    queryKey: ["organizations"], enabled: !!entry.organizationIds?.length,
    queryFn: () => api<{ id: string; name: string }[]>("/api/organizations"),
  });
  const mutation = useMutation({
    mutationFn: async () => {
      const base = endpoint(entry), body = { revision: entry.revision };
      switch (action.type) {
        case "publish": return api(base + "/publish", "POST", body);
        case "delete": return api(base + "/draft", "DELETE", body);
        case "enabled": return api(base + "/enabled", "PATCH", { ...body, enabled: action.enabled });
        case "withdraw": return api(base + "/versions/" + action.version.id, "DELETE", body);
        case "restore": return api(base + "/versions/" + action.version.id + "/restore", "POST", body);
      }
    },
    onSuccess: onSaved,
  });
  const verb = action.type === "publish" ? "发布" : action.type === "delete" ? "删除草稿" :
    action.type === "enabled" ? action.enabled ? "启用" : "停用" : action.type === "withdraw" ? "撤回版本" : "恢复版本";
  const impact = action.type === "enabled" && !action.enabled || action.type === "withdraw";
  const affected = action.type === "withdraw" ? [action.version] : entry.versions.filter(({ withdrawnAt }) => !withdrawnAt);
  const names = new Map(organizations.data?.map(({ id, name }) => [id, name]));
  const scope = entry.organizationIds?.length ? entry.organizationIds.map((id) => names.get(id) ?? id).join("、") :
    resourceScopeLabel(entry.organizationIds);
  const failure = mutation.error ?? (action.type === "publish" ? check.error : null);
  return <Modal open title={verb + " · " + entry.name} onCancel={() => { if (!mutation.isPending) onClose(); }}
    cancelText="取消" okText={action.type === "publish" ? "确认发布" : verb} confirmLoading={mutation.isPending}
    okButtonProps={{ danger: impact || action.type === "delete", disabled: action.type === "publish" && (check.isFetching || !!check.data?.issues.length || !check.data) }}
    onOk={() => mutation.mutate()}>
    <Space orientation="vertical" size={12} style={{ width: "100%" }}>
      {failure && <Alert type="error" showIcon title={failure.message}/>}
      {action.type === "publish" && (check.isFetching ? <Spin/> : check.data?.issues.length
        ? <Alert type="warning" showIcon title="发布检查未通过" description={check.data.issues.join("。")}/>
        : check.data && <Alert type="success" showIcon title="发布检查通过" description={
          entry.organizationIds?.length === 0 ? "草稿将成为当前版本，授权状态仍为未授权。" :
            "草稿将成为当前版本，各组织的授权已通过依赖覆盖检查。"
        }/>)}
      {impact && <Alert type="warning" showIcon title="受影响的 Agent 版本与组织" description={<>
        <div>{affected.length ? affected.map(({ number }) => `v${number}`).join("、") : "暂无发布版本"}</div>
        <div>{scope}</div>
      </>}/>}
      {action.type === "delete" && <Typography.Text>此草稿尚未发布。删除后其配置将无法恢复。</Typography.Text>}
      {action.type === "enabled" && action.enabled && <Typography.Text>启用时检查现有版本是否仍满足组织授权。</Typography.Text>}
      {action.type === "restore" && <Typography.Text>恢复 v{action.version.number} 时检查现有组织是否仍能访问固定依赖。</Typography.Text>}
    </Space>
  </Modal>;
}

function AgentDetails({ api, entry, catalog, selectedId, onSelect, onClose, onEdit, onGrant, onAction, editEnabled }: {
  api: Api; entry: AgentEntry; catalog: AgentDependencyCatalog; selectedId?: string; onSelect: (id?: string) => void;
  onClose: () => void; onEdit: () => void; onGrant: () => void; onAction: (action: Action) => void; editEnabled: boolean;
}) {
  const latest = current(entry);
  const selection = selectedId === "draft" && entry.draft ? "draft" :
    entry.versions.find(({ id }) => id === selectedId)?.id ?? (entry.draft ? "draft" : latest?.id);
  const version = entry.versions.find(({ id }) => id === selection);
  const definition = selection === "draft" ? entry.draft?.definition : version?.definition;
  const refs = selection === "draft" ? {
    skills: Object.values(entry.draft?.definition.pins?.skills ?? {}), mcp: Object.values(entry.draft?.definition.pins?.mcp ?? {}),
  } : version?.definition;
  const history = useQuery({
    queryKey: [path, entry.id, "history"], queryFn: () => api<SystemPublicationEvent[]>(endpoint(entry) + "/history"),
  });
  const actions: Partial<Record<SystemPublicationEvent["operation"], string>> = {
    create: "创建草稿", saveDraft: "保存草稿", publish: "发布", withdraw: "撤回", restore: "恢复",
    enabled: "修改启停状态", organizations: "修改组织授权", deleteDraft: "删除草稿", audience: "迁移前修改范围",
  };
  return <Drawer open size="large" title={entry.name} onClose={onClose}
    extra={<Button onClick={onGrant}>授权</Button>}>
    <Space orientation="vertical" size={16} style={{ width: "100%" }}>
      <Space wrap>
        <Tag>{resourceScopeLabel(entry.organizationIds)}</Tag>
        {!entry.enabled && <Tag color="warning">已停用</Tag>}
        <Typography.Text type="secondary">{entry.key}</Typography.Text>
      </Space>
      <Space wrap>
        <Button onClick={onEdit} disabled={!editEnabled}>编辑草稿</Button>
        {entry.draft && <Button type="primary" onClick={() => onAction({ type: "publish" })}>检查并发布</Button>}
        <Button danger={entry.enabled} onClick={() => onAction({ type: "enabled", enabled: !entry.enabled })}>
          {entry.enabled ? "停用" : "启用"}
        </Button>
        {entry.draft && !entry.versions.length && <Button danger onClick={() => onAction({ type: "delete" })}>删除草稿</Button>}
      </Space>
      <Space wrap>
        <Select aria-label="查看 Agent 版本" value={selection} onChange={onSelect} popupMatchSelectWidth={false} options={[
          ...(entry.draft ? [{ label: "未发布草稿", value: "draft" }] : []),
          ...entry.versions.map(({ id, number, withdrawnAt }) => ({ value: id,
            label: `v${number}${id === entry.currentVersionId ? " · 当前版本" : ""}${withdrawnAt ? " · 已撤回" : ""}` })),
        ]}/>
        {version && <Button type="link" danger={!version.withdrawnAt} onClick={() => onAction({ type: version.withdrawnAt ? "restore" : "withdraw", version })}>
          {version.withdrawnAt ? "恢复版本" : "撤回版本"}
        </Button>}
      </Space>
      {definition && <>
        <Typography.Paragraph>{definition.description}</Typography.Paragraph>
        <Typography.Text strong>固定依赖</Typography.Text>
        {(["skills", "mcp"] as const).map((kind) => <div key={kind} className="ms-version">
          <Typography.Text strong>{dependencyLabels[kind]}</Typography.Text>
          {(refs?.[kind] ?? []).length === 0 && <div><Typography.Text type="secondary">未选择</Typography.Text></div>}
          {(refs?.[kind] ?? []).map((id) => {
            const match = findVersion(catalog[kind] ?? [], id);
            const problem = match ? dependencyProblem(match.resource, match.version, entry.organizationIds) : "版本目录不可用";
            return <div key={id}><Space wrap>
              {match ? <>{match.resource.name} · v{match.version.number}</> :
                <Typography.Text type="secondary" style={{ overflowWrap: "anywhere" }}>{id}</Typography.Text>}
              {problem && <Tag color="warning">{problem.replace(/^的/, "")}</Tag>}
            </Space></div>;
          })}
        </div>)}
        <Typography.Text strong>系统指令</Typography.Text>
        <Typography.Paragraph className="ms-version" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
          {definition.instructions}
        </Typography.Paragraph>
      </>}
      <Typography.Text strong>操作记录</Typography.Text>
      {history.isPending && <Spin/>}
      {history.error && <Alert type="error" showIcon title={history.error.message}/>}
      {history.data?.map(({ id, at, operation, versionId }) => {
        const changed = entry.versions.find((item) => item.id === versionId);
        return <div key={id} className="ms-history-entry">{new Date(at).toLocaleString()} · {actions[operation]}
          {changed && ` v${changed.number}`}</div>;
      })}
    </Space>
  </Drawer>;
}

/** Administers platform Agent configurations, immutable versions and organization grants. */
export function AgentsPage({ api }: Pick<ResourcePageProps, "api"> & Partial<Omit<ResourcePageProps, "api">>) {
  const client = useQueryClient();
  const entries = useQuery({ queryKey: [path], queryFn: () => api<AgentEntry[]>(path) });
  const skills = useQuery({ queryKey: ["/api/skills"], queryFn: () => api<DependencyResource[]>("/api/skills") });
  const mcp = useQuery({ queryKey: ["/api/mcp"], queryFn: () => api<DependencyResource[]>("/api/mcp") });
  const catalog = { skills: skills.data, mcp: mcp.data };
  const [search, setSearch] = useState("");
  const [shownId, setShownId] = useState<string>();
  const [selectedId, setSelectedId] = useState<string>();
  const [editing, setEditing] = useState<AgentEntry | true>();
  const [grant, setGrant] = useState<AgentEntry>();
  const [pending, setPending] = useState<{ entry: AgentEntry; action: Action }>();
  const selected = entries.data?.find(({ id }) => id === shownId);
  const refresh = () => client.invalidateQueries({ queryKey: [path] });
  const canEdit = (entry: AgentEntry) => {
    const definition = current(entry)?.definition;
    return !!entry.draft || (!definition?.skills?.length || !!catalog.skills) && (!definition?.mcp?.length || !!catalog.mcp);
  };
  const show = (id: string, versionId?: string) => { setShownId(id); setSelectedId(versionId); };
  const matches = (entries.data ?? []).filter((entry) => [entry.name, entry.key, entry.draft?.definition.description, current(entry)?.definition.description]
    .some((field) => field?.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())));
  const failure = entries.error ?? skills.error ?? mcp.error;
  return <section className="ms-page">
    <PageHeader title="定制 Agent" description="组合已发布的 Skill 和 MCP。运行时沿用 DSH 当前选择的模型。"
      extra={<Button type="primary" onClick={() => setEditing(true)}>新建 Agent</Button>}/>
    <div className="ms-toolbar">
      <Input.Search aria-label="搜索 Agent" placeholder="搜索名称、标识、用途" allowClear
        value={search} onChange={(event) => setSearch(event.target.value)} style={{ width: "min(100%, 320px)" }}/>
    </div>
    {failure && <Alert type="error" showIcon title={failure.message} className="ms-section-error"/>}
    <Table<AgentEntry> rowKey="id" scroll={{ x: 880 }} dataSource={matches} loading={entries.isPending}
      locale={{ emptyText: <Empty description={search ? "没有匹配的 Agent" : "暂无定制 Agent"}/> }} columns={[
        { title: "名称 / 标识", width: 190, render: (_, entry) => <Space orientation="vertical" size={2}>
          <Typography.Text strong>{entry.name}</Typography.Text>
          <Typography.Text type="secondary" style={{ overflowWrap: "anywhere" }}>{entry.key}</Typography.Text>
        </Space> },
        { title: "依赖", width: 140, render: (_, entry) => {
          const definition = current(entry)?.definition ?? entry.draft?.definition;
          return `${definition?.skills?.length ?? 0} 个 Skill · ${definition?.mcp?.length ?? 0} 个 MCP`;
        } },
        { title: "组织授权", width: 112, render: (_, entry) => resourceScopeLabel(entry.organizationIds) },
        { title: "当前版本", width: 90, render: (_, entry) => {
          const version = current(entry);
          return version ? `v${version.number}` : "—";
        } },
        { title: "状态", render: (_, entry) => {
          const version = current(entry);
          const issues = version && findUnavailableDependencies(version.definition, catalog, entry.organizationIds);
          const updates = dependencyUpdates(currentPins(entry, catalog), catalog);
          return <Space size={[4, 4]} wrap>
            {version ? <Tag color={version.withdrawnAt ? "warning" : "success"}>{version.withdrawnAt ? "已撤回" : "已发布"}</Tag> : null}
            {entry.draft && <Tag>有草稿</Tag>}
            {!entry.enabled && <Tag color="warning">已停用</Tag>}
            {!!issues?.length && <Tag color="warning">依赖失效</Tag>}
            {!!updates.length && <Tag color="warning">依赖可更新</Tag>}
          </Space>;
        } },
        { title: "操作", fixed: "right", width: 172, render: (_, entry) => <Space size={8} wrap>
          <Button type="link" onClick={() => show(entry.id)}>查看</Button>
          <Button type="link" disabled={!canEdit(entry)} onClick={() => setEditing(entry)}>编辑</Button>
          <Button type="link" onClick={() => setGrant(entry)}>授权</Button>
        </Space> },
      ]}/>
    {selected && <AgentDetails key={"details:" + selected.id} api={api} entry={selected} catalog={catalog} selectedId={selectedId}
      onSelect={setSelectedId} onClose={() => setShownId(undefined)} editEnabled={canEdit(selected)}
      onEdit={() => setEditing(selected)} onGrant={() => setGrant(selected)} onAction={(action) => setPending({ entry: selected, action })}/>}
    {editing && <AgentEditor key={"editor:" + (editing === true ? "new" : editing.id)} api={api} path={path}
      entry={editing === true ? undefined : editing} catalog={catalog} onClose={() => setEditing(undefined)}
      onSaved={async (entry, check) => {
        setEditing(undefined);
        await refresh();
        show(entry.id, "draft");
        if (check) setPending({ entry, action: { type: "publish" } });
      }}/>}
    <OrganizationGrantModal api={api} path={path} entry={grant} open={!!grant} onClose={() => setGrant(undefined)} onSaved={refresh}/>
    {pending && <AgentActionModal api={api} {...pending} onClose={() => setPending(undefined)} onSaved={async (result) => {
      setPending(undefined);
      await refresh();
      if (pending.action.type === "publish") show(pending.entry.id, (result as AgentVersion).id);
      if (pending.action.type === "delete") setShownId(undefined);
    }}/>}
  </section>;
}
