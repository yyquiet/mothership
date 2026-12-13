import { useEffect, useState } from "react";
import { Alert, Button, Empty, Form, Input, Modal, Space, Spin, Table, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PageHeader, WorkDrawer, usePermissions, type BrowserApi } from "@mothership/ui";
import { DependencyImpactList, OrganizationGrantDrawer, OrganizationScope, PublicationSummary } from "@mothership/publications/web";
import { systemResourceKeyPattern, type ResourceImpactProposal } from "@mothership/publications/contracts";
import type { ResourceType } from "../contracts";
import { ResourceDetails } from "./detail";
import { current, path, readImpact, resourceApi, typePath, type Entry } from "./resource";

type Confirmation = {
  entry: Entry; action: string; method: "POST" | "DELETE" | "PATCH"; target: string;
  enabled?: boolean; warning?: string; proposal?: ResourceImpactProposal;
};

function EditorDrawer({ entry, type, api, onClose, onSaved }: {
  entry?: Entry; type: ResourceType; api: BrowserApi; onClose(): void; onSaved(entry: Entry): void;
}) {
  type Fields = { name: string; key: string; values: Record<string, string> };
  const [form] = Form.useForm<Fields>();
  const initial = entry && (entry.draft ?? current(entry));
  const save = useMutation({
    mutationFn: ({ name, key, values }: Fields) => {
      const definition = { type: type.type, installationId: type.installationId, generation: type.generation, values: values ?? {} };
      return entry ? api<Entry>(path + "/" + entry.id + "/draft", "PUT", { name, revision: entry.revision, definition })
        : api<Entry>(path, "POST", { key, name, definition });
    },
    onSuccess: onSaved,
  });
  return <WorkDrawer open title={(entry ? "编辑" : "新建") + type.title} onClose={onClose}
    onSubmit={() => form.submit()} submitting={save.isPending} submitText="保存草稿">
    {save.error && <Alert type="error" showIcon title={save.error.message}/>}
    <Form<Fields> layout="vertical" form={form} disabled={save.isPending} onFinish={values => save.mutate(values)}
      initialValues={{ name: initial?.name, key: entry?.key, values: initial?.definition.values }}>
      <Form.Item name="name" label="名称" rules={[{ required: true, whitespace: true, max: 120 }]}><Input/></Form.Item>
      <Form.Item name="key" label="资源标识" extra="创建后固定" rules={[{ required: true, pattern: new RegExp(systemResourceKeyPattern),
        message: "输入 1–64 位小写字母、数字、下划线或连字符，首位为字母或数字" }]}><Input readOnly={!!entry}/></Form.Item>
      {Object.entries(type.fields).map(([field, label]) =>
        <Form.Item key={field} name={["values", field]} label={label} rules={[{ required: true, whitespace: true, max: 8192 }]}>
          <Input.TextArea autoSize={{ minRows: 3, maxRows: 10 }}/>
        </Form.Item>)}
      <Typography.Text type="secondary">{entry?.currentVersionId ? "保存草稿不会更改当前发布版。" : "发布后仍需单独授予使用权限。"}</Typography.Text>
    </Form>
  </WorkDrawer>;
}

function ConfirmAction({ api, type, request, onClose, refresh }: {
  api: BrowserApi; type: ResourceType; request: Confirmation; onClose(): void; refresh(): Promise<void>;
}) {
  const { entry, action, method, target, enabled, warning, proposal } = request;
  const canRead = !!usePermissions()["agent.read"];
  const impact = useQuery({
    queryKey: [path, entry.id, "impact", entry.revision, proposal], enabled: canRead && !!proposal, staleTime: 0,
    queryFn: () => readImpact(api, entry, proposal!),
  });
  const write = useMutation({
    mutationFn: () => api(path + "/" + entry.id + target, method, { revision: entry.revision, enabled }),
    onSuccess: () => { onClose(); return refresh(); },
    onError: refresh,
  });
  return <Modal open title={action + " · " + (target === "/publish" ? entry.draft?.name : entry.name)}
    confirmLoading={write.isPending} okText={action} cancelText="取消" cancelButtonProps={{ disabled: write.isPending }}
    okButtonProps={{ danger: !!proposal, disabled: impact.isFetching || impact.isError }}
    onOk={() => write.mutate()} onCancel={() => { if (!write.isPending) onClose(); }}>
    <Space orientation="vertical" className="ms-full-width">
      {warning ?? <PublicationSummary api={api} organizationIds={entry.organizationIds}
        userIds={entry.userIds} enabled={entry.enabled} checks={type.title}/>}
      {proposal && !canRead && <Typography.Text type="secondary">没有 Agent 读取权限，无法列出受影响的引用。</Typography.Text>}
      {impact.isFetching && <Spin/>}
      {impact.error && <Alert type="error" showIcon title={impact.error.message}
        action={<Button onClick={() => void impact.refetch()}>重试</Button>}/>}
      {impact.data && <DependencyImpactList api={api} impacts={impact.data}/>}
      {write.error && <Alert type="error" showIcon title={write.error.message}/>}
    </Space>
  </Modal>;
}

function TypePage({ api, type }: { api: BrowserApi; type: ResourceType }) {
  const client = useQueryClient();
  const permissions = usePermissions();
  const entries = useQuery({ queryKey: [path, type.type, type.installationId, type.generation], retry: false,
    queryFn: ({ signal }) => api<Entry[]>(path, "GET", undefined, signal) });
  const [search, setSearch] = useState("");
  const [view, setView] = useState<string>();
  const [editing, setEditing] = useState<true | Entry>();
  const [grant, setGrant] = useState<Entry>();
  const [confirm, setConfirm] = useState<Confirmation>();
  const rows = entries.error ? [] : entries.data ?? [];
  const selected = rows.find(row => row.id === view);
  const filter = search.trim().toLocaleLowerCase();
  const visible = rows.filter(row => [row.name, row.key, row.draft?.name].some(value => value?.toLocaleLowerCase().includes(filter)));
  const refresh = () => client.invalidateQueries({ queryKey: [path] });
  function actions(entry: Entry) {
    return <>
      {permissions["extensionResource.write"] && <Button type="link" onClick={() => setEditing(entry)}>编辑</Button>}
      {permissions["extensionResource.grant"] && <Button type="link" onClick={() => setGrant(entry)}>授权</Button>}
      {permissions["extensionResource.enable"] && <Button type="link" danger={entry.enabled}
        onClick={() => setConfirm({ entry, target: "/enabled", method: "PATCH", enabled: !entry.enabled,
          proposal: entry.enabled ? { enabled: false } : undefined, action: entry.enabled ? "停用" : "启用",
          warning: entry.enabled ? "所有版本及引用它们的 Agent 将暂停使用。" : "启用后仍需有效版本和使用授权。" })}>
        {entry.enabled ? "停用" : "启用"}</Button>}
    </>;
  }
  return <section className="ms-page">
    <PageHeader title={type.title} description="工作台使用当前发布版，Agent 保留固定版本。"
      extra={permissions["extensionResource.write"] && <Button type="primary" disabled={!entries.isSuccess} onClick={() => setEditing(true)}>新建{type.title}</Button>}/>
    <div className="ms-toolbar">
      <Input aria-label={"搜索" + type.title} placeholder="搜索名称、标识" allowClear value={search} style={{ maxWidth: 340 }}
        onChange={event => setSearch(event.target.value)}/>
      <Typography.Text type="secondary">新资源默认无授权，发布和授权分别管理。</Typography.Text>
    </div>
    {entries.error && <Alert type="error" showIcon title={entries.error.message} action={<Button onClick={() => {
      void client.invalidateQueries({ queryKey: [typePath] });
      void entries.refetch();
    }}>重试</Button>}/>}
    <Table<Entry> rowKey="id" loading={entries.isPending} scroll={{ x: 820 }} dataSource={visible} pagination={{ hideOnSinglePage: true }}
      locale={{ emptyText: entries.error ? "列表读取失败" : filter ? "没有匹配的" + type.title : "暂无" + type.title }} columns={[
        { title: "名称 / 标识", render: (_, entry) => <>
          <Button type="link" style={{ whiteSpace: "normal", overflowWrap: "anywhere", height: "auto" }}
            onClick={() => setView(entry.id)}>{entry.name}</Button>
          <div className="ms-cell-note" style={{ overflowWrap: "anywhere" }}>{entry.key}</div>
        </> },
        { title: "当前版本", width: 100, render: (_, entry) => current(entry) ? "v" + current(entry)?.number : "—" },
        { title: "使用授权", width: 148, render: (_, entry) => <OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/> },
        { title: "发布状态", width: 164, render: (_, entry) => <Space wrap size={4}>
          {entry.currentVersionId ? current(entry)?.withdrawnAt ? <Tag color="error">当前版本已撤回</Tag> : <Tag color="success">已发布</Tag>
            : <Tag color="warning">待发布</Tag>}
          {!!entry.currentVersionId && entry.draft && <Tag color="warning">有待发布草稿</Tag>}
          {!entry.enabled && <Tag>已停用</Tag>}
          {current(entry)?.definition.available === false && <Tag color="error">协议不兼容</Tag>}
        </Space> },
        { title: "操作", fixed: "right", width: 194, render: (_, entry) => <Space size={8} wrap>
          <Button type="link" onClick={() => setView(entry.id)}>查看</Button>{actions(entry)}
        </Space> },
      ]}/>
    {selected && <ResourceDetails key={selected.id} api={api} entry={selected} open={!editing && !grant}
      onClose={() => setView(undefined)} actions={<>
        {permissions["extensionResource.publish"] && selected.draft && <Button type="primary"
          onClick={() => setConfirm({ entry: selected, target: "/publish", method: "POST", action: "发布草稿" })}>发布草稿</Button>}
        {actions(selected)}
      </>} onVersion={row => setConfirm({ entry: selected, action: (row.withdrawnAt ? "恢复" : "撤回") + " v" + row.number,
        target: "/versions/" + row.id + (row.withdrawnAt ? "/restore" : ""), method: row.withdrawnAt ? "POST" : "DELETE",
        proposal: row.withdrawnAt ? undefined : { withdrawnVersionId: row.id },
        warning: row.withdrawnAt ? "恢复后仍需验证启用状态、使用授权和固定依赖。" : "引用该版本的 Agent 将暂停使用，不会自动切换版本。" })}/>}
    {editing && <EditorDrawer type={type} entry={editing === true ? undefined : editing} api={api} onClose={() => setEditing(undefined)} onSaved={entry => {
      setEditing(undefined); setView(entry.id); void refresh();
    }}/>}
    <OrganizationGrantDrawer api={api} path={path} entry={grant} open={!!grant} onClose={() => setGrant(undefined)} onSaved={refresh}
      checkImpact={permissions["agent.read"] ? (entry, organizationIds, userIds) => readImpact(api, entry, { organizationIds, userIds }) : undefined}/>
    {confirm && <ConfirmAction api={api} type={type} request={confirm} onClose={() => setConfirm(undefined)} refresh={refresh}/>}
  </section>;
}

/** The shell supplies its authorized catalog. Standalone callers may still resolve the old collection URL. */
export function ExtensionResourcesPage({ api, type, types, onSelectType }: {
  api: BrowserApi; type?: string; types?: readonly ResourceType[]; onSelectType?(type: string): void;
}) {
  const catalog = useQuery({ queryKey: [typePath], enabled: !types,
    queryFn: ({ signal }) => api<ResourceType[]>(typePath, "GET", undefined, signal) });
  const [choice, setChoice] = useState<string>();
  const entries = types ?? catalog.data ?? [];
  const key = type ?? choice;
  const active = key ? entries.find(row => row.type === key) : entries.length === 1 ? entries[0] : undefined;
  useEffect(() => {
    if (!type && active && onSelectType) onSelectType(active.type);
  }, [type, active, onSelectType]);
  if (!types && catalog.isPending) return <Spin/>;
  if (!types && catalog.error) return <Alert type="error" showIcon title={catalog.error.message}
    action={<Button onClick={() => void catalog.refetch()}>重试</Button>}/>;
  if (!key && entries.length > 1) return <section className="ms-page">
    <PageHeader title="选择资源类型"/>
    <Space wrap>{entries.map(row => <Button key={row.type} onClick={() => (onSelectType ?? setChoice)(row.type)}>
      {row.title} · {row.type}
    </Button>)}</Space>
  </section>;
  if (!active || active.pageKey) return <Empty description={!entries.length ? "暂无可用资源类型" : "此入口不可用"}/>;
  return <TypePage key={active.type + ":" + active.installationId + ":" + active.generation} api={resourceApi(api, active)} type={active}/>;
}
