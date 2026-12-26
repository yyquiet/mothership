import "./resource-directory.css";
import { useT } from "@mothership/ui/i18n";
import { invitationConflict, RevocationFailure } from "./invitation-failure";
import { Alert, Button, Descriptions, Input, Modal, Select, Space, Table, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { roleDisplayName, type RoleOption } from "./user-management-types";
import { FailureText, PageHeader, ResourceActions, ResourceBrowser, ResourceInspector, ResourceRowContent, ResourceSection, SearchOutlined, StatusBadge, usePermissions, type Permissions } from "@mothership/ui";
import { MemberActionModal, type MemberAction } from "./member-action";
import { OrganizationEditorDrawer } from "./edit-organization";
import { InviteMemberDrawer } from "./invite-member";
import { MemberRoleDrawer } from "./member-role";

export { roleDisplayName };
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
  const t = useT();
  const permissions = usePermissions();
  const client = useQueryClient();
  const [editing, setEditing] = useState<Organization | "create">();
  const [changing, setChanging] = useState<Organization>();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const filtering = !!search.trim() || filter !== "all";
  const emptyText = filtering ? <Space orientation="vertical">
    {t("identity.noMatchingOrganizations")}<Button type="link" onClick={() => { setSearch(""); setFilter("all"); }}>{t("identity.clearFilters")}</Button>
  </Space> : t("identity.noOrganizations");
  const shown = organizations.filter(row =>
    row.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()) &&
    (filter === "all" || row.active === (filter === "active")));
  const update = useMutation({ mutationFn: (organization: Organization) =>
    api(`/api/organizations/${organization.id}`, "PATCH", { active: !organization.active }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: ["organizations"] }); setChanging(undefined); } });
  const status = (row: Organization) => <StatusBadge tone={row.active ? "success" : "neutral"}>{row.active ? t("common.enabled") : t("common.disabled")}</StatusBadge>;
  const role = (row: Organization) => row.role ? roleDisplayName(row.role, row.roleName) : t("common.none");
  return <section className="ms-page">
    <PageHeader resourceType="organization" title={t("common.organizations")} description={t("identity.manageOrganizationNamesAndStatusMembers")}
      extra={!!permissions["organization.create"] && <Button type="primary" onClick={() => setEditing("create")}>{t("identity.createOrganization")}</Button>}/>
    <ResourceBrowser<Organization> items={shown} kind="organization" label={t("common.organizations")} emptyText={emptyText}
      toolbar={<div className="ms-toolbar">
        <Input prefix={<SearchOutlined aria-hidden="true"/>} allowClear className="identity-user-search" aria-label={t("identity.searchOrganizations")} placeholder={t("identity.searchOrganizations")}
          value={search} onChange={event => setSearch(event.target.value)}/>
        <Select aria-label={t("common.status")} value={filter} onChange={setFilter} options={[
          { value: "all", label: t("common.allStatuses") }, { value: "active", label: t("common.enabled") }, { value: "inactive", label: t("common.disabled") },
        ]}/>
      </div>}
      columns={[t("identity.organizationName"), t("identity.organizationRole2"), t("common.status")]}
      renderItem={row => <ResourceRowContent identity={<Typography.Text strong>{row.name}</Typography.Text>}
        scope={role(row)} status={status(row)}/>}
      renderInspector={row => <ResourceInspector kind="organization" title={row.name} classification={t("common.organization")} status={status(row)}>
        <ResourceSection title={t("identity.organizationOverview")}>
          <Descriptions column={1} size="small" items={[
            { key: "name", label: t("identity.organizationName"), children: row.name },
            { key: "role", label: t("identity.organizationRole2"), children: role(row) },
            { key: "status", label: t("common.status"), children: status(row) },
          ]}/>
          {permissions["organization.update"] && <ResourceActions primary={
            <Button data-resource-handoff type="primary" onClick={() => setEditing(row)}>{t("common.edit2")}</Button>
          }>
            <Button data-resource-handoff type="link" danger={row.active} onClick={() => { update.reset(); setChanging(row); }}>
              {row.active ? t("common.disable") : t("common.restore")}
            </Button>
          </ResourceActions>}
        </ResourceSection>
      </ResourceInspector>}/>
    {editing && <OrganizationEditorDrawer api={api} organization={editing === "create" ? undefined : editing} onClose={() => setEditing(undefined)}/>}
    {changing && <Modal open title={t("identity.organizationAction", { value: changing.active ? t("common.disable") : t("common.restore"), name: changing.name })} okText={changing.active ? t("common.confirmDisable") : t("identity.confirmRestore")} cancelText={t("common.cancel")}
      onOk={() => { if (!update.isPending) update.mutate(changing); }} onCancel={() => { if (!update.isPending) setChanging(undefined); }}
      confirmLoading={update.isPending} closable={!update.isPending} keyboard={!update.isPending} mask={{ closable: !update.isPending }}
      cancelButtonProps={{ disabled: update.isPending }} okButtonProps={{ danger: changing.active }}>
      <Typography.Paragraph>{changing.active ? t("identity.membersWillLoseAccessToThis") : t("identity.membersRegainAccessBasedOnExisting")}</Typography.Paragraph>
      {update.error && <Alert type="error" showIcon title={t("identity.actionUnsuccessful")} description={<FailureText failure={update.error}/>}/>}
    </Modal>}
  </section>;
}

/** Manages invitations, roles, access and workspace retention in this organization. */
export function MembersPage({ api, organization, workspaces }: { api: Api; organization: Organization; workspaces: { memberId: string; status: string; persistent: boolean }[] | undefined }) {
  const t = useT();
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
    onSuccess: async () => { await client.invalidateQueries({ queryKey: ["invitations", organizationId] }); setRevoking(undefined); },
    onError: (error) => {
      if (invitationConflict(error)) void client.invalidateQueries({ queryKey: ["invitations", organizationId] });
    } });
  const admins = members.data?.filter(m => m.active && m.role === "admin");
  const soleAdmin = (m: Member) => admins?.length === 1 && admins[0]?.id === m.id;
  const issue = members.error ?? invites.error;
  return <section className="ms-page">
    <PageHeader title={t("common.members")} description={canManage ? t("identity.manageRolesAndAccessRestoreDisabled") : t("identity.viewMembersAndRolesInThis")}
      extra={!!permissions["invitation.create"] && inviteRoles.length > 0 && <Button type="primary" onClick={() => setInviting(true)}>{t("identity.inviteMember")}</Button>}/>
    {issue && <Alert type="error" title={<FailureText failure={issue}/>}/>}
    {permissions["member.read"] && <Table rowKey="id" scroll={{ x: 760 }} loading={members.isPending} dataSource={members.data} columns={[
      { title: t("common.member"), dataIndex: "name" }, { title: t("identity.email"), dataIndex: "email" },
      { title: t("identity.role"), render: (_, row) => roleDisplayName(row.role, row.roleName) },
      { title: t("common.status"), render: (_, row) => <Tag color={row.active ? "success" : "default"}>{row.active ? t("common.enabled") : t("common.disabled")}</Tag> },
      ...(permissions["workspace.read"] && permissions["workspace.read"] !== "self" ? [{ title: t("common.workspace2"), render: (_: unknown, row: Member) => workspaces?.find(w => w.memberId === row.id)?.status ?? (workspaces ? t("common.unassigned") : "—") }] : []),
      ...(canManage ? [{ title: t("common.actions"), fixed: "right" as const, width: 185, render: (_: unknown, row: Member) => <Space size={8} wrap>
        {canAssign && <Button type="link" disabled={soleAdmin(row)} onClick={() => setEditingRole(row)}>{t("identity.changeRole")}</Button>}
        {soleAdmin(row) ? <small className="ms-cell-note">{t("identity.onlyAdministrator")}<br/>{t("identity.cannotDisableOrRemove")}</small> : <>
          {permissions["member.update"] && <Button type="link" onClick={() => setAction({ member: row, kind: row.active ? "disable" : "restore" })}>{row.active ? t("common.disable") : t("common.restore")}</Button>}
          {permissions["member.remove"] && <Button type="link" danger onClick={() => setAction({ member: row, kind: "remove" })}>{t("identity.removeFromOrganization")}</Button>}</>}
      </Space> }] : []),
    ]}/>}
    {action && <MemberActionModal canDeleteWorkspace={!!permissions["workspace.delete"]} member={action.member} action={action.kind} workspace={workspaces ? workspaces.find(w => w.memberId === action.member.id) ?? null : undefined} api={api} base={base} onClose={() => setAction(undefined)}
      onSaved={() => { setAction(undefined); void client.invalidateQueries({ queryKey: ["organizations"] }); void client.invalidateQueries({ queryKey: ["members", organizationId] }); void client.invalidateQueries({ queryKey: ["sandboxes", organizationId] }); }}/>}
    {permissions["invitation.read"] && <><Typography.Title className="ms-subheading" level={4}>{t("identity.invitations")}</Typography.Title>
    <Table rowKey="id" scroll={{ x: 460 }} loading={invites.isPending} dataSource={invites.data} columns={[
      { title: t("identity.email"), dataIndex: "email" }, { title: t("identity.role"), render: (_, row) => roleDisplayName(row.role, row.roleName) }, { title: t("common.status"), render: (_, row) =>
        row.usedAt ? t("identity.accepted") : row.revokedAt ? t("common.withdrawn") : Date.parse(row.expiresAt) <= Date.now() ? t("identity.expired") : t("identity.pending") },
      ...(permissions["invitation.revoke"] ? [{ title: t("common.actions"), fixed: "right" as const, width: 96, render: (_: unknown, row: Invitation) => !row.usedAt && !row.revokedAt && Date.parse(row.expiresAt) > Date.now() &&
        <Button type="link" onClick={() => { revoke.reset(); setRevoking(row); }}>{t("common.withdraw")}</Button> }] : []),
    ]}/></>}
    {inviting && <InviteMemberDrawer roles={inviteRoles} api={api} organizationId={organizationId} onClose={() => setInviting(false)}/>}
    {editingRole && <MemberRoleDrawer roles={assignableRoles} api={api} organizationId={organizationId} member={editingRole} onClose={() => setEditingRole(undefined)}/>}
    {revoking && <Modal open title={t("identity.revokeMemberInvitation")} okText={t("identity.confirmRevocation")} cancelText={t("common.cancel")} okButtonProps={{ danger: true, disabled: !!invitationConflict(revoke.error) }}
      onOk={() => { if (!revoke.isPending && !invitationConflict(revoke.error)) revoke.mutate(revoking.id); }} onCancel={() => { if (!revoke.isPending) setRevoking(undefined); }}
      confirmLoading={revoke.isPending} closable={!revoke.isPending} keyboard={!revoke.isPending} mask={{ closable: !revoke.isPending }}
      cancelButtonProps={{ disabled: revoke.isPending }}>
      <Typography.Paragraph>{t("identity.revokePrompt", { email: revoking.email })} {t("identity.revokeConsequence")}</Typography.Paragraph>
      {revoke.error && <Alert type="error" showIcon title={t("identity.revocationFailed")} description={<RevocationFailure error={revoke.error}/>}/>}
    </Modal>}
  </section>;
}
