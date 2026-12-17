import { useT } from "@mothership/ui/i18n";
import { Space, Tag, Typography } from "antd";
import type { PlatformInvitation } from "./user-management-types";

/** Displays the invitation purpose as a neutral label across records and dialogs. */
export function InvitationTypeTag({ invitation }: { invitation: PlatformInvitation }) {
  const t = useT();
  // Historical invitations only record the organization intent, not whether registration was required.
  const purpose = !invitation.organizationId ? t("identity.registerAccount")
    : invitation.requiresRegistration === true ? t("identity.registerAndJoin") : t("identity.joinOrganization");
  return <Tag>{purpose}</Tag>;
}

/** Displays the target organization, including unavailable and disabled organization states. */
export function InvitationOrganization({ invitation }: { invitation: PlatformInvitation }) {
  const t = useT();
  if (!invitation.organizationId) return <>—</>;
  return <Space wrap size={4}>
    <Typography.Text>{invitation.organization?.name ?? t("identity.organizationDetailsUnavailable")}</Typography.Text>
    {invitation.organization?.active === false && <Tag color="warning">{t("identity.organizationDisabled")}</Tag>}
  </Space>;
}
