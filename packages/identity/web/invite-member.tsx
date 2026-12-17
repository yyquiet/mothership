import { translatedText, useT } from "@mothership/ui/i18n";
import { useId } from "react";
import { Alert, Button, Form, Input, Select, Typography } from "antd";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FailureText, WorkDrawer } from "@mothership/ui";
import { roleOptions, type RoleOption, type IdentityApi } from "./user-management-types";

/** Invites into the current organization without requiring the platform user directory. */
export function InviteMemberDrawer({ roles, api, organizationId, onClose }: {
  roles: RoleOption[]; api: IdentityApi; organizationId: string; onClose: () => void;
}) {
  const t = useT();
  const formId = useId();
  const client = useQueryClient();
  const invite = useMutation({
    mutationFn: (value: { email: string; role: string }) => api<{ token: string }>(`/api/organizations/${organizationId}/invitations`, "POST", {
      email: value.email.trim(), role: value.role,
    }),
    onSuccess: () => Promise.all([client.invalidateQueries({ queryKey: ["invitations", organizationId] }),
      client.invalidateQueries({ queryKey: ["platform-invitations"] })]),
  });
  const link = invite.data ? `${location.origin}/invite#${invite.data.token}` : undefined;
  return <WorkDrawer open title={link ? t("identity.invitationCreated") : t("identity.inviteOrganizationMember")} onClose={onClose} submitting={invite.isPending}
    dirty={link ? false : undefined} submitText={t("identity.createInvitation")} submitButtonProps={{ form: formId, htmlType: "submit" }}
    footer={link ? <Button type="primary" onClick={onClose}>{t("common.done")}</Button> : undefined}>
    {link ? <Alert type="success" showIcon title={t("identity.shareThisLinkWithTheInvitee")} description={<>
      <Typography.Paragraph copyable={{ text: link }} style={{ overflowWrap: "anywhere" }}>{link}</Typography.Paragraph>
      {t("identity.thisLinkIsValidFor72")}
    </>}/> : <Form id={formId} name={formId} layout="vertical" initialValues={{ role: roles.find(option => option.key === "member")?.key ?? roles[0]?.key }} disabled={invite.isPending}
      onFinish={(value: { email: string; role: string }) => { if (!invite.isPending) invite.mutate(value); }}>
      <Form.Item name="email" label={t("identity.inviteeEmail")} rules={[{ required: true, message: translatedText("identity.enterTheInviteesEmail") }, { type: "email", message: translatedText("identity.enterAValidEmailAddress") }]}>
        <Input maxLength={254}/>
      </Form.Item>
      <Form.Item name="role" label={t("identity.organizationRole2")} rules={[{ required: true, message: translatedText("common.required") }]}><Select options={roleOptions(roles)}/></Form.Item>
      {invite.error && <Alert type="error" showIcon title={t("identity.couldNotCreateInvitation")} description={<FailureText failure={invite.error}/>}/>}
    </Form>}
  </WorkDrawer>;
}
