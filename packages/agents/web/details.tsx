import { Alert, Button, Descriptions, Dropdown, Space, Table, Tabs, Tag, Typography } from "antd";
import { OrganizationScope, SystemResourceDrawer, type ResourcePageProps } from "@mothership/publications/web";
import { usePermissions, TableDateTime } from "@mothership/ui";
import type { OrganizationIds, SystemVersion } from "@mothership/publications/contracts";
import type { AgentDefinition, DependencyKind } from "../contracts";
import type { AgentEntry } from "./editor";
import type { AgentAction } from "./actions";
import { dependencyKinds, dependencyLabels, dependencyProblem, dependencySuccessor, findUnavailableDependencies, findVersion, hasUnverifiedDependencies,
  preferredAgentVersion, type AgentDependencyCatalog } from "./dependencies";
import { DependencyMeta, InstructionPreview } from "./presentation";

type Api = ResourcePageProps["api"];
export type AgentVersion = SystemVersion<AgentDefinition>;
export type AgentTab = "overview" | "versions" | "access";

/** Reads the current publication pointer without falling back to an older version. */
export function currentAgentVersion(entry: AgentEntry) {
  return entry.versions.find(({ id }) => id === entry.currentVersionId);
}

function VersionStatus({ entry, version }: { entry: AgentEntry; version?: AgentVersion }) {
  if (!version) return <Tag color="warning">草稿</Tag>;
  if (version.withdrawnAt) return <Tag color="error">已撤回</Tag>;
  return version.id === entry.currentVersionId ? <Tag color="success">当前发布</Tag> : <Tag>历史版本</Tag>;
}

function AgentVersions({ entry, onView, onAction }: {
  entry: AgentEntry; onView: (id: string) => void; onAction: (action: AgentAction) => void;
}) {
  const permissions = usePermissions();
  const rows: { id: string; description: string; version?: AgentVersion }[] = [
    ...(entry.draft ? [{ id: "draft", description: entry.draft.definition.description }] : []),
    ...entry.versions.map((version) => ({ id: version.id, description: version.definition.description, version }))];
  return <Space orientation="vertical" size={16} className="ms-full-width">
    <Alert type="info" title="从历史版本复制草稿后，可重新检查并发布。查看历史版本不会切换当前发布。"/>
    <Table rowKey="id" dataSource={rows} pagination={false} scroll={{ x: 700 }} size="small" columns={[
      { title: "版本 / 状态", width: 122, render: (_, row) => <Space orientation="vertical" size={4}>
        <Typography.Text strong>{row.version ? `v${row.version.number}` : "待发布"}</Typography.Text>
        <VersionStatus entry={entry} version={row.version}/>
      </Space> },
      { title: "内容摘要", render: (_, row) => <Typography.Paragraph ellipsis={{ rows: 2 }} className="agent-version-description">
        {row.description}
      </Typography.Paragraph> },
      { title: "更新说明", width: 168, render: (_, row) => <div className="agent-version-notes">{row.version?.notes || "—"}</div> },
      { title: "发布时间", width: 104, render: (_, row) => <TableDateTime value={row.version?.publishedAt}/> },
      { title: "操作", fixed: "right", width: 202, render: (_, { id, version }) => <Space size={8} wrap>
          <Button type="link" size="small" onClick={() => onView(id)}>查看</Button>
          {version ? <>
            {!version.withdrawnAt && permissions["agent.write"] && <Button type="link" size="small" onClick={() => onAction({ type: "copy", version })}>复制为草稿</Button>}
            {permissions["agent.publish"] && <Button type="link" size="small" danger={!version.withdrawnAt}
              onClick={() => onAction({ type: version.withdrawnAt ? "restore" : "withdraw", version })}>
              {version.withdrawnAt ? "恢复" : "撤回"}
            </Button>}
          </> : <>
            {permissions["agent.publish"] && <Button type="link" size="small" onClick={() => onAction({ type: "publish" })}>检查并发布</Button>}
            {permissions["agent.write"] && <Button type="link" size="small" danger onClick={() => onAction({ type: entry.versions.length ? "discard" : "delete" })}>
              {entry.versions.length ? "丢弃草稿" : "删除未发布资源"}
            </Button>}
          </>}
        </Space> },
    ]}/>
  </Space>;
}

function AgentOverview({ api, entry, catalog, definition, isDraft, refs, onAction, onView }: {
  api: Api; entry: AgentEntry; catalog: AgentDependencyCatalog; definition?: AgentDefinition; isDraft: boolean;
  refs: Pick<AgentDefinition, DependencyKind>; onAction: (action: AgentAction) => void; onView: (id: string) => void;
}) {
  const permissions = usePermissions();
  const latest = currentAgentVersion(entry);
  const issues = findUnavailableDependencies(refs, catalog, entry.organizationIds);
  return <Space orientation="vertical" size={16} className="ms-full-width">
    {isDraft && <Alert type="warning" title={latest ? `当前预览未发布草稿，线上版本为 v${latest.number}。` : "当前预览未发布草稿。"}
      action={<Space wrap>
        {permissions["agent.publish"] && <Button type="link" size="small" onClick={() => onAction({ type: "publish" })}>检查并发布</Button>}
        {latest && <Button type="link" size="small" onClick={() => onView(latest.id)}>查看当前发布</Button>}
      </Space>}/>}
    {!isDraft && entry.draft && <Alert type="info" title="有待发布草稿"
      action={<Button type="link" size="small" onClick={() => onView("draft")}>预览草稿</Button>}/>}
    <Alert type="info" title="模型跟随 DSH 当前选择"
      description="切换 Agent 时沿用用户选择的模型。此 Agent 只加载下列系统资源，个人资源按 DSH 原生设置管理。"/>
    <div className="agent-overview-grid">
      <section>
        <Typography.Title level={5}>系统指令 · 只读预览</Typography.Title>
        <InstructionPreview instructions={definition?.instructions}/>
      </section>
      <section>
        <Typography.Title level={5}>{isDraft ? "草稿的资源组合" : "已发布的资源组合"}</Typography.Title>
        <div className="agent-choice-list">
          {dependencyKinds.every((kind) => !refs[kind]?.length) && <div className="agent-choice">
            仅使用系统指令，未选择系统资源。
          </div>}
          {dependencyKinds.flatMap((kind) => (refs[kind] ?? []).map((id) => {
            const label = dependencyLabels[kind];
            const match = findVersion(catalog[kind] ?? [], id);
            if (!match) return <div className="agent-choice agent-choice-content" key={kind + id}>
              <span><Typography.Text strong>{label} 固定版本</Typography.Text>
                <Typography.Text type="secondary" className="agent-choice-meta">{id}</Typography.Text>
                {catalog[kind] && <Typography.Text type="danger" className="agent-choice-meta">依赖资源已删除或版本不存在；请编辑并移除或重新选择依赖。</Typography.Text>}</span>
              <Tag color="error">{catalog[kind] ? "版本不存在" : "目录暂不可用"}</Tag>
            </div>;
            const { resource, version } = match;
            const problem = dependencyProblem(resource, version, entry.organizationIds);
            const next = dependencySuccessor(resource, id);
            return <div className="agent-choice agent-choice-content" key={kind + id}>
              <span>
                <Typography.Text strong>{resource.name}</Typography.Text>
                <Typography.Text type="secondary" className="agent-choice-meta">{kind === "knowledge" ? `${label} · 当前上游资料` : `${label} · 固定 v${version.number}`}</Typography.Text>
                <DependencyMeta api={api} kind={kind} resource={resource} version={version} grants={entry.organizationIds}/>
              </span>
              <Space orientation="vertical" size={4} className="agent-choice-status">
                {problem && <Tag color="error">{problem.replace(/^的/, "")}</Tag>}
                {next && <Tag color="warning">可更新到 v{next.number}</Tag>}
                {!problem && !next && <Tag color="success">当前可用</Tag>}
              </Space>
            </div>;
          }))}
        </div>
      </section>
    </div>
    <section className="agent-authorization">
      <Typography.Title level={5}>授权 · <OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/></Typography.Title>
      <DependencyCoverage issues={issues} unverified={hasUnverifiedDependencies(refs, catalog)} organizationIds={entry.organizationIds} userIds={entry.userIds}/>
    </section>
  </Space>;
}

function DependencyCoverage({ issues, organizationIds, userIds, unverified }: { issues: string[]; organizationIds: OrganizationIds; userIds?: string[]; unverified: boolean }) {
  if (issues.length || unverified) return <Space orientation="vertical" size={8} className="ms-full-width">
    {issues.length > 0 && <Alert type="warning" showIcon title="请核对依赖及授权范围" description={<ul className="agent-change-list">
      {[...new Set(issues)].map((issue) => <li key={issue}>{issue}</li>)}
    </ul>}/>}
    {unverified && <Alert type="warning" showIcon title="依赖目录暂不可用，无法核对完整的授权覆盖"/>}
  </Space>;
  return <Typography.Text type="secondary">{organizationIds?.length === 0 && !userIds?.length
    ? "当前无授权，可先完成发布。添加授权时会检查依赖覆盖。"
    : "实际使用时按所在组织与个人授权核对全部固定依赖。"}</Typography.Text>;
}

/** Displays the selected Agent version and provides draft, history, and access controls. */
export function AgentDetails({ api, entry, catalog, selectedId, tab, onView, onTab, onClose, onEdit, onGrant, onAction,
  editEnabled, hasUpdates, open = true }: {
  api: Api; entry: AgentEntry; catalog: AgentDependencyCatalog; selectedId?: string; tab: AgentTab;
  onView: (id: string) => void; onTab: (tab: AgentTab) => void; onClose: () => void;
  onEdit: (refresh?: boolean) => void; onGrant: () => void; onAction: (action: AgentAction) => void;
  editEnabled: boolean; hasUpdates: boolean; open?: boolean;
}) {
  const permissions = usePermissions();
  const explicit = selectedId === "draft" && entry.draft || entry.versions.some(({ id }) => id === selectedId) ? selectedId : undefined;
  const selection = preferredAgentVersion(entry, explicit);
  const isDraft = selection === "draft";
  const version = entry.versions.find(({ id }) => id === selection);
  const candidate = isDraft ? entry.draft : version;
  const refs = isDraft ? {
    skills: Object.values(entry.draft?.definition.pins?.skills ?? {}),
    mcp: Object.values(entry.draft?.definition.pins?.mcp ?? {}),
    knowledge: Object.values(entry.draft?.definition.pins?.knowledge ?? {}),
    extensionResources: Object.values(entry.draft?.definition.pins?.extensionResources ?? {}),
  } : version?.definition ?? {};
  const active = entry.versions.filter(({ withdrawnAt }) => !withdrawnAt);
  const publishedIssues = active.flatMap(({ definition }) => findUnavailableDependencies(definition, catalog, entry.organizationIds));
  const more = [
    ...(permissions["agent.enable"] ? [{ key: "enabled", label: entry.enabled ? "停用资源" : "启用资源", danger: entry.enabled }] : []),
    { key: "history", label: "操作记录" },
    ...(permissions["agent.write"] ? [{ key: "delete", label: "删除 Agent", danger: true }] : []),
  ];
  return <SystemResourceDrawer open={open} title={candidate?.name ?? entry.name}
    status={<Space size={4} wrap>
      {version && <Tag>v{version.number}</Tag>}
      <VersionStatus entry={entry} version={version}/>
      <Tag color={entry.enabled ? "default" : "warning"}>{entry.enabled ? "已启用" : "已停用"}</Tag>
    </Space>}
    subtitle={<>{candidate?.definition.description} <Typography.Text type="secondary" code>{entry.key}</Typography.Text></>}
    actions={<>
      {permissions["agent.write"] && <Button onClick={() => onEdit()} disabled={!editEnabled}>编辑草稿</Button>}
      {permissions["agent.write"] && <Button onClick={() => onEdit(true)} disabled={!editEnabled || !hasUpdates}>更新依赖</Button>}
      <Dropdown trigger={["click"]} menu={{ items: more, onClick: ({ key }) => {
        if (key === "enabled") onAction({ type: "enabled", enabled: !entry.enabled });
        if (key === "history") onAction({ type: "history" });
        if (key === "delete") onAction({ type: "delete" });
      } }}><Button>更多 ▾</Button></Dropdown>
    </>} onClose={onClose}>
    <Tabs activeKey={tab} onChange={(key) => onTab(key as AgentTab)} items={[
      { key: "overview", label: "概览", children: <AgentOverview api={api} entry={entry} catalog={catalog} definition={candidate?.definition}
        isDraft={isDraft} refs={refs} onAction={onAction} onView={onView}/> },
      { key: "versions", label: "版本与草稿", children: <AgentVersions entry={entry} onAction={onAction} onView={onView}/> },
      { key: "access", label: "授权与引用", children: <Descriptions size="small" column={1} items={[
        { key: "scope", label: "使用授权", children: <Space wrap>
          <OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/>
          {permissions["agent.grant"] && <Button type="link" size="small" onClick={onGrant}>修改授权</Button>}
        </Space> },
        { key: "rule", label: "授权规则", children: "新资源默认无授权。全部组织包含以后新增的启用组织。" },
        { key: "enabled", label: "资源状态", children: <Tag color={entry.enabled ? "success" : "warning"}>
          {entry.enabled ? "已启用" : "已停用"}
        </Tag> },
        { key: "dependencies", label: "依赖覆盖", children: active.length > 0 ? <DependencyCoverage issues={publishedIssues}
          unverified={active.some(({ definition }) => hasUnverifiedDependencies(definition, catalog))}
          organizationIds={entry.organizationIds} userIds={entry.userIds}/> : "等待发布后核对依赖覆盖。" },
      ]}/> },
    ]}/>
  </SystemResourceDrawer>;
}
