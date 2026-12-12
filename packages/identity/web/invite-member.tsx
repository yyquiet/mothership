import { useId } from "react";
import { Alert, Button, Form, Input, Select, Typography } from "antd";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { WorkDrawer } from "@mothership/ui";
import { roleOptions, type RoleOption, type IdentityApi } from "./user-management-types";

/** Invites into the current organization without requiring the platform user directory. */
export function InviteMemberDrawer({ roles, api, organizationId, onClose }: {
  roles: RoleOption[]; api: IdentityApi; organizationId: string; onClose: () => void;
}) {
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
  return <WorkDrawer open title={link ? "邀请已生成" : "邀请组织成员"} onClose={onClose} submitting={invite.isPending}
    dirty={link ? false : undefined} submitText="生成邀请" submitButtonProps={{ form: formId, htmlType: "submit" }}
    footer={link ? <Button type="primary" onClick={onClose}>完成</Button> : undefined}>
    {link ? <Alert type="success" showIcon title="将链接分享给受邀人" description={<>
      <Typography.Paragraph copyable={{ text: link }} style={{ overflowWrap: "anywhere" }}>{link}</Typography.Paragraph>
      链接有效期为 72 小时，仅在本次生成后显示。接受邀请前不会改变组织成员关系。
    </>}/> : <Form id={formId} name={formId} layout="vertical" initialValues={{ role: roles.find(option => option.key === "member")?.key ?? roles[0]?.key }} disabled={invite.isPending}
      onFinish={(value: { email: string; role: string }) => { if (!invite.isPending) invite.mutate(value); }}>
      <Form.Item name="email" label="受邀人邮箱" rules={[{ required: true, message: "请输入受邀人邮箱" }, { type: "email", message: "请输入有效的邮箱地址" }]}>
        <Input maxLength={254}/>
      </Form.Item>
      <Form.Item name="role" label="组织内角色" rules={[{ required: true }]}><Select options={roleOptions(roles)}/></Form.Item>
      {invite.error && <Alert type="error" showIcon title="邀请未生成" description={invite.error.message}/>}
    </Form>}
  </WorkDrawer>;
}
