import { currentLanguage, useT } from "@mothership/ui/i18n";
import { Alert, Button, Descriptions, Input, Select, Space, Tabs, Tag, Typography } from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { UserRoleDrawer } from "./user-role";
import { roleDisplayName, type RoleOption } from "./user-management-types";
import { FailureText, PageHeader, ResourceActions, ResourceBrowser, useResourceSnapshot, ResourceInspector, ResourceRowContent, ResourceSection, SearchOutlined, StatusBadge, usePermissions } from "@mothership/ui";
import { InviteUserDrawer } from "./invite-user";
import { UserDetailsDrawer } from "./user-details";
import { UserStatusModal } from "./user-status";
import { PlatformInvitationsTable } from "./user-invitations";
import type { IdentityApi, InvitationPreset, ManagementOrganization, PlatformInvitation, PlatformUser } from "./user-management-types";

/** Shows platform accounts and invitations independently of the console's selected organization. */
export function UserManagementPage({ api, organizations, platformRoles }: {
  api: IdentityApi; platformRoles: RoleOption[]; organizations: ManagementOrganization[] }) {
  const t = useT();
  const permissions = usePermissions();
  const canReadInvitations = permissions["invitation.read"] === "all";
  const users = useQuery({ queryKey: ["users"], queryFn: () => api<PlatformUser[]>("/api/users") });
  const { data: accounts } = useResourceSnapshot(users, useQueryClient(), ["users"]);
  const unavailable = users.isError && !accounts;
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
  const roles = new Map(accounts?.map(user => [user.role ?? "", roleDisplayName(user.role, user.roleName) ?? t("identity.regularUser")]));
  const selected = accounts?.find((user) => user.id === selectedId);
  const query = search.trim().toLocaleLowerCase();
  const filtered = accounts?.filter((user) =>
    (!query || [user.name, user.email, ...user.organizations.map(org => org.name)].join(" ").toLocaleLowerCase().includes(query)) &&
    (organizationFilter === "all" || (organizationFilter === "none" ? user.organizations.length === 0 : user.organizations.some((org) => org.id === organizationFilter))) &&
    (roleFilter === "all" || roleFilter === "role:" + (user.role ?? "")) &&
    (statusFilter === "all" || user.active === (statusFilter === "active")));
  const filtering = !!query || organizationFilter !== "all" || roleFilter !== "all" || statusFilter !== "all";
  const emptyText = unavailable ? <FailureText failure={users.error}/>
    : filtering ? <Space orientation="vertical">
      {t("identity.noMatchingUsers")}<Button type="link" onClick={() => {
        setSearch(""); setOrganizationFilter("all"); setRoleFilter("all"); setStatusFilter("all"); setPage(1);
      }}>{t("identity.clearFilters")}</Button>
    </Space> : t("identity.noUsers");
  const issue = users.error ?? invitations.error;
  const invite = (preset: InvitationPreset) => { setInviting(preset); };
  const systemRole = (user: PlatformUser) => roleDisplayName(user.role, user.roleName) ?? t("identity.regularUser");
  const status = (user: PlatformUser) => <StatusBadge tone={user.active ? "success" : "warning"}>{user.active ? t("common.enabled") : t("common.disabled")}</StatusBadge>;
  const membershipSummary = (user: PlatformUser) => user.organizations.length ? <Space wrap size={[4, 6]}>
    {user.organizations.slice(0, 2).map((org) => <Tag key={org.id} color={org.memberActive && org.active ? "default" : "warning"}>
      {org.name}{!org.active ? t("identity.organizationDisabled2") : !org.memberActive ? t("identity.memberDisabled") : ""}
    </Tag>)}
    {user.organizations.length > 2 && <Tag>+{user.organizations.length - 2}</Tag>}
  </Space> : <Typography.Text type="secondary">{t("common.noMemberships")}</Typography.Text>;
  const viewDetails = (user: PlatformUser) => <Button data-resource-handoff type="primary"
    aria-label={t("identity.viewUserDetailsFor", { name: user.name })} onClick={() => setSelectedId(user.id)}>{t("common.viewDetails")}</Button>;
  const accountActions = (user: PlatformUser) => <>
    {permissions["user.assign"] && <Button data-resource-handoff type="link" onClick={() => setChangingRole(user)}>{t("identity.changeRole")}</Button>}
    {permissions["user.update"] && <Button data-resource-handoff type="link" danger={user.active} disabled={user.active && !user.canSuspend}
      title={user.active && !user.canSuspend ? t("identity.cannotDisableYourActiveAccount") : undefined}
      onClick={() => setChangingStatus(user)}>{user.active ? t("common.disable") : t("common.restore")}</Button>}
  </>;
  const profile = (user: PlatformUser) => <>
    <ResourceSection title={t("identity.accountInformation")}>
      <Descriptions size="small" column={1} items={[
        { key: "status", label: t("identity.accountStatus"), children: status(user) },
        { key: "role", label: t("identity.systemRole"), children: systemRole(user) },
        { key: "registered", label: t("identity.registered"), children: new Date(user.createdAt).toLocaleDateString(currentLanguage()) },
      ]}/>
      <ResourceActions primary={viewDetails(user)}>{accountActions(user)}</ResourceActions>
    </ResourceSection>
    <ResourceSection title={t("common.organizations2")}>
      {user.organizations.length ? <Space orientation="vertical" size={12} className="ms-full-width">
        {user.organizations.map(membership => <div key={membership.memberId} className="identity-directory-entry">
          <div>{membership.name}
            <small className="ms-cell-note">{roleDisplayName(membership.role, membership.roleName)}</small></div>
          <StatusBadge tone={membership.active && membership.memberActive ? "success" : "warning"}>
            {!membership.active ? t("identity.organizationDisabled") : membership.memberActive ? t("common.enabled") : t("common.disabled")}
          </StatusBadge>
        </div>)}
      </Space> : <Typography.Text type="secondary">{t("common.noMemberships")}</Typography.Text>}
    </ResourceSection>
  </>;

  return <section className="ms-page">
    <PageHeader resourceType="user" title={t("common.users")} description={t("identity.viewPlatformUsersSystemRolesAnd")}
      extra={permissions["invitation.create"] === "all" && <Button type="primary" disabled={users.isPending} onClick={() => invite({})}>{t("identity.inviteToRegister")}</Button>}/>
    {issue && <Alert type="error" title={<FailureText failure={issue}/>} action={<Button onClick={() => { void users.refetch(); if (canReadInvitations) void invitations.refetch(); }}>{t("common.retry")}</Button>}/>}
    <Tabs activeKey={tab} onChange={setTab} items={[
      { key: "users", label: t("identity.allUsers", { value: accounts?.length ?? 0 }), children: <Space orientation="vertical" size={20} className="identity-user-list">
        <ResourceBrowser<PlatformUser> pagination={{ current: page, onChange: setPage }} items={filtered ?? []} kind="user" label={t("common.users")} loading={users.isPending} error={unavailable} emptyText={emptyText}
          columns={[t("identity.user"), t("common.organizations2"), t("identity.systemRole")]}
          toolbar={<div className="ms-toolbar">
            <Input prefix={<SearchOutlined aria-hidden="true"/>} className="identity-user-search" aria-label={t("identity.searchUsersOrOrganizations")} placeholder={t("identity.searchUsersOrOrganizations")} allowClear value={search}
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
          </div>}
          renderItem={user => <ResourceRowContent identity={<>
            <Typography.Text strong>{user.name}</Typography.Text>
            <small className="ms-cell-note">{user.email}</small>
          </>} scope={membershipSummary(user)} status={<><Typography.Text>{systemRole(user)}</Typography.Text>{status(user)}</>}/>}
          renderInspector={user => <ResourceInspector kind="user" title={user.name} classification={t("identity.user")} subtitle={user.email}
            status={status(user)}>{profile(user)}</ResourceInspector>}/>
      </Space> },
      ...(canReadInvitations ? [{ key: "invitations", label: t("identity.invitations2", { value: invitations.data?.length ?? 0 }), children:
        <PlatformInvitationsTable api={api} records={invitations.data ?? []} loading={invitations.isPending} onInvite={invite}/> }] : []),
    ]}/>
    {selected && <UserDetailsDrawer api={api} open={!inviting} user={selected} onClose={() => setSelectedId(undefined)} onInvite={(email) => invite({ email })}
      onStatusChange={() => setChangingStatus(selected)}/>}
    {inviting && <InviteUserDrawer api={api} users={accounts ?? []} organizations={organizations} preset={inviting}
      onClose={() => setInviting(undefined)} onShowInvitations={() => { setInviting(undefined); setSelectedId(undefined); setTab("invitations"); }}/>}
    {changingRole && <UserRoleDrawer user={changingRole} roles={platformRoles} api={api} onClose={() => setChangingRole(undefined)}/>}
    {changingStatus && <UserStatusModal user={changingStatus} api={api} onClose={() => setChangingStatus(undefined)}/>}
  </section>;
}
