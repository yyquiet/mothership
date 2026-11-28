import { Alert, Form, Select, Typography } from "antd";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { WorkDrawer } from "@mothership/ui";
import type { IdentityApi } from "./user-management-types";

/** Saves a member's organization role explicitly instead of mutating from a table selector. */
export function MemberRoleDrawer({ api, organizationId, member, onClose }: {
  api: IdentityApi; organizationId: string; member: { id: string; name: string; email: string; role: string }; onClose: () => void;
}) {
  const client = useQueryClient();
  const [form] = Form.useForm();
  const save = useMutation({ mutationFn: (value: { role: string }) => api(`/api/organizations/${organizationId}/members/${member.id}`, "PATCH", value),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: ["members", organizationId] }); onClose(); } });
  return <WorkDrawer open title="修改组织角色" onClose={onClose} onSubmit={() => form.submit()} submitting={save.isPending}>
    <Typography.Paragraph>{member.name} · {member.email}</Typography.Paragraph>
    <Form form={form} layout="vertical" initialValues={{ role: member.role }} disabled={save.isPending} onFinish={values => save.mutate(values)}>
      <Form.Item name="role" label="组织内角色" rules={[{ required: true }]}><Select options={[
        { value: "member", label: "成员" }, { value: "admin", label: "组织管理员" },
      ]}/></Form.Item>
      {save.error && <Alert type="error" showIcon title="修改未成功" description={save.error.message}/>}
    </Form>
  </WorkDrawer>;
}
