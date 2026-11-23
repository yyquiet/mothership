import { Alert, Button, Form, Input, Select, Space, Table, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

export { LoginPage } from "./login";

type Api = <T>(path: string, method?: string, value?: unknown) => Promise<T>;
export type Organization = { id: string; name: string; active: boolean; role: "admin" | "member" };
type Member = { id: string; email: string; name: string; role: "admin" | "member"; active: boolean };
type Invitation = { id: string; email: string; role: string; usedAt: string | null; revokedAt: string | null; expiresAt: string };

export function OrganizationsPage({ api, organizations, platformAdmin }: {
  api: Api; organizations: Organization[]; platformAdmin: boolean;
}) {
  const client = useQueryClient();
  const create = useMutation({ mutationFn: (name: string) => api("/api/organizations", "POST", { name }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["organizations"] }) });
  const update = useMutation({ mutationFn: ({ id, ...patch }: { id: string; active?: boolean; name?: string }) =>
    api(`/api/organizations/${id}`, "PATCH", patch), onSuccess: () => client.invalidateQueries({ queryKey: ["organizations"] }) });
  return <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
    <Typography.Title level={2}>组织管理</Typography.Title>
    {platformAdmin && <Form layout="inline" onFinish={({ name }) => create.mutate(name)}>
      <Form.Item name="name" rules={[{ required: true, whitespace: true }]}><Input placeholder="组织名称" maxLength={120}/></Form.Item>
      <Button htmlType="submit" type="primary" loading={create.isPending}>创建组织</Button>
    </Form>}
    {(create.error ?? update.error) && <Alert type="error" title={(create.error ?? update.error)?.message}/>}
    <Table rowKey="id" dataSource={organizations} columns={[
      { title: "组织", dataIndex: "name" }, { title: "状态", render: (_, row) => row.active ? "启用" : "停用" },
      ...(platformAdmin ? [{ title: "操作", render: (_: unknown, row: Organization) => <Space>
        <Button onClick={() => update.mutate({ id: row.id, active: !row.active })}>{row.active ? "停用" : "恢复"}</Button>
      </Space> }] : []),
    ]}/>
  </Space>;
}

export function MembersPage({ api, organizationId }: { api: Api; organizationId: string }) {
  const base = `/api/organizations/${organizationId}`;
  const client = useQueryClient();
  const members = useQuery({ queryKey: ["members", organizationId], queryFn: () => api<Member[]>(base + "/members") });
  const invites = useQuery({ queryKey: ["invitations", organizationId], queryFn: () => api<Invitation[]>(base + "/invitations") });
  const invite = useMutation({ mutationFn: (value: { email: string; role: string }) =>
    api<{ token: string }>(base + "/invitations", "POST", value),
    onSuccess: () => client.invalidateQueries({ queryKey: ["invitations", organizationId] }) });
  const change = useMutation({ mutationFn: ({ id, ...patch }: { id: string; role?: string; active?: boolean }) =>
    api(base + "/members/" + id, "PATCH", patch), onSuccess: () => client.invalidateQueries({ queryKey: ["members", organizationId] }) });
  const revoke = useMutation({ mutationFn: (id: string) => api(base + "/invitations/" + id, "DELETE"),
    onSuccess: () => client.invalidateQueries({ queryKey: ["invitations", organizationId] }) });
  const link = invite.data ? `${location.origin}/invite#${invite.data.token}` : null;
  const issue = members.error ?? invites.error ?? invite.error ?? change.error ?? revoke.error;
  return <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
    <Typography.Title level={2}>成员管理</Typography.Title>
    <Form layout="inline" initialValues={{ role: "member" }} onFinish={(value) => invite.mutate(value)}>
      <Form.Item name="email" rules={[{ required: true, type: "email" }]}><Input placeholder="受邀人邮箱"/></Form.Item>
      <Form.Item name="role"><Select style={{ width: 138 }} options={[{ value: "member", label: "成员" }, { value: "admin", label: "组织管理员" }]}/></Form.Item>
      <Button type="primary" htmlType="submit" loading={invite.isPending}>生成邀请</Button>
    </Form>
    {link && <Alert type="success" title="将链接分享给受邀人" description={<Typography.Text copyable>{link}</Typography.Text>}/>}
    {issue && <Alert type="error" title={issue.message}/>}
    <Table rowKey="id" loading={members.isPending} dataSource={members.data} columns={[
      { title: "成员", dataIndex: "name" }, { title: "邮箱", dataIndex: "email" },
      { title: "角色", render: (_, row) => <Select value={row.role} style={{ width: 138 }} onChange={(role) => change.mutate({ id: row.id, role })}
        options={[{ value: "member", label: "成员" }, { value: "admin", label: "组织管理员" }]}/> },
      { title: "状态", render: (_, row) => row.active ? "启用" : "停用" },
      { title: "操作", render: (_, row) => <Button onClick={() => change.mutate({ id: row.id, active: !row.active })}>{row.active ? "停用" : "恢复"}</Button> },
    ]}/>
    <Typography.Title level={4}>邀请记录</Typography.Title>
    <Table rowKey="id" loading={invites.isPending} dataSource={invites.data} columns={[
      { title: "邮箱", dataIndex: "email" }, { title: "状态", render: (_, row) =>
        row.usedAt ? "已接受" : row.revokedAt ? "已撤回" : Date.parse(row.expiresAt) < Date.now() ? "已过期" : "待接受" },
      { title: "操作", render: (_, row) => !row.usedAt && !row.revokedAt &&
        <Button onClick={() => revoke.mutate(row.id)}>撤回</Button> },
    ]}/>
  </Space>;
}
