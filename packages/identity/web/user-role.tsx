import { Alert, Form, Select, Typography } from "antd";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { WorkDrawer } from "@mothership/ui";
import { roleOptions, type RoleOption, type IdentityApi, type PlatformUser } from "./user-management-types";

/** Replaces only the platform binding. Organization memberships keep their own roles. */
export function UserRoleDrawer({ user, roles, api, onClose }: {
  user: PlatformUser; roles: RoleOption[]; api: IdentityApi; onClose: () => void;
}) {
  const client = useQueryClient();
  const [form] = Form.useForm<{ role: string }>();
  const save = useMutation({
    mutationFn: (role: string) => api(`/api/users/${user.id}`, "PATCH", { role: role || null }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: ["users"] }); onClose(); },
  });
  return <WorkDrawer open title="修改系统角色" onClose={onClose} submitting={save.isPending} onSubmit={() => form.submit()}>
    <Typography.Paragraph>{user.name} · {user.email}</Typography.Paragraph>
    <Form form={form} layout="vertical" initialValues={{ role: user.role ?? "" }} disabled={save.isPending} onFinish={({ role }) => save.mutate(role)}>
      <Form.Item name="role" label="系统角色" extra="普通用户不绑定平台角色，组织内角色不受影响。">
        <Select options={[{ value: "", label: "普通用户" }, ...roleOptions(roles)]}/>
      </Form.Item>
      {save.error && <Alert type="error" showIcon title="修改未成功" description={save.error.message}/>}
    </Form>
  </WorkDrawer>;
}
