import { currentLanguage, useT } from "@mothership/ui/i18n";
import { WorkDrawer, usePermissions } from "@mothership/ui";
import { Alert, Avatar, Button, Descriptions, Empty, Space, Table, Tag, Typography } from "antd";
import { roleDisplayName, type IdentityApi, type PlatformUser } from "./user-management-types";
import { EnterpriseGroups } from "./enterprise-directories";

/** Displays an account's profile and memberships without changing organization administration. */
export function UserDetailsDrawer({ api, user, onClose, onInvite, onStatusChange, open = true }: {
  api: IdentityApi;
  user: PlatformUser;
  open?: boolean;
  onClose: () => void;
  onInvite: (email: string) => void;
  onStatusChange: () => void;
}) {
  const t = useT();
  const permissions = usePermissions();
  return <WorkDrawer footer={null} open={open} title={t("identity.userDetails")} size={620} onClose={onClose}>
    <Space orientation="vertical" size={24} className="identity-user-details">
      <Space size={14}>
        <Avatar size={52}>{user.name.slice(-1)}</Avatar>
        <div><Typography.Title level={4}>{user.name}</Typography.Title><Typography.Text type="secondary">{user.email}</Typography.Text></div>
      </Space>
      <Descriptions column={1} size="small" items={[
        { key: "id", label: t("identity.userId"), children: <Typography.Text copyable>{user.id}</Typography.Text> },
        { key: "role", label: t("identity.systemRole"), children: roleDisplayName(user.role, user.roleName) ?? t("identity.regularUser") },
        { key: "status", label: t("identity.accountStatus"), children: <Space size={8} wrap>
          <Tag color={user.active ? "success" : "warning"}>{user.active ? t("common.enabled") : t("common.disabled")}</Tag>
          {permissions["user.update"] && <Button type="link" danger={user.active} disabled={user.active && !user.canSuspend} onClick={onStatusChange}>{user.active ? t("identity.disableUser") : t("identity.restoreUser")}</Button>}
        </Space> },
        { key: "created", label: t("identity.registered"), children: new Date(user.createdAt).toLocaleString(currentLanguage()) },
        { key: "updated", label: t("identity.lastUpdated"), children: new Date(user.updatedAt).toLocaleString(currentLanguage()) },
      ]}/>
      <div>
        <div className="identity-membership-heading"><Typography.Title level={5}>{t("identity.membershipCount", { count: user.organizations.length })}</Typography.Title>
          {permissions["invitation.create"] === "all" && <Button type="link" disabled={!user.active} onClick={() => onInvite(user.email)}>{t("identity.inviteToOrganization")}</Button>}</div>
        {user.organizations.length ? <Table rowKey="memberId" size="small" pagination={false} scroll={{ x: 420 }} dataSource={user.organizations} columns={[
          { title: t("common.organization"), dataIndex: "name", render: (name: string, organization) => <Space orientation="vertical" size={2}>
            <span>{name}</span>{!organization.active && <Tag>{t("identity.organizationDisabled")}</Tag>}
          </Space> },
          { title: t("identity.organizationRole2"), render: (_, row) => roleDisplayName(row.role, row.roleName) },
          { title: t("identity.membershipStatus"), dataIndex: "memberActive", render: (active: boolean) => <Tag color={active ? "success" : "warning"}>{active ? t("common.enabled") : t("common.disabled")}</Tag> },
        ]}/> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("identity.noOrganizationMemberships")}/>}
      </div>
      {permissions["user.read"] && <EnterpriseGroups api={api} userId={user.id}/>}
      {!user.active && <Alert type="warning" title={t("identity.accountDisabledAllOrganizationAccessIs")}/>}
      {permissions["user.update"] && user.active && !user.canSuspend && <Typography.Text type="secondary">{t("identity.youCannotDisableYourActiveAccount")}</Typography.Text>}
      <Typography.Paragraph type="secondary">{t("identity.manageRolesAndMembershipStatusUnder")}</Typography.Paragraph>
    </Space>
  </WorkDrawer>;
}
