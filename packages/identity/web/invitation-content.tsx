import { Space, Tag, Typography } from "antd";
import type { PlatformInvitation } from "./user-management-types";

/** Displays the invitation purpose as a neutral label across records and dialogs. */
export function InvitationTypeTag({ invitation }: { invitation: PlatformInvitation }) {
  // Historical invitations only record the organization intent, not whether registration was required.
  const purpose = !invitation.organizationId ? "注册账户"
    : invitation.requiresRegistration === true ? "注册并加入" : "加入组织";
  return <Tag>{purpose}</Tag>;
}

/** Displays the target organization, including unavailable and disabled organization states. */
export function InvitationOrganization({ invitation }: { invitation: PlatformInvitation }) {
  if (!invitation.organizationId) return <>—</>;
  return <Space wrap size={4}>
    <Typography.Text>{invitation.organization?.name ?? "组织信息不可用"}</Typography.Text>
    {invitation.organization?.active === false && <Tag color="warning">组织已停用</Tag>}
  </Space>;
}
