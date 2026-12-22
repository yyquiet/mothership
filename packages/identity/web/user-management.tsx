import { currentLanguage, useT } from "@mothership/ui/i18n";
import { Avatar, Alert, Button, Input, Select, Space, Table, Tabs, Tag, Typography } from "antd";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { UserRoleDrawer } from "./user-role";
import { roleDisplayName, type RoleOption } from "./user-management-types";
import { FailureText, PageHeader, usePermissions } from "@mothership/ui";
import { InviteUserDrawer } from "./invite-user";
import { UserDetailsDrawer } from "./user-details";
import { UserStatusModal } from "./user-status";
import { PlatformInvitationsTable } from "./user-invitations";
import type { IdentityApi, InvitationPreset, ManagementOrganization, PlatformInvitation, PlatformUser } from "./user-management-types";

/** Shows platform accounts and invitations independently of the console's selected organization. */
export function UserManagementPage({ api, organizations, platformRoles }: { api: IdentityApi; platformRoles: RoleOption[]; organizations: ManagementOrganization[] }) {
  const t = useT();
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
  const roles = new Map(users.data?.map(user => [user.role ?? "", roleDisplayName(user.role, user.roleName) ?? t("identity.regularUser")]));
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
    <PageHeader title={t("common.users")} description={t("identity.viewPlatformUsersSystemRolesAnd")}
      extra={permissions["invitation.create"] === "all" && <Button type="primary" disabled={users.isPending} onClick={() => invite({})}>{t("identity.inviteToRegister")}</Button>}/>
    {issue && <Alert type="error" title={<FailureText failure={issue}/>} action={<Button onClick={() => { void users.refetch(); if (canReadInvitations) void invitations.refetch(); }}>{t("common.retry")}</Button>}/>}
    <Tabs activeKey={tab} onChange={setTab} items={[
      { key: "users", label: t("identity.allUsers", { value: users.data?.length ?? 0 }), children: <Space orientation="vertical" size={20} className="identity-user-list">
        <div className="ms-toolbar">
          <Input className="identity-user-search" aria-label={t("common.searchNameOrEmail")} placeholder={t("common.searchNameOrEmail")} allowClear value={search}
            onChange={(event) => { setSearch(event.target.value); setPage(1); }}/>
          <Select aria-label={t("identity.filterByOrganization")} value={organizationFilter} className="identity-organization-filter"
            onChange={(value) => { setOrganizationFilter(value); setPage(1); }} options={[
              { value: "all", label: t("identity.allMemberships") }, { value: "none", label: t("common.noMemberships") },
              ...organizations.map((organization) => ({ value: organization.id, label: organization.name + (organization.active ? "" : t("common.disabled2")) })),
            ]}/>
          <Select aria-label={t("identity.filterSystemRoles")} value={roleFilter} className="identity-role-filter"
            onChange={(value) => { setRoleFilter(value); setPage(1); }} options={[
              { value: "all", label: t("identity.allSystemRoles") }, ...[...roles].map(([key, label]) => ({ value: "role:" + key, label })),
            ]}/>
          <Select aria-label={t("identity.filterAccountStatus")} value={statusFilter} className="identity-role-filter"
            onChange={(value) => { setStatusFilter(value); setPage(1); }} options={[
              { value: "all", label: t("identity.allAccountStatuses") }, { value: "active", label: t("common.enabled") }, { value: "inactive", label: t("common.disabled") },
            ]}/>
        </div>
        <Table<PlatformUser> rowKey="id" loading={users.isPending} dataSource={filtered} scroll={{ x: 1160 }}
          pagination={{ current: page, pageSize: 10, onChange: setPage, showSizeChanger: false, showTotal: (total) => t("identity.userCount", { count: total }) }} columns={[
            { title: t("identity.user"), width: 260, render: (_, user) => <div className="identity-user-cell">
              <Avatar>{user.name.slice(-1)}</Avatar><div><Typography.Text strong>{user.name}</Typography.Text>
                <Typography.Text className="identity-user-email" type="secondary">{user.email}</Typography.Text></div>
            </div> },
            { title: t("identity.systemRole"), width: 190, render: (_, user) => <Tag color={user.role ? "success" : "default"}>{roleDisplayName(user.role, user.roleName) ?? t("identity.regularUser")}</Tag> },
            { title: t("identity.accountStatus"), width: 100, render: (_, user) => <Tag color={user.active ? "success" : "warning"}>{user.active ? t("common.enabled") : t("common.disabled")}</Tag> },
            { title: t("common.organizations2"), width: 280, render: (_, user) => user.organizations.length ? <Space wrap size={[4, 6]}>
              {user.organizations.slice(0, 2).map((org) => <Tag key={org.id} color={org.memberActive && org.active ? "default" : "warning"}>
                {org.name}{!org.active ? t("identity.organizationDisabled2") : !org.memberActive ? t("identity.memberDisabled") : ""}
              </Tag>)}
              {user.organizations.length > 2 && <Tag>+{user.organizations.length - 2}</Tag>}
            </Space> : <Typography.Text type="secondary">{t("common.noMemberships")}</Typography.Text> },
            { title: t("identity.registered"), width: 120, dataIndex: "createdAt", render: (value: string) => new Date(value).toLocaleDateString(currentLanguage()) },
            { title: t("common.actions"), fixed: "right", width: 170, render: (_, user) => <Space size={8} wrap>
              <Button type="link" aria-label={t("identity.viewUserDetailsFor", { name: user.name })} onClick={() => setSelectedId(user.id)}>{t("common.viewDetails")}</Button>
              {permissions["user.assign"] && <Button type="link" onClick={() => setChangingRole(user)}>{t("identity.changeRole")}</Button>}
              {permissions["user.update"] && <Button type="link" danger={user.active} disabled={user.active && !user.canSuspend}
                title={user.active && !user.canSuspend ? t("identity.cannotDisableYourActiveAccount") : undefined}
                onClick={() => setChangingStatus(user)}>{user.active ? t("common.disable") : t("common.restore")}</Button>}
            </Space> },
          ]}/>
      </Space> },
      ...(canReadInvitations ? [{ key: "invitations", label: t("identity.invitations2", { value: invitations.data?.length ?? 0 }), children:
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
