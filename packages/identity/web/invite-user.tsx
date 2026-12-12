import { roleOptions } from "./user-management-types";
import { WorkDrawer, usePermissions } from "@mothership/ui";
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
        if (account) throw new Error("该邮箱已注册，无需重复邀请注册。请选择一个组织，邀请该用户加入。");
        return api<CreatedInvitation>("/api/invitations", "POST", { email: recipient });
      }
      const selected = organizations.find((item) => item.id === input.organizationId && item.active);
      if (!selected) throw new Error("请选择一个启用的组织后重试。");
      const membership = account?.organizations.find((item) => item.id === selected.id);
      if (membership) throw new Error(membership.memberActive
        ? "该用户已在所选组织中，无需重复邀请。"
        : "该用户在所选组织中已停用，请前往该组织的成员管理恢复。");
      return api<CreatedInvitation>("/api/invitations", "POST", {
        email: recipient, organizationId: selected.id, role: input.role,
      });
    },
    onSuccess: () => client.invalidateQueries({ queryKey: ["platform-invitations"] }),
  });
  const result = invite.data;
  const link = result ? `${location.origin}/invite#${result.token}` : "";

  return <WorkDrawer dirty={result ? false : undefined} submitting={invite.isPending} open size={560} title={result ? "邀请已生成" : existing ? "邀请加入组织" : "邀请注册"}
    onClose={() => { if (!invite.isPending) onClose(); }} closable={!invite.isPending}
    mask={{ closable: !invite.isPending }} keyboard={!invite.isPending}
    footer={(close) => result ? <Space wrap>
      {permissions["invitation.read"] === "all" && <Button onClick={onShowInvitations}>查看邀请记录</Button>}
      <Button type="primary" onClick={onClose}>完成</Button>
    </Space> : <Space wrap>
      <Button disabled={invite.isPending} onClick={close}>取消</Button>
      <Button type="primary" htmlType="submit" form={formId} loading={invite.isPending}>生成邀请</Button>
    </Space>}>
    {result ? <Space orientation="vertical" size={20} style={{ width: "100%" }}>
      <Alert showIcon type="success" title="分享邀请链接给受邀人" description="链接有效期为 72 小时，接受一次后失效。"/>
      <Descriptions column={1} size="small" items={[
        { key: "email", label: "受邀邮箱", children: <Typography.Text style={{ overflowWrap: "anywhere" }}>{result.email}</Typography.Text> },
        { key: "purpose", label: "邀请类型", children: <InvitationTypeTag invitation={result}/> },
        { key: "organization", label: "目标组织", children: <InvitationOrganization invitation={result}/> },
        ...(result.organizationId ? [
          { key: "role", label: "组织内角色", children: result.roleName ?? result.role },
        ] : []),
        { key: "expires", label: "有效期至", children: new Date(result.expiresAt).toLocaleString("zh-CN") },
      ]}/>
      <div>
        <Typography.Paragraph copyable={{ text: link, tooltips: ["复制邀请链接", "已复制"] }}
          style={{ overflowWrap: "anywhere", marginBottom: 8 }}>{link}</Typography.Paragraph>
        <Typography.Text type="secondary">链接仅在本次生成后显示，请保存并分享给受邀人。</Typography.Text>
      </div>
      <Button block href={link} target="_blank" rel="noopener noreferrer">打开受邀页面</Button>
    </Space> : <Form<InvitationForm> form={form} id={formId} name={formId} layout="vertical" initialValues={initialValues} noValidate
      disabled={invite.isPending} onValuesChange={() => invite.reset()}
      onFinish={(input) => { if (!invite.isPending) invite.mutate(input); }}>
      <Form.Item name="email" label="受邀邮箱" extra="邀请绑定此邮箱，由受邀人自己设置姓名和密码。" rules={[
        { required: true, whitespace: true, message: "请输入受邀邮箱" },
        { type: "email", transform: (value: string) => value.trim(), message: "请输入有效的邮箱地址" },
      ]}>
        <Input type="email" maxLength={254} autoComplete="off" placeholder="name@company.com"/>
      </Form.Item>
      {existing && <Alert type="info" showIcon title="该邮箱已有账号" description="请选择一个组织，邀请该用户加入。接受邀请前不会改变组织成员关系。" style={{ marginBottom: 20 }}/>}
      <Form.Item name="purpose" label="加入组织（可选）">
        <Radio.Group>
          <Space orientation="vertical" size={12}>
            <Radio value="registration">暂不加入组织</Radio>
            <Typography.Text type="secondary">仅邀请注册。注册后可登录平台，加入组织后使用工作台。</Typography.Text>
            <Radio value="organization">{existing ? "加入组织" : "注册后加入组织"}</Radio>
            <Typography.Text type="secondary">接受邀请时，同时加入所选组织。</Typography.Text>
          </Space>
        </Radio.Group>
      </Form.Item>
      {joinsOrganization && <>
        {(!activeOrganizations.length || (stalePreset && !organization)) && <Alert type="warning" showIcon
          title={activeOrganizations.length ? "原邀请组织已停用或不可用，请重新选择启用的组织。" : "当前没有可邀请加入的启用组织。"}
          style={{ marginBottom: 20 }}/>}
        <Form.Item name="organizationId" label="选择组织" rules={[{ required: true, message: "请选择一个启用的组织" }]}>
          <Select showSearch optionFilterProp="label" placeholder="请选择一个启用的组织"
            options={activeOrganizations.map((item) => ({ value: item.id, label: item.name }))}/>
        </Form.Item>
        <Form.Item name="role" label="组织内角色" rules={[{ required: true, message: "请选择组织内角色" }]}>
          <Select disabled={!organization || invite.isPending} options={roleOptions(organization?.inviteRoles ?? [])}/>
        </Form.Item>
      </>}
      <Typography.Paragraph type="secondary">新注册账号默认为普通用户，组织角色仅在所选组织内生效。</Typography.Paragraph>
      {invite.error && <Alert role="alert" showIcon type="error" title="邀请未生成" description={invite.error.message}/>}
    </Form>}
  </WorkDrawer>;
}
