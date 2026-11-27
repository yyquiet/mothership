import { Alert, Button, Card, Collapse, Drawer, Empty, Modal, Select, Space, Table, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { type ResourceDependencyImpact, type ResourceImpactProposal, type SystemPublicationEvent, type SystemVersion } from "@mothership/publications/contracts";
import { DependencyImpactList, OrganizationGrantModal, resourceScopeLabel, type ResourcePageProps } from "@mothership/publications/web";
import { PageHeader, TableDateTime } from "@mothership/ui";
import type { McpPublishedConfig } from "../contracts";
import { currentMcpVersion, McpEditor, type McpEntry } from "./config";
import { ConnectionDetails, McpReport, ToolList, useMcpReport } from "./diagnostics";

const path = "/api/mcp";
type Api = ResourcePageProps["api"];
type Version = SystemVersion<McpPublishedConfig>;
type Action = { method: string; url: string; data: unknown };
type Confirmation = { entry: McpEntry; title: string; description: string; action: Action; proposal?: ResourceImpactProposal };

const eventLabels: Record<SystemPublicationEvent["operation"], string> = {
  create: "新建", saveDraft: "保存草稿", publish: "发布", organizations: "更新组织授权",
  enabled: "变更启停状态", withdraw: "撤回版本", restore: "恢复版本", deleteDraft: "删除草稿", audience: "变更历史授权",
};

function onlineState(entry: McpEntry) {
  const current = currentMcpVersion(entry);
  if (!entry.enabled) return <Tag color="default">已停用</Tag>;
  if (!current) return <Tag color="default">未发布</Tag>;
  if (current.definition.transport === "unconfigured") return <Tag color="warning">待重新配置</Tag>;
  if (current.withdrawnAt) return <Tag color="warning">当前版本已撤回</Tag>;
  return <Tag color="success">已发布</Tag>;
}

function ImpactConfirmation({ api, confirmation, working, error, onClose, onConfirm }: {
  api: Api; confirmation: Confirmation; working: boolean; error: Error | null; onClose: () => void; onConfirm: () => void;
}) {
  const { entry, title, description, proposal } = confirmation;
  const impact = useQuery({ queryKey: [path, entry.id, "impact", entry.revision, proposal], enabled: !!proposal,
    queryFn: () => api<ResourceDependencyImpact[]>(`${path}/${entry.id}/impact`, "POST", { ...proposal, revision: entry.revision }),
  });
  const failure = error ?? impact.error;
  return <Modal open title={title} okText="确认" cancelText="取消" okButtonProps={{ danger: true,
    disabled: !!proposal && (!impact.isSuccess || impact.isFetching) }}
    confirmLoading={working} onOk={onConfirm} onCancel={() => { if (!working) onClose(); }}>
    <Space orientation="vertical" size={12} style={{ width: "100%" }}>
      <Typography.Text>{description}</Typography.Text>
      {proposal && impact.isFetching && <Typography.Text type="secondary">正在检查 Agent 引用…</Typography.Text>}
      {failure && <Alert type="error" showIcon title={failure.message}/>}
      {impact.data && <DependencyImpactList api={api} impacts={impact.data}/>}
    </Space>
  </Modal>;
}

function Candidate({ api, entry, edit, action, busy }: {
  api: Api; entry: McpEntry; edit: () => void; action: (action: Action) => void; busy: boolean;
}) {
  const draft = entry.draft!;
  const resourcePath = path + "/" + entry.id;
  const query = useMcpReport(api, resourcePath + "/test", draft.revision);
  const passed = query.current.data?.state === "passed" && query.current.data.revision === draft.revision && !query.run.isPending;
  return <Card title="候选配置">
    <Space orientation="vertical" size={16} style={{ width: "100%" }}>
      {entry.name !== draft.name && <Typography.Text strong>{draft.name}</Typography.Text>}
      <ConnectionDetails config={draft.definition}/>
      <McpReport title="候选测试" label="测试候选配置" retryLabel="重新测试" query={query} showTools/>
      <Space wrap>
        <Button onClick={edit}>修改草稿</Button>
        <Button type="primary" disabled={!passed} loading={busy} onClick={() =>
          action({ url: resourcePath + "/publish", method: "POST", data: { revision: entry.revision } })}>发布版本</Button>
      </Space>
    </Space>
  </Card>;
}

function VersionDetails({ api, entry, version }: { api: Api; entry: McpEntry; version: Version }) {
  const query = useMcpReport(api, `${path}/${entry.id}/versions/${version.id}/diagnostic`);
  return <>
    <ConnectionDetails config={version.definition}/>
    {version.definition.transport !== "unconfigured" && <>
      <Typography.Text strong>发布工具 · {version.definition.tools.length} 项</Typography.Text>
      <ToolList tools={version.definition.tools}/>
      <McpReport title="运行诊断" label="测试已发布连接" retryLabel="重试运行诊断" query={query}/>
    </>}
  </>;
}

function McpDetail({ api, entry, busy, error, action, edit, grant, confirm }: {
  api: Api; entry: McpEntry; busy: boolean; error: Error | null; action: (action: Action) => void;
  edit: () => void; grant: () => void; confirm: (confirmation: Confirmation) => void;
}) {
  const [selected, select] = useState<string>();
  const current = currentMcpVersion(entry), version = entry.versions.find(item => item.id === selected) ?? current ?? entry.versions[0];
  const resourcePath = path + "/" + entry.id;
  const history = useQuery({ queryKey: [path, entry.id, "history"],
    queryFn: () => api<SystemPublicationEvent[]>(resourcePath + "/history") });
  return <Space orientation="vertical" size={16} style={{ width: "100%" }}>
    {(error ?? history.error) && <Alert type="error" showIcon title={(error ?? history.error)?.message}/>}
    <Space wrap>
      {onlineState(entry)}
      <Tag>{resourceScopeLabel(entry.organizationIds)}</Tag>
      <Typography.Text code style={{ overflowWrap: "anywhere" }}>{entry.key}</Typography.Text>
    </Space>
    <Space wrap>
      <Button onClick={grant}>组织授权</Button>
      {!entry.draft && <Button type="primary" onClick={edit}>新建候选配置</Button>}
      <Button onClick={() => {
        const operation = { url: resourcePath + "/enabled", method: "PATCH", data: { enabled: !entry.enabled, revision: entry.revision } };
        if (!entry.enabled) action(operation);
        else confirm({ entry, title: "停用 MCP", description: "停用将阻止成员使用该 MCP 的所有版本。",
          action: operation, proposal: { enabled: false } });
      }}>{entry.enabled ? "停用" : "启用"}</Button>
      {entry.draft && !entry.versions.length && <Button danger onClick={() => confirm({ entry, title: "删除草稿",
        description: "删除此草稿及其已保存的配置。",
        action: { url: resourcePath + "/draft", method: "DELETE", data: { revision: entry.revision } } })}>删除草稿</Button>}
    </Space>
    {entry.draft && <Candidate key={entry.draft.revision} api={api} entry={entry} edit={edit} action={action} busy={busy}/>}
    <Card title="发布版本">
      {version ? <Space orientation="vertical" size={16} style={{ width: "100%" }}>
        <Space wrap>
          <Select aria-label="发布版本" value={version.id} onChange={select} style={{ minWidth: 178, maxWidth: "100%" }}
            options={entry.versions.map(item => ({ value: item.id, label: `v${item.number}${current?.id === item.id ? " · 当前" : ""}${item.withdrawnAt ? " · 已撤回" : ""}` }))}/>
          <Button type="link" danger={!version.withdrawnAt} onClick={() => {
            const url = resourcePath + "/versions/" + version.id, data = { revision: entry.revision };
            if (version.withdrawnAt) action({ url: url + "/restore", method: "POST", data });
            else confirm({ entry, title: "撤回发布版本", description: `成员将无法继续使用 v${version.number}。`,
              action: { url, method: "DELETE", data }, proposal: { withdrawnVersionId: version.id } });
          }}>{version.withdrawnAt ? "恢复版本" : "撤回版本"}</Button>
        </Space>
        <Typography.Text type="secondary">发布于 {new Date(version.publishedAt).toLocaleString("zh-CN")}</Typography.Text>
        <VersionDetails key={version.id} api={api} entry={entry} version={version}/>
      </Space> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有发布版本"/>}
    </Card>
    <Collapse items={[{ key: "history", label: "操作记录", children: history.data?.length
      ? <Space orientation="vertical">
        {history.data.map(event => <Space key={event.id} wrap>
          <span>{eventLabels[event.operation]}</span>
          <Typography.Text type="secondary">{new Date(event.at).toLocaleString("zh-CN")}</Typography.Text>
        </Space>)}
      </Space>
      : <Typography.Text type="secondary">{history.isPending ? "加载中" : "暂无记录"}</Typography.Text> }]}/>
  </Space>;
}

/** Lists and configures platform-managed MCP resources and their independent organizational grants. */
export function McpPage({ api }: Pick<ResourcePageProps, "api">) {
  const client = useQueryClient();
  const entries = useQuery({ queryKey: [path], queryFn: () => api<McpEntry[]>(path) });
  const [selectedId, select] = useState<string>();
  const [editor, setEditor] = useState<"create" | "edit">();
  const [grantId, setGrantId] = useState<string>();
  const [confirming, confirm] = useState<Confirmation>();
  const selected = entries.data?.find(entry => entry.id === selectedId);
  const refresh = () => client.invalidateQueries({ queryKey: [path] });
  const change = useMutation({ mutationFn: ({ url, method, data }: Action) => api(url, method, data),
    onSuccess: async () => { confirm(undefined); await refresh(); },
  });
  const setSaved = (value: McpEntry) => {
    client.setQueryData<McpEntry[]>([path], prior => [...(prior ?? []).filter(entry => entry.id !== value.id), value].sort((a, b) => a.key.localeCompare(b.key)));
    void refresh();
  };
  return <section className="ms-page">
    <PageHeader title="MCP" description="集中配置 Streamable HTTP 和 stdio 服务，测试后发布并单独授予组织。"/>
    <Space wrap className="ms-toolbar"><Button type="primary" onClick={() => setEditor("create")}>新建 MCP</Button></Space>
    {entries.error && <Alert type="error" showIcon title={entries.error.message}/>}
    <Table<McpEntry> rowKey="id" dataSource={entries.data ?? []} scroll={{ x: 744 }} loading={entries.isPending}
      locale={{ emptyText: "暂无 MCP" }} columns={[
        { title: "名称", width: 170, render: (_, entry) => <Typography.Text strong>{entry.name}</Typography.Text> },
        { title: "连接", width: 112, render: (_, entry) => {
          const state = currentMcpVersion(entry)?.definition ?? entry.draft?.definition;
          return ({ http: "Streamable HTTP", stdio: "stdio", unconfigured: "待配置" } as const)[state?.transport ?? "unconfigured"];
        } },
        { title: "线上状态", width: 138, render: (_, entry) => <Space wrap size={4}>
          {onlineState(entry)}{currentMcpVersion(entry) && <span>v{currentMcpVersion(entry)?.number}</span>}
        </Space> },
        { title: "候选配置", width: 96, render: (_, entry) => entry.draft ? <Tag color="warning">有草稿</Tag> : "—" },
        { title: "组织授权", width: 118, render: (_, entry) => resourceScopeLabel(entry.organizationIds) },
        { title: "更新于", width: 111, render: (_, entry) => <TableDateTime value={entry.updatedAt}/> },
        { title: "操作", width: 120, fixed: "right", render: (_, entry) => <Space size={8} wrap>
          <Button type="link" onClick={() => { change.reset(); select(entry.id); }}>查看</Button>
          <Button type="link" onClick={() => setGrantId(entry.id)}>授权</Button>
        </Space> },
      ]}/>
    <Drawer open={!!selected} title={selected?.name} onClose={() => select(undefined)} size="large" destroyOnHidden>
      {selected && <McpDetail key={selected.id} api={api} entry={selected} error={confirming ? null : change.error} busy={change.isPending}
        action={change.mutate} edit={() => setEditor("edit")} grant={() => setGrantId(selected.id)}
        confirm={value => { change.reset(); confirm(value); }}/>}
    </Drawer>
    {editor && <McpEditor api={api} path={path} entry={editor === "edit" ? selected : undefined}
      onClose={() => setEditor(undefined)} onSaved={value => { setSaved(value); select(value.id); setEditor(undefined); }}/>}
    <OrganizationGrantModal api={api} path={path} entry={entries.data?.find(entry => entry.id === grantId)} open={!!grantId}
      onClose={() => setGrantId(undefined)} onSaved={setSaved}
      checkImpact={(entry, organizationIds) => api(`${path}/${entry.id}/impact`, "POST", { organizationIds, revision: entry.revision })}/>
    {confirming && <ImpactConfirmation api={api} confirmation={confirming} working={change.isPending} error={change.error}
      onClose={() => { change.reset(); confirm(undefined); }} onConfirm={() => change.mutate(confirming.action)}/>}
  </section>;
}
