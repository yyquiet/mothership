import { Alert, Button, Modal, Space, Table, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { RoleOption } from "./user-management-types";
import { PageHeader, usePermissions, type Permissions } from "@mothership/ui";
import { MemberActionModal, type MemberAction } from "./member-action";
import { OrganizationEditorDrawer } from "./edit-organization";
import { InviteMemberDrawer } from "./invite-member";
import { MemberRoleDrawer } from "./member-role";

export { LoginPage } from "./login";
export { AccountLoginDrawer } from "./account-login";
export { ChangePasswordDrawer } from "./change-password";
export { ChangeNameDrawer } from "./change-name";
export { InvitationPage } from "./invitation";
export { UserManagementPage } from "./user-management";
export { EnterpriseDirectories } from "./enterprise-directories";

type Api = <T>(path: string, method?: string, value?: unknown) => Promise<T>;
/** Selected organization and the server-authorized actions and role choices for it. */
export type Organization = { id: string; name: string; active: boolean; role: string | null; roleName?: string | null; memberId?: string | null;
  inviteRoles?: RoleOption[]; assignableRoles?: RoleOption[]; permissions?: Permissions };
type Member = { id: string; generation: string; email: string; name: string; role: string; roleName: string; active: boolean };
type Invitation = { id: string; email: string; role: string; roleName: string; usedAt: string | null; revokedAt: string | null; expiresAt: string };

/** Lists organizations and exposes platform administration of names and enabled states. */
export function OrganizationsPage({ api, organizations }: {
  api: Api; organizations: Organization[];
}) {
  const permissions = usePermissions();
  const client = useQueryClient();
  const [editing, setEditing] = useState<Organization | "create">();
  const [changing, setChanging] = useState<Organization>();
  const update = useMutation({ mutationFn: (organization: Organization) =>
    api(`/api/organizations/${organization.id}`, "PATCH", { active: !organization.active }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: ["organizations"] }); setChanging(undefined); } });
  return <section className="ms-page">
    <PageHeader title="组织管理" description="管理组织名称与启用状态；成员与企业资源按组织分别维护。"
      extra={!!permissions["organization.create"] && <Button type="primary" onClick={() => setEditing("create")}>创建组织</Button>}/>
    <Table rowKey="id" scroll={{ x: 460 }} dataSource={organizations} columns={[
      { title: "组织", dataIndex: "name" }, { title: "状态", render: (_, row) => <Tag color={row.active ? "success" : "default"}>{row.active ? "启用" : "停用"}</Tag> },
      ...(permissions["organization.update"] ? [{ title: "操作", fixed: "right" as const, width: 128, render: (_: unknown, row: Organization) => <Space size={8} wrap>
        <Button type="link" onClick={() => setEditing(row)}>修改</Button>
        <Button type="link" danger={row.active} onClick={() => { update.reset(); setChanging(row); }}>{row.active ? "停用" : "恢复"}</Button>
      </Space> }] : []),
    ]}/>
    {editing && <OrganizationEditorDrawer api={api} organization={editing === "create" ? undefined : editing} onClose={() => setEditing(undefined)}/>}
    {changing && <Modal open title={`${changing.active ? "停用" : "恢复"}组织 · ${changing.name}`} okText={changing.active ? "确认停用" : "确认恢复"} cancelText="取消"
      onOk={() => { if (!update.isPending) update.mutate(changing); }} onCancel={() => { if (!update.isPending) setChanging(undefined); }}
      confirmLoading={update.isPending} closable={!update.isPending} keyboard={!update.isPending} mask={{ closable: !update.isPending }}
      cancelButtonProps={{ disabled: update.isPending }} okButtonProps={{ danger: changing.active }}>
      <Typography.Paragraph>{changing.active ? "停用后，该组织成员将无法使用本组织的企业能力；配置和成员关系保留。" : "恢复后，该组织成员按现有角色和资源授权使用企业能力。"}</Typography.Paragraph>
      {update.error && <Alert type="error" showIcon title="操作未成功" description={update.error.message}/>}
    </Modal>}
  </section>;
}

/** Manages invitations, roles, access and workspace retention in this organization. */
export function MembersPage({ api, organization, workspaces }: { api: Api; organization: Organization; workspaces: { memberId: string; status: string; persistent: boolean }[] | undefined }) {
  const { id: organizationId, inviteRoles = [], assignableRoles = [] } = organization;
  const permissions = usePermissions();
  const canAssign = !!permissions["member.assign"] && assignableRoles.length > 0;
  const canManage = canAssign || permissions["member.update"] || permissions["member.remove"];
  const [action, setAction] = useState<{ member: Member; kind: MemberAction }>();
  const [inviting, setInviting] = useState(false);
  const [editingRole, setEditingRole] = useState<Member>();
  const [revoking, setRevoking] = useState<Invitation>();
  const base = `/api/organizations/${organizationId}`;
  const client = useQueryClient();
  const members = useQuery({ queryKey: ["members", organizationId], enabled: !!permissions["member.read"], queryFn: () => api<Member[]>(base + "/members") });
  const invites = useQuery({ queryKey: ["invitations", organizationId], enabled: !!permissions["invitation.read"], queryFn: () => api<Invitation[]>(base + "/invitations") });
  const revoke = useMutation({ mutationFn: (id: string) => api(base + "/invitations/" + id, "DELETE"),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: ["invitations", organizationId] }); setRevoking(undefined); } });
  const admins = members.data?.filter(m => m.active && m.role === "admin");
  const soleAdmin = (m: Member) => admins?.length === 1 && admins[0]?.id === m.id;
  const issue = members.error ?? invites.error;
  return <section className="ms-page">
    <PageHeader title="成员管理" description={canManage ? "管理角色与访问状态。停用后可恢复，移出时可选择如何处理成员工作台。" : "查看当前组织的成员与角色。"}
      extra={!!permissions["invitation.create"] && inviteRoles.length > 0 && <Button type="primary" onClick={() => setInviting(true)}>邀请成员</Button>}/>
    {issue && <Alert type="error" title={issue.message}/>}
    {permissions["member.read"] && <Table rowKey="id" scroll={{ x: 760 }} loading={members.isPending} dataSource={members.data} columns={[
      { title: "成员", dataIndex: "name" }, { title: "邮箱", dataIndex: "email" },
      { title: "角色", render: (_, row) => row.roleName ?? row.role },
      { title: "状态", render: (_, row) => <Tag color={row.active ? "success" : "default"}>{row.active ? "启用" : "停用"}</Tag> },
      ...(permissions["workspace.read"] && permissions["workspace.read"] !== "self" ? [{ title: "工作台", render: (_: unknown, row: Member) => workspaces?.find(w => w.memberId === row.id)?.status ?? (workspaces ? "未分配" : "—") }] : []),
      ...(canManage ? [{ title: "操作", fixed: "right" as const, width: 185, render: (_: unknown, row: Member) => <Space size={8} wrap>
        {canAssign && <Button type="link" disabled={soleAdmin(row)} onClick={() => setEditingRole(row)}>修改角色</Button>}
        {soleAdmin(row) ? <small className="ms-cell-note">唯一管理员<br/>不可停用或移出</small> : <>
          {permissions["member.update"] && <Button type="link" onClick={() => setAction({ member: row, kind: row.active ? "disable" : "restore" })}>{row.active ? "停用" : "恢复"}</Button>}
          {permissions["member.remove"] && <Button type="link" danger onClick={() => setAction({ member: row, kind: "remove" })}>移出组织</Button>}</>}
      </Space> }] : []),
    ]}/>}
    {action && <MemberActionModal canDeleteWorkspace={!!permissions["workspace.delete"]} member={action.member} action={action.kind} workspace={workspaces ? workspaces.find(w => w.memberId === action.member.id) ?? null : undefined} api={api} base={base} onClose={() => setAction(undefined)}
      onSaved={() => { setAction(undefined); void client.invalidateQueries({ queryKey: ["organizations"] }); void client.invalidateQueries({ queryKey: ["members", organizationId] }); void client.invalidateQueries({ queryKey: ["sandboxes", organizationId] }); }}/>}
    {permissions["invitation.read"] && <><Typography.Title className="ms-subheading" level={4}>邀请记录</Typography.Title>
    <Table rowKey="id" scroll={{ x: 460 }} loading={invites.isPending} dataSource={invites.data} columns={[
      { title: "邮箱", dataIndex: "email" }, { title: "角色", dataIndex: "roleName" }, { title: "状态", render: (_, row) =>
        row.usedAt ? "已接受" : row.revokedAt ? "已撤回" : Date.parse(row.expiresAt) < Date.now() ? "已过期" : "待接受" },
      ...(permissions["invitation.revoke"] ? [{ title: "操作", fixed: "right" as const, width: 96, render: (_: unknown, row: Invitation) => !row.usedAt && !row.revokedAt &&
        <Button type="link" onClick={() => { revoke.reset(); setRevoking(row); }}>撤回</Button> }] : []),
    ]}/></>}
    {inviting && <InviteMemberDrawer roles={inviteRoles} api={api} organizationId={organizationId} onClose={() => setInviting(false)}/>}
    {editingRole && <MemberRoleDrawer roles={assignableRoles} api={api} organizationId={organizationId} member={editingRole} onClose={() => setEditingRole(undefined)}/>}
    {revoking && <Modal open title="撤回成员邀请" okText="确认撤回" cancelText="取消" okButtonProps={{ danger: true }}
      onOk={() => { if (!revoke.isPending) revoke.mutate(revoking.id); }} onCancel={() => { if (!revoke.isPending) setRevoking(undefined); }}
      confirmLoading={revoke.isPending} closable={!revoke.isPending} keyboard={!revoke.isPending} mask={{ closable: !revoke.isPending }}
      cancelButtonProps={{ disabled: revoke.isPending }}>
      <Typography.Paragraph>确认撤回发给 {revoking.email} 的邀请？撤回后链接立即失效，已注册账号和成员关系保留。</Typography.Paragraph>
      {revoke.error && <Alert type="error" showIcon title="撤回未成功" description={revoke.error.message}/>}
    </Modal>}
  </section>;
}
