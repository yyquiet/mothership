import { translatedText, useT } from "@mothership/ui/i18n";
import { Alert, Form, Select, Typography } from "antd";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FailureText, WorkDrawer } from "@mothership/ui";
import { roleOptions, type RoleOption, type IdentityApi } from "./user-management-types";

/** Saves a member's organization role explicitly instead of mutating from a table selector. */
export function MemberRoleDrawer({ roles, api, organizationId, member, onClose }: {
  roles: RoleOption[]; api: IdentityApi; organizationId: string; member: { id: string; name: string; email: string; role: string }; onClose: () => void;
}) {
  const t = useT();
  const client = useQueryClient();
  const [form] = Form.useForm();
  const save = useMutation({ mutationFn: (value: { role: string }) => api(`/api/organizations/${organizationId}/members/${member.id}`, "PATCH", value),
    onSuccess: async () => { await Promise.all([client.invalidateQueries({ queryKey: ["members", organizationId] }), client.invalidateQueries({ queryKey: ["organizations"] })]); onClose(); } });
  return <WorkDrawer open title={t("identity.changeOrganizationRole")} onClose={onClose} onSubmit={() => form.submit()} submitting={save.isPending}>
    <Typography.Paragraph>{member.name} · {member.email}</Typography.Paragraph>
    <Form form={form} layout="vertical" initialValues={{ role: roles.some(option => option.key === member.role) ? member.role : undefined }} disabled={save.isPending} onFinish={values => save.mutate(values)}>
      <Form.Item name="role" label={t("identity.organizationRole2")} rules={[{ required: true, message: translatedText("common.required") }]}><Select options={roleOptions(roles)}/></Form.Item>
      {save.error && <Alert type="error" showIcon title={t("identity.updateFailed")} description={<FailureText failure={save.error}/>}/>}
    </Form>
  </WorkDrawer>;
}
