import { Alert, Button, Form, Input, Popconfirm, Select, Space, Table, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { PageHeader, WorkDrawer, type BrowserApi } from "@mothership/ui";

export type ResourcePageProps = {
  api: BrowserApi;
  organizationId: string;
  platformAdmin?: boolean;
};

type Version<T> = { id: string; number: number; definition: T; publishedAt: string; withdrawnAt: string | null };
type Entry<T> = { id: string; key: string; name: string; audience: string[] | null; versions: Version<T>[] };
type Event = { id: string; operation: "publish" | "withdraw" | "restore" | "audience"; versionId: string | null; at: string; userId: string };
type Member = { id: string; name: string; email: string; active: boolean };
type FormValues<T> = { key: string; name: string; scope: "all" | "selected"; members?: string[]; definition: T };

/** Renders the shared publication list, version history, and audience editor. */
export function PublicationPage<T extends object>({ api, organizationId, segment, title, fields, extra, notice, readOnly, versionIssues }: ResourcePageProps & {
  segment: string; title: string; fields: ReactNode; extra?: ReactNode; notice?: string; readOnly?: boolean; versionIssues?: (definition: T) => string[];
}) {
  const base = `/api/organizations/${organizationId}`;
  const path = base + "/" + segment;
  const client = useQueryClient();
  const entries = useQuery({ queryKey: [path], queryFn: () => api<Entry<T>[]>(path) });
  const members = useQuery({ queryKey: [base + "/members"], queryFn: () => api<Member[]>(base + "/members") });
  const [showing, setShowing] = useState<string>();
  const [editing, setEditing] = useState<"create" | "version" | "audience">();
  const [form] = Form.useForm<FormValues<T>>();
  const selected = entries.data?.find(({ id }) => id === showing);
  const latest = selected?.versions[0];
  const issues = latest && !latest.withdrawnAt ? versionIssues?.(latest.definition) ?? [] : [];
  const scope = Form.useWatch("scope", form);
  const history = useQuery({ queryKey: [path, showing, "history"], enabled: !!showing,
    queryFn: () => api<Event[]>(path + "/" + showing + "/history") });
  const mutation = useMutation({
    mutationFn: ({ url, method, data }: { url: string; method: string; data?: unknown }) => api(url, method, data),
    onSuccess: async () => { setEditing(undefined); await client.invalidateQueries({ queryKey: [path] }); },
  });
  function edit(mode: typeof editing) {
    if (mode !== "create" && !selected) return;
    mutation.reset();
    form.resetFields();
    form.setFieldsValue(mode === "create" ? { scope: "all" } : {
      key: selected?.key, name: selected?.name, scope: selected?.audience === null ? "all" : "selected",
      members: selected?.audience ?? [], ...(latest && { definition: latest.definition }),
    } as Parameters<typeof form.setFieldsValue>[0]);
    setEditing(mode);
  }
  const failure = mutation.error ?? entries.error ?? members.error ?? history.error;
  return <section className="ms-page">
    <PageHeader title={title} description={notice}/>
    <Space wrap className="ms-toolbar">
      <Button type="primary" disabled={readOnly} onClick={() => edit("create")}>发布资源</Button>{extra}
    </Space>
    {!editing && failure && <Alert type="error" title={failure.message}/>}
    <Table<Entry<T>> rowKey="id" scroll={{ x: 640 }} dataSource={entries.data ?? []} loading={entries.isPending} columns={[
      { title: "名称", render: (_, row) => <Button type="link" onClick={() => { mutation.reset(); setShowing(row.id); }}>{row.name}</Button> },
      { title: "标识", dataIndex: "key" },
      { title: "版本", render: (_, row) => `v${row.versions[0]?.number}` },
      { title: "发布范围", render: (_, row) => row.audience === null ? "全组织" : `${row.audience.length} 位成员` },
      { title: "状态", render: (_, row) => {
        const version = row.versions[0];
        if (version?.withdrawnAt) return <Tag>已下架</Tag>;
        if (version && versionIssues?.(version.definition).length) return <Tag color="warning">依赖失效</Tag>;
        return <Tag color="success">已发布</Tag>;
      } },
    ]}/>
    <WorkDrawer footer={null} open={!!selected && !editing} title={selected?.name} onClose={() => setShowing(undefined)} size="large"
      extra={<Space wrap><Button disabled={readOnly} onClick={() => edit("audience")}>改发布范围</Button><Button disabled={readOnly} type="primary" onClick={() => edit("version")}>{issues.length ? "修复依赖" : "发布新版本"}</Button></Space>}>
      {!editing && mutation.error && <Alert type="error" title={mutation.error.message}/>}
      {issues.length > 0 && <Alert type="warning" showIcon className="ms-section-error" title="当前版本无法出现在成员工作台"
        description={issues.join("；") + "。可恢复原依赖的上架或授权，也可选择可用依赖并发布新的 Agent 版本。"}/>}
      {selected?.versions.map((entry) => <div key={entry.id} className="ms-version">
        <Space wrap><Typography.Text strong>v{entry.number}</Typography.Text>
          <Tag>{entry.withdrawnAt ? "已下架" : "已发布"}</Tag>
          <Typography.Text type="secondary">{new Date(entry.publishedAt).toLocaleString()}</Typography.Text>
          {!readOnly && <Popconfirm
            title={entry.withdrawnAt ? `恢复上架 v${entry.number}？` : "下架后，引用此版本的 Agent 也将无法启动"}
            description={entry.withdrawnAt ? "保留原版本 ID 和配置，按当前发布范围及授权恢复可用。" : undefined}
            okText={entry.withdrawnAt ? "恢复上架" : "下架"} cancelText="取消"
            onConfirm={() => mutation.mutate({
              url: `${path}/${selected.id}/versions/${entry.id}${entry.withdrawnAt ? "/restore" : ""}`,
              method: entry.withdrawnAt ? "POST" : "DELETE",
            })}>
            <Button type="link" danger={!entry.withdrawnAt} disabled={mutation.isPending} size="small">{entry.withdrawnAt ? "恢复上架" : "下架"}</Button>
          </Popconfirm>}
        </Space>
        <details><summary>预览定义 · {entry.id}</summary><pre>{JSON.stringify(entry.definition, null, 2)}</pre></details>
      </div>)}
      <Typography.Title level={5}>操作记录</Typography.Title>
      {history.data?.map((entry) => {
        const version = selected?.versions.find(({ id }) => id === entry.versionId);
        return <div key={entry.id} className="ms-history-entry">{new Date(entry.at).toLocaleString()} · {{
          publish: "发布", withdraw: "下架", restore: "恢复上架", audience: "修改范围",
        }[entry.operation]}{version && ` v${version.number}`} · {entry.userId}</div>;
      })}
    </WorkDrawer>
    <WorkDrawer open={!!editing} title={editing === "create" ? "发布资源" : editing === "version" ? "发布新版本" : "发布范围"}
      onClose={() => { mutation.reset(); setEditing(undefined); }} onSubmit={() => form.submit()} submitting={mutation.isPending}>
      <Form form={form} layout="vertical" onFinish={(values) => {
        const audience = values.scope === "all" ? null : values.members ?? [];
        if (editing === "create") mutation.mutate({ url: path, method: "POST", data: { key: values.key, name: values.name, audience, definition: values.definition } });
        if (editing === "version" && selected) mutation.mutate({ url: path + "/" + selected.id + "/versions", method: "POST",
          data: { name: values.name, definition: values.definition } });
        if (editing === "audience" && selected) mutation.mutate({ url: path + "/" + selected.id + "/audience", method: "PATCH", data: { audience } });
      }}>
        {mutation.error && <Alert type="error" title={mutation.error.message}/>}
        {editing === "create" && <Form.Item name="key" label="资源标识（发布后固定）"
          rules={[{ required: true, pattern: /^[a-z][a-z0-9_-]{0,30}$/ }]}><Input placeholder="例如 company-search"/></Form.Item>}
        {editing !== "audience" && <>
          <Form.Item name="name" label="显示名" rules={[{ required: true, max: 120 }]}><Input/></Form.Item>{fields}
        </>}
        {editing !== "version" && <>
          <Form.Item name="scope" label="发布范围" rules={[{ required: true }]}><Select options={[
            { value: "all", label: "全组织" }, { value: "selected", label: "指定成员" },
          ]}/></Form.Item>
          {scope === "selected" && <Form.Item name="members" label="成员"><Select mode="multiple" optionFilterProp="label"
            options={members.data?.filter(({ active }) => active).map(({ id, name, email }) => ({ value: id, label: `${name} · ${email}` }))}/></Form.Item>}
        </>}
      </Form>
    </WorkDrawer>
  </section>;
}

export { DependencyImpactList, OrganizationGrantDrawer, resourceScopeLabel } from "./organization-grant";
export type { OrganizationGrantEntry } from "./organization-grant";
export { OrganizationScope, PublicationSummary, ResourceHistory, ResourceReferenceList, SystemResourceDrawer } from "./resource-detail";
export { DependencyWarnings, useGrantCheck } from "./dependency-warnings";
