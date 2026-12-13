import { useState } from "react";
import { Alert, Button, Descriptions, Empty, Form, Input, Modal, Select, Space, Table, Tabs, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PageHeader, WorkDrawer, usePermissions, type BrowserApi } from "@mothership/ui";
import { OrganizationGrantDrawer, OrganizationScope, PublicationSummary, ResourceHistory, SystemResourceDrawer } from "@mothership/publications/web";
import { systemResourceKeyPattern, type SystemResourceEntry } from "@mothership/publications/contracts";
import type { ResourceDefinition, ResourceType } from "../contracts";

const path = "/api/extension-resources";
const typePath = "/api/extension-resource-types";
type Entry = SystemResourceEntry<ResourceDefinition, ResourceDefinition & { available: boolean }>;
type Editor = { entry?: Entry; types: ResourceType[] };
type Confirmation = { entry: Entry; action: string; method: string; target: string; enabled?: boolean; warning?: string };

function current(entry: Entry) {
  return entry.versions.find(version => version.id === entry.currentVersionId);
}

function definition(entry: Entry) {
  return entry.draft?.definition ?? current(entry)!.definition;
}

function Details({ value }: { value: ResourceDefinition }) {
  return <Descriptions size="small" column={1} items={[
    { key: "type", label: "资源类型", children: value.title + " · " + value.type },
    { key: "tool", label: "只读工具", children: value.tool + " · 协议 " + value.protocol },
    { key: "description", label: "用途", children: value.description },
    ...Object.entries(value.fields).map(([key, label]) => ({ key: "field." + key, label,
      children: <pre className="ms-version">{value.values[key]}</pre> })),
  ]}/>;
}

function EditorDrawer({ entry, types, api, onClose, onSaved }: Editor & { api: BrowserApi; onClose(): void; onSaved(entry: Entry): void }) {
  type Fields = { name: string; key: string; type: string; values: Record<string, string> };
  const [form] = Form.useForm<Fields>();
  const initial = entry && definition(entry);
  const selected = Form.useWatch("type", form) ?? initial?.type ?? types[0]?.type;
  const type = types.find(row => row.type === selected && (!initial || row.installationId === initial.installationId));
  const save = useMutation({
    mutationFn: async ({ name, key, values }: Fields) => {
      if (!type) throw new Error("未找到启用的扩展类型");
      const definition = { type: type.type, installationId: type.installationId, generation: type.generation, values: values ?? {} };
      return entry ? api<Entry>(path + "/" + entry.id + "/draft", "PUT", { name, revision: entry.revision, definition })
        : api<Entry>(path, "POST", { key, name, definition });
    },
    onSuccess: onSaved,
  });
  return <WorkDrawer open title={entry ? "编辑扩展资源" : "新建扩展资源"} onClose={onClose}
    onSubmit={() => form.submit()} submitting={save.isPending} submitButtonProps={{ disabled: !type }} submitText="保存草稿">
    {save.error && <Alert type="error" showIcon title={save.error.message}/>}
    <Form<Fields> layout="vertical" form={form} disabled={save.isPending} onFinish={values => save.mutate(values)}
      initialValues={{ name: entry?.draft?.name ?? entry?.name, key: entry?.key, type: initial?.type ?? types[0]?.type, values: initial?.values }}>
      <Form.Item name="type" label="资源类型" rules={[{ required: true }]}>
        <Select disabled={!!entry} options={types.map(row => ({ value: row.type, label: row.title + " · " + row.type }))}/>
      </Form.Item>
      <Form.Item name="name" label="名称" rules={[{ required: true, whitespace: true, max: 120 }]}><Input/></Form.Item>
      <Form.Item name="key" label="资源标识" extra="创建后固定" rules={[{ required: true, pattern: new RegExp(systemResourceKeyPattern),
        message: "输入 1–64 位小写字母、数字、下划线或连字符，首位为字母或数字" }]}><Input readOnly={!!entry}/></Form.Item>
      {type && <Typography.Paragraph type="secondary">{type.description}</Typography.Paragraph>}
      {Object.entries(type?.fields ?? {}).map(([field, label]) =>
        <Form.Item key={selected + "." + field} name={["values", field]} label={label} preserve={false}
          rules={[{ required: true, whitespace: true, max: 8192 }]}><Input.TextArea autoSize={{ minRows: 3, maxRows: 10 }}/></Form.Item>)}
    </Form>
  </WorkDrawer>;
}

/** Manages registered resources using platform-owned drafts, immutable versions and grants. */
export function ExtensionResourcesPage({ api }: { api: BrowserApi }) {
  const client = useQueryClient();
  const permissions = usePermissions();
  const entries = useQuery({ queryKey: [path], queryFn: ({ signal }) => api<Entry[]>(path, "GET", undefined, signal) });
  const catalog = useQuery({ queryKey: [typePath], queryFn: ({ signal }) => api<ResourceType[]>(typePath, "GET", undefined, signal) });
  const types = catalog.data ?? [];
  const [view, setView] = useState<string>();
  const [editing, setEditing] = useState<Editor>();
  const [grant, setGrant] = useState<Entry>();
  const [confirm, setConfirm] = useState<Confirmation>();
  const selected = entries.data?.find(row => row.id === view);
  const refresh = () => client.invalidateQueries({ queryKey: [path] });
  const write = useMutation({
    mutationFn: ({ entry, target, method, enabled }: Confirmation) =>
      api(path + "/" + entry.id + target, method, { revision: entry.revision, enabled }),
    onSuccess: () => { setConfirm(undefined); return refresh(); },
    onError: () => refresh(),
  });
  const registered = (entry: Entry) => types.some(type =>
    type.type === definition(entry).type && type.installationId === definition(entry).installationId);
  function actions(entry: Entry) {
    return <>
      {permissions["extensionResource.write"] && <Button type="link" disabled={!registered(entry)}
        onClick={() => setEditing({ entry, types })}>编辑</Button>}
      {permissions["extensionResource.publish"] && entry.draft && <Button type="link" disabled={!registered(entry)}
        onClick={() => setConfirm({ entry, target: "/publish", method: "POST", action: "发布草稿" })}>发布</Button>}
      {permissions["extensionResource.grant"] && <Button type="link" onClick={() => setGrant(entry)}>授权</Button>}
      {permissions["extensionResource.enable"] && <Button type="link" danger={entry.enabled}
        onClick={() => setConfirm({ entry, target: "/enabled", method: "PATCH", enabled: !entry.enabled,
          action: entry.enabled ? "停用" : "启用", warning: entry.enabled ? "所有版本及引用它们的 Agent 将不可用。" : "原授权范围内的成员将恢复访问。" })}>
        {entry.enabled ? "停用" : "启用"}</Button>}
    </>;
  }
  const error = entries.error ?? catalog.error;
  return <section className="ms-page">
    <PageHeader title="扩展资源" description="发布扩展提供的只读工具。授权后，成员可以在工作台直接使用，也可以通过 Agent 调用。"
      extra={permissions["extensionResource.write"] && <Button type="primary" disabled={!types.length} onClick={() => setEditing({ types })}>新建扩展资源</Button>}/>
    {error ? <Alert type="error" showIcon title={error.message} action={<Button onClick={() => {
      void entries.refetch(); void catalog.refetch();
    }}>重试</Button>}/> : catalog.isSuccess && !types.length &&
      <Alert type="info" showIcon title="暂无可用的扩展类型" description="请启用提供资源类型的控制台扩展。已保存的资源和授权将保留。"/>}
    <Table<Entry> rowKey="id" loading={entries.isPending} scroll={{ x: 940 }} dataSource={entries.data}
      locale={{ emptyText: <Empty description="暂无扩展资源"/> }} columns={[
        { title: "名称 / 标识", render: (_, entry) => <><Button type="link" onClick={() => setView(entry.id)}>{entry.name}</Button>
          <div className="ms-cell-note">{entry.key}</div></> },
        { title: "类型", render: (_, entry) => definition(entry).title },
        { title: "使用授权", render: (_, entry) => <OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/> },
        { title: "版本与状态", render: (_, entry) => <Space wrap>
          {entry.draft && <Tag color="warning">草稿</Tag>}
          {entry.currentVersionId && <Tag>v{current(entry)?.number}</Tag>}
          {current(entry)?.withdrawnAt && <Tag color="warning">已撤回</Tag>}
          {!entry.enabled && <Tag color="warning">已停用</Tag>}
          {(!registered(entry) || current(entry)?.definition.available === false) && <Tag color="error">扩展不可用或不兼容</Tag>}
        </Space> },
        { title: "操作", fixed: "right", width: 172, render: (_, entry) => <Space size={8} wrap>
          <Button type="link" onClick={() => setView(entry.id)}>查看</Button>{actions(entry)}
        </Space> },
      ]}/>
    {selected && <SystemResourceDrawer key={selected.id} title={selected.name} subtitle={selected.key} open={!editing && !grant}
      onClose={() => setView(undefined)} actions={actions(selected)}>
      <Tabs items={[
        ...(selected.draft ? [{ key: "draft", label: "草稿", children: <Details value={selected.draft.definition}/> }] : []),
        { key: "versions", label: "发布版本", children: <Table rowKey="id" scroll={{ x: 620 }} dataSource={selected.versions}
          expandable={{ expandedRowRender: row => <Details value={row.definition}/> }} columns={[
            { title: "版本", render: (_, row) => "v" + row.number },
            { title: "名称", dataIndex: "name" },
            { title: "状态", render: (_, row) => !row.definition.available ? "扩展不兼容或不可用" : row.withdrawnAt ? "已撤回" :
              selected.currentVersionId === row.id ? "当前版本" : "历史版本" },
            { title: "操作", fixed: "right", width: 100, render: (_, row) => permissions["extensionResource.publish"] &&
              <Button type="link" danger={!row.withdrawnAt} onClick={() => setConfirm({ entry: selected, action: (row.withdrawnAt ? "恢复" : "撤回") + " v" + row.number,
                target: "/versions/" + row.id + (row.withdrawnAt ? "/restore" : ""), method: row.withdrawnAt ? "POST" : "DELETE",
                warning: row.withdrawnAt ? "引用该版本的 Agent 将按原授权范围恢复访问。" : "引用该版本的 Agent 将暂停使用，不会自动切换版本。" })}>
                {row.withdrawnAt ? "恢复" : "撤回"}</Button> },
          ]}/> },
        { key: "history", label: "操作记录", children: <ResourceHistory api={api} path={path} resourceId={selected.id}/> },
      ]}/>
    </SystemResourceDrawer>}
    {editing && <EditorDrawer {...editing} api={api} onClose={() => setEditing(undefined)} onSaved={entry => {
      setEditing(undefined); setView(entry.id); void refresh();
    }}/>}
    <OrganizationGrantDrawer api={api} path={path} entry={grant} open={!!grant} onClose={() => setGrant(undefined)} onSaved={refresh}/>
    {confirm && <Modal open title={confirm.action + " · " + confirm.entry.name} confirmLoading={write.isPending}
      okText={confirm.action} cancelText="取消" okButtonProps={{ danger: confirm.enabled === false || confirm.method === "DELETE" }}
      onOk={() => write.mutate(confirm)} onCancel={() => { if (!write.isPending) { write.reset(); setConfirm(undefined); } }}>
      {confirm.warning ?? <PublicationSummary api={api} organizationIds={confirm.entry.organizationIds}
        userIds={confirm.entry.userIds} enabled={confirm.entry.enabled} checks={definition(confirm.entry).title}/>}
      {write.error && <Alert type="error" showIcon title={write.error.message}/>}
    </Modal>}
  </section>;
}
