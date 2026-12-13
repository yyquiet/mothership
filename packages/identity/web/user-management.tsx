import { Avatar, Alert, Button, Input, Select, Space, Table, Tabs, Tag, Typography } from "antd";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { UserRoleDrawer } from "./user-role";
import type { RoleOption } from "./user-management-types";
import { PageHeader, usePermissions } from "@mothership/ui";
import { InviteUserDrawer } from "./invite-user";
import { UserDetailsDrawer } from "./user-details";
import { UserStatusModal } from "./user-status";
import { PlatformInvitationsTable } from "./user-invitations";
import type { IdentityApi, InvitationPreset, ManagementOrganization, PlatformInvitation, PlatformUser } from "./user-management-types";

/** Shows platform accounts and invitations independently of the console's selected organization. */
export function UserManagementPage({ api, organizations, platformRoles }: { api: IdentityApi; platformRoles: RoleOption[]; organizations: ManagementOrganization[] }) {
  const permissions = usePermissions();
  const canReadInvitations = permissions["invitation.read"] === "all";
  const users = useQuery({ queryKey: ["users"], queryFn: () => api<PlatformUser[]>("/api/users") });
  const invitations = useQuery({ queryKey: ["platform-invitations"], enabled: canReadInvitations, queryFn: () => api<PlatformInvitation[]>("/api/invitations"), refetchInterval: 60_000 });
  const [tab, setTab] = useState("users");
  const [search, setSearch] = useState("");
  const [organizationFilter, setOrganizationFilter] = useState("all");
  const [roleFilter, setRoleFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string>();
  const [inviting, setInviting] = useState<InvitationPreset>();
  const [changingStatus, setChangingStatus] = useState<PlatformUser>();
  const [changingRole, setChangingRole] = useState<PlatformUser>();
  const roles = new Map(users.data?.map(user => [user.role ?? "", user.roleName ?? "普通用户"]));
  const selected = users.data?.find((user) => user.id === selectedId);
  const query = search.trim().toLocaleLowerCase();
  const filtered = users.data?.filter((user) =>
    (!query || `${user.name} ${user.email}`.toLocaleLowerCase().includes(query)) &&
    (organizationFilter === "all" || (organizationFilter === "none" ? user.organizations.length === 0 : user.organizations.some((org) => org.id === organizationFilter))) &&
    (roleFilter === "all" || roleFilter === "role:" + (user.role ?? "")) &&
    (statusFilter === "all" || user.active === (statusFilter === "active")));
  const issue = users.error ?? invitations.error;
  const invite = (preset: InvitationPreset) => { setInviting(preset); };

  return <section className="ms-page">
    <PageHeader title="用户管理" description="查看平台用户、系统角色与组织归属。"
      extra={permissions["invitation.create"] === "all" && <Button type="primary" disabled={users.isPending} onClick={() => invite({})}>邀请注册</Button>}/>
    {issue && <Alert type="error" title={issue.message} action={<Button onClick={() => { void users.refetch(); if (canReadInvitations) void invitations.refetch(); }}>重试</Button>}/>}
    <Tabs activeKey={tab} onChange={setTab} items={[
      { key: "users", label: `全部用户（${users.data?.length ?? 0}）`, children: <Space orientation="vertical" size={20} className="identity-user-list">
        <div className="ms-toolbar">
          <Input className="identity-user-search" aria-label="搜索姓名或邮箱" placeholder="搜索姓名或邮箱" allowClear value={search}
            onChange={(event) => { setSearch(event.target.value); setPage(1); }}/>
          <Select aria-label="筛选所属组织" value={organizationFilter} className="identity-organization-filter"
            onChange={(value) => { setOrganizationFilter(value); setPage(1); }} options={[
              { value: "all", label: "全部组织归属" }, { value: "none", label: "未加入组织" },
              ...organizations.map((organization) => ({ value: organization.id, label: organization.name + (organization.active ? "" : "（已停用）") })),
            ]}/>
          <Select aria-label="筛选系统角色" value={roleFilter} className="identity-role-filter"
            onChange={(value) => { setRoleFilter(value); setPage(1); }} options={[
              { value: "all", label: "全部系统角色" }, ...[...roles].map(([key, label]) => ({ value: "role:" + key, label })),
            ]}/>
          <Select aria-label="筛选账号状态" value={statusFilter} className="identity-role-filter"
            onChange={(value) => { setStatusFilter(value); setPage(1); }} options={[
              { value: "all", label: "全部账号状态" }, { value: "active", label: "启用" }, { value: "inactive", label: "停用" },
            ]}/>
        </div>
        <Table<PlatformUser> rowKey="id" loading={users.isPending} dataSource={filtered} scroll={{ x: 1100 }}
          pagination={{ current: page, pageSize: 10, onChange: setPage, showSizeChanger: false, showTotal: (total) => `共 ${total} 位用户` }} columns={[
            { title: "用户", width: 260, render: (_, user) => <div className="identity-user-cell">
              <Avatar>{user.name.slice(-1)}</Avatar><div><Typography.Text strong>{user.name}</Typography.Text>
                <Typography.Text className="identity-user-email" type="secondary">{user.email}</Typography.Text></div>
            </div> },
            { title: "系统角色", width: 130, render: (_, user) => <Tag color={user.role ? "success" : "default"}>{user.roleName ?? "普通用户"}</Tag> },
            { title: "账号状态", width: 100, render: (_, user) => <Tag color={user.active ? "success" : "warning"}>{user.active ? "启用" : "停用"}</Tag> },
            { title: "所属组织", width: 280, render: (_, user) => user.organizations.length ? <Space wrap size={[4, 6]}>
              {user.organizations.slice(0, 2).map((org) => <Tag key={org.id} color={org.memberActive && org.active ? "default" : "warning"}>
                {org.name}{!org.active ? " · 组织已停用" : !org.memberActive ? " · 成员已停用" : ""}
              </Tag>)}
              {user.organizations.length > 2 && <Tag>+{user.organizations.length - 2}</Tag>}
            </Space> : <Typography.Text type="secondary">未加入组织</Typography.Text> },
            { title: "注册时间", width: 120, dataIndex: "createdAt", render: (value: string) => new Date(value).toLocaleDateString("zh-CN") },
            { title: "操作", fixed: "right", width: 170, render: (_, user) => <Space size={8} wrap>
              <Button type="link" aria-label={`查看${user.name}的用户详情`} onClick={() => setSelectedId(user.id)}>查看详情</Button>
              {permissions["user.assign"] && <Button type="link" onClick={() => setChangingRole(user)}>修改角色</Button>}
              {permissions["user.update"] && <Button type="link" danger={user.active} disabled={user.active && !user.canSuspend}
                title={user.active && !user.canSuspend ? "不能停用当前登录账号" : undefined}
                onClick={() => setChangingStatus(user)}>{user.active ? "停用" : "恢复"}</Button>}
            </Space> },
          ]}/>
      </Space> },
      ...(canReadInvitations ? [{ key: "invitations", label: `邀请记录（${invitations.data?.length ?? 0}）`, children:
        <PlatformInvitationsTable api={api} records={invitations.data ?? []} loading={invitations.isPending} onInvite={invite}/> }] : []),
    ]}/>
    {selected && <UserDetailsDrawer api={api} open={!inviting} user={selected} onClose={() => setSelectedId(undefined)} onInvite={(email) => invite({ email })}
      onStatusChange={() => setChangingStatus(selected)}/>}
    {inviting && <InviteUserDrawer api={api} users={users.data ?? []} organizations={organizations} preset={inviting}
      onClose={() => setInviting(undefined)} onShowInvitations={() => { setInviting(undefined); setSelectedId(undefined); setTab("invitations"); }}/>}
    {changingRole && <UserRoleDrawer user={changingRole} roles={platformRoles} api={api} onClose={() => setChangingRole(undefined)}/>}
    {changingStatus && <UserStatusModal user={changingStatus} api={api} onClose={() => setChangingStatus(undefined)}/>}
  </section>;
}
