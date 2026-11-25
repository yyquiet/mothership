import { Alert, Button, Form, Input, Select, Space, Table, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { PageHeader } from "@mothership/ui";
import { EditOrganizationModal } from "./edit-organization";

export { LoginPage } from "./login";
export { ChangePasswordModal } from "./change-password";
export { ChangeNameModal } from "./change-name";
export { InvitationPage } from "./invitation";
export { UserManagementPage } from "./user-management";

type Api = <T>(path: string, method?: string, value?: unknown) => Promise<T>;
export type Organization = { id: string; name: string; active: boolean; role: "admin" | "member" };
type Member = { id: string; email: string; name: string; role: "admin" | "member"; active: boolean };
type Invitation = { id: string; email: string; role: string; usedAt: string | null; revokedAt: string | null; expiresAt: string };

/** Lists organizations and exposes platform administration of names and enabled states. */
export function OrganizationsPage({ api, organizations, platformAdmin }: {
  api: Api; organizations: Organization[]; platformAdmin: boolean;
}) {
  const client = useQueryClient();
  const [editing, setEditing] = useState<Organization>();
  const create = useMutation({ mutationFn: (name: string) => api("/api/organizations", "POST", { name }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["organizations"] }) });
  const update = useMutation({ mutationFn: ({ id, ...patch }: { id: string; active?: boolean; name?: string }) =>
    api(`/api/organizations/${id}`, "PATCH", patch), onSuccess: () => client.invalidateQueries({ queryKey: ["organizations"] }) });
  return <section className="ms-page">
    <PageHeader title="组织管理" description="管理组织名称与启用状态；成员与企业资源按组织分别维护。"/>
    {platformAdmin && <Form name="create-organization" className="ms-toolbar" layout="inline" disabled={create.isPending}
      onFinish={({ name }) => create.mutate(name.trim())}>
      <Form.Item name="name" rules={[{ required: true, whitespace: true, message: "请输入组织名称" }]}>
        <Input aria-label="创建组织名称" placeholder="组织名称" maxLength={120}/>
      </Form.Item>
      <Button htmlType="submit" type="primary" loading={create.isPending}>创建组织</Button>
    </Form>}
    {(create.error ?? update.error) && <Alert type="error" title={(create.error ?? update.error)?.message}/>}
    <Table rowKey="id" scroll={{ x: 460 }} dataSource={organizations} columns={[
      { title: "组织", dataIndex: "name" }, { title: "状态", render: (_, row) => <Tag color={row.active ? "success" : "default"}>{row.active ? "启用" : "停用"}</Tag> },
      ...(platformAdmin ? [{ title: "操作", fixed: "right" as const, width: 128, render: (_: unknown, row: Organization) => <Space size={8} wrap>
        <Button type="link" onClick={() => setEditing(row)}>修改</Button>
        <Button type="link" onClick={() => update.mutate({ id: row.id, active: !row.active })}>{row.active ? "停用" : "恢复"}</Button>
      </Space> }] : []),
    ]}/>
    {editing && <EditOrganizationModal api={api} organization={editing} onClose={() => setEditing(undefined)}/>}
  </section>;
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
  return <section className="ms-page">
    <PageHeader title="成员管理" description="邀请成员加入组织，管理角色与访问状态。"/>
    <Form name="invite-member" className="ms-toolbar" layout="inline" initialValues={{ role: "member" }} disabled={invite.isPending}
      onValuesChange={() => invite.reset()} onFinish={(value) => invite.mutate(value)}>
      <Form.Item name="email" rules={[{ required: true, message: "请输入受邀人邮箱" }, { type: "email", message: "请输入有效的邮箱地址" }]}>
        <Input aria-label="受邀人邮箱" placeholder="受邀人邮箱" maxLength={254}/>
      </Form.Item>
      <Form.Item name="role"><Select style={{ width: 138 }} options={[{ value: "member", label: "成员" }, { value: "admin", label: "组织管理员" }]}/></Form.Item>
      <Button type="primary" htmlType="submit" loading={invite.isPending}>生成邀请</Button>
    </Form>
    {link && <Alert type="success" title="将链接分享给受邀人" description={<Typography.Text copyable>{link}</Typography.Text>}/>}
    {issue && <Alert type="error" title={issue.message}/>}
    <Table rowKey="id" scroll={{ x: 760 }} loading={members.isPending} dataSource={members.data} columns={[
      { title: "成员", dataIndex: "name" }, { title: "邮箱", dataIndex: "email" },
      { title: "角色", render: (_, row) => <Select value={row.role} style={{ width: 138 }} onChange={(role) => change.mutate({ id: row.id, role })}
        options={[{ value: "member", label: "成员" }, { value: "admin", label: "组织管理员" }]}/> },
      { title: "状态", render: (_, row) => <Tag color={row.active ? "success" : "default"}>{row.active ? "启用" : "停用"}</Tag> },
      { title: "操作", fixed: "right", width: 96, render: (_, row) => <Button type="link" onClick={() => change.mutate({ id: row.id, active: !row.active })}>{row.active ? "停用" : "恢复"}</Button> },
    ]}/>
    <Typography.Title className="ms-subheading" level={4}>邀请记录</Typography.Title>
    <Table rowKey="id" scroll={{ x: 460 }} loading={invites.isPending} dataSource={invites.data} columns={[
      { title: "邮箱", dataIndex: "email" }, { title: "状态", render: (_, row) =>
        row.usedAt ? "已接受" : row.revokedAt ? "已撤回" : Date.parse(row.expiresAt) < Date.now() ? "已过期" : "待接受" },
      { title: "操作", fixed: "right", width: 96, render: (_, row) => !row.usedAt && !row.revokedAt &&
        <Button type="link" onClick={() => revoke.mutate(row.id)}>撤回</Button> },
    ]}/>
  </section>;
}
