import { MessageError, currentLanguage, translatedText, useT } from "@mothership/ui/i18n";
import { roleDisplayName, roleOptions } from "./user-management-types";
import { FailureText, WorkDrawer, usePermissions } from "@mothership/ui";
import { Alert, Button, Descriptions, Form, Input, Radio, Select, Space, Typography } from "antd";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { InvitationOrganization, InvitationTypeTag } from "./invitation-content";
import type { IdentityApi, InvitationPreset, ManagementOrganization, PlatformInvitation, PlatformUser } from "./user-management-types";

type InvitationForm = {
  email: string;
  purpose: "registration" | "organization";
  organizationId?: string;
  role?: string;
};
type CreatedInvitation = PlatformInvitation & { token: string };

/** Creates one invitation; the parent unmounts it on close to discard the generated link. */
export function InviteUserDrawer({ api, users, organizations, preset, onClose, onShowInvitations }: {
  api: IdentityApi;
  users: PlatformUser[];
  organizations: ManagementOrganization[];
  preset: InvitationPreset;
  onClose: () => void;
  onShowInvitations: () => void;
}) {
  const t = useT();
  const permissions = usePermissions();
  const client = useQueryClient();
  const formId = useId();
  const [form] = Form.useForm<InvitationForm>();
  const [initialValues] = useState<InvitationForm>(() => ({
    email: preset.email ?? "",
    purpose: preset.organizationId || users.some((user) => user.email.trim().toLowerCase() === preset.email?.trim().toLowerCase())
      ? "organization" : "registration",
    organizationId: organizations.find((organization) => organization.id === preset.organizationId && organization.active)?.id,
    role: preset.role,
  }));
  const values: InvitationForm = Form.useWatch([], form) ?? initialValues;
  const email = (values.email ?? "").trim().toLowerCase();
  const existing = users.find((user) => user.email.trim().toLowerCase() === email);
  const activeOrganizations = organizations.filter((organization) => organization.active && organization.inviteRoles?.length);
  const organization = activeOrganizations.find((item) => item.id === values.organizationId);
  useEffect(() => {
    if (!organization?.inviteRoles?.some(option => option.key === values.role)) {
      const roles = organization?.inviteRoles;
      const role = roles?.find(option => option.key === "member") ?? roles?.[0];
      if (role?.key !== values.role) form.setFieldValue("role", role?.key);
    }
  }, [form, organization, values.role]);
  const joinsOrganization = values.purpose === "organization";
  const stalePreset = !!preset.organizationId && !activeOrganizations.some((item) => item.id === preset.organizationId);

  useEffect(() => {
    if (values.organizationId && !organizations.some((item) => item.id === values.organizationId && item.active)) {
      form.setFieldValue("organizationId", undefined);
    }
  }, [form, organizations, values.organizationId]);

  const invite = useMutation({
    mutationFn: (input: InvitationForm) => {
      const recipient = input.email.trim().toLowerCase();
      const account = users.find((user) => user.email.trim().toLowerCase() === recipient);
      if (input.purpose === "registration") {
        if (account) throw new MessageError("identity.emailAlreadyRegisteredSelectAnOrganization");
        return api<CreatedInvitation>("/api/invitations", "POST", { email: recipient });
      }
      const selected = organizations.find((item) => item.id === input.organizationId && item.active);
      if (!selected) throw new MessageError("identity.selectAnActiveOrganizationAndTry");
      const membership = account?.organizations.find((item) => item.id === selected.id);
      if (membership) throw new MessageError(membership.memberActive
        ? "identity.userAlreadyBelongsToThisOrganization"
        : "identity.userDisabledInThisOrganizationRestore");
      return api<CreatedInvitation>("/api/invitations", "POST", {
        email: recipient, organizationId: selected.id, role: input.role,
      });
    },
    onSuccess: () => client.invalidateQueries({ queryKey: ["platform-invitations"] }),
  });
  const result = invite.data;
  const link = result ? `${location.origin}/invite#${result.token}` : "";

  return <WorkDrawer dirty={result ? false : undefined} submitting={invite.isPending} open size={560} title={result ? t("identity.invitationCreated") : existing ? t("identity.inviteToOrganization") : t("identity.inviteToRegister")}
    onClose={() => { if (!invite.isPending) onClose(); }} closable={!invite.isPending}
    mask={{ closable: !invite.isPending }} keyboard={!invite.isPending}
    footer={(close) => result ? <Space wrap>
      {permissions["invitation.read"] === "all" && <Button onClick={onShowInvitations}>{t("identity.viewInvitations")}</Button>}
      <Button type="primary" onClick={onClose}>{t("common.done")}</Button>
    </Space> : <Space wrap>
      <Button disabled={invite.isPending} onClick={close}>{t("common.cancel")}</Button>
      <Button type="primary" htmlType="submit" form={formId} loading={invite.isPending}>{t("identity.createInvitation")}</Button>
    </Space>}>
    {result ? <Space orientation="vertical" size={20} style={{ width: "100%" }}>
      <Alert showIcon type="success" title={t("identity.shareTheInvitationLink")} description={t("identity.theLinkExpiresAfter72Hours")}/>
      <Descriptions column={1} size="small" items={[
        { key: "email", label: t("identity.invitedEmail2"), children: <Typography.Text style={{ overflowWrap: "anywhere" }}>{result.email}</Typography.Text> },
        { key: "purpose", label: t("identity.invitationType"), children: <InvitationTypeTag invitation={result}/> },
        { key: "organization", label: t("identity.targetOrganization"), children: <InvitationOrganization invitation={result}/> },
        ...(result.organizationId ? [
          { key: "role", label: t("identity.organizationRole2"), children: roleDisplayName(result.role, result.roleName) },
        ] : []),
        { key: "expires", label: t("identity.validUntil"), children: new Date(result.expiresAt).toLocaleString(currentLanguage()) },
      ]}/>
      <div>
        <Typography.Paragraph copyable={{ text: link, tooltips: [t("identity.copyInvitationLink"), t("common.copied")] }}
          style={{ overflowWrap: "anywhere", marginBottom: 8 }}>{link}</Typography.Paragraph>
        <Typography.Text type="secondary">{t("identity.thisLinkIsShownOnlyOnce")}</Typography.Text>
      </div>
      <Button block href={link} target="_blank" rel="noopener noreferrer">{t("identity.openInvitationPage")}</Button>
    </Space> : <Form<InvitationForm> form={form} id={formId} name={formId} layout="vertical" initialValues={initialValues} noValidate
      disabled={invite.isPending} onValuesChange={() => invite.reset()}
      onFinish={(input) => { if (!invite.isPending) invite.mutate(input); }}>
      <Form.Item name="email" label={t("identity.invitedEmail2")} extra={t("identity.onlyThisEmailCanAcceptThe")} rules={[
        { required: true, whitespace: true, message: translatedText("identity.enterTheInvitedEmail") },
        { type: "email", transform: (value: string) => value.trim(), message: translatedText("identity.enterAValidEmailAddress") },
      ]}>
        <Input type="email" maxLength={254} autoComplete="off" placeholder="name@company.com"/>
      </Form.Item>
      {existing && <Alert type="info" showIcon title={t("identity.accountAlreadyExists")} description={t("identity.chooseAnOrganizationToInviteThis")} style={{ marginBottom: 20 }}/>}
      <Form.Item name="purpose" label={t("identity.joinOrganizationOptional")}>
        <Radio.Group>
          <Space orientation="vertical" size={12}>
            <Radio value="registration">{t("identity.skipForNow")}</Radio>
            <Typography.Text type="secondary">{t("identity.registrationOnlySignInAfterRegistration")}</Typography.Text>
            <Radio value="organization">{existing ? t("identity.joinOrganization") : t("identity.joinAfterRegistration")}</Radio>
            <Typography.Text type="secondary">{t("identity.acceptingTheInvitationAlsoJoinsThe")}</Typography.Text>
          </Space>
        </Radio.Group>
      </Form.Item>
      {joinsOrganization && <>
        {(!activeOrganizations.length || (stalePreset && !organization)) && <Alert type="warning" showIcon
          title={activeOrganizations.length ? t("identity.originalOrganizationDisabledOrUnavailableSelect") : t("identity.noActiveOrganizationsAvailableForInvitations")}
          style={{ marginBottom: 20 }}/>}
        <Form.Item name="organizationId" label={t("common.selectOrganization")} rules={[{ required: true, message: translatedText("identity.chooseAnActiveOrganization") }]}>
          <Select showSearch optionFilterProp="label" placeholder={t("identity.chooseAnActiveOrganization")}
            options={activeOrganizations.map((item) => ({ value: item.id, label: item.name }))}/>
        </Form.Item>
        <Form.Item name="role" label={t("identity.organizationRole2")} rules={[{ required: true, message: translatedText("identity.selectAnOrganizationRole") }]}>
          <Select disabled={!organization || invite.isPending} options={roleOptions(organization?.inviteRoles ?? [])}/>
        </Form.Item>
      </>}
      <Typography.Paragraph type="secondary">{t("identity.newAccountRoles")}</Typography.Paragraph>
      {invite.error && <Alert role="alert" showIcon type="error" title={t("identity.couldNotCreateInvitation")} description={<FailureText failure={invite.error}/>}/>}
    </Form>}
  </WorkDrawer>;
}
