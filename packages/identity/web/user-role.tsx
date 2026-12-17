import { useT } from "@mothership/ui/i18n";
import { Alert, Form, Select, Typography } from "antd";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FailureText, WorkDrawer } from "@mothership/ui";
import { roleOptions, type RoleOption, type IdentityApi, type PlatformUser } from "./user-management-types";

/** Replaces only the platform binding. Organization memberships keep their own roles. */
export function UserRoleDrawer({ user, roles, api, onClose }: {
  user: PlatformUser; roles: RoleOption[]; api: IdentityApi; onClose: () => void;
}) {
  const t = useT();
  const client = useQueryClient();
  const [form] = Form.useForm<{ role: string }>();
  const save = useMutation({
    mutationFn: (role: string) => api(`/api/users/${user.id}`, "PATCH", { role: role || null }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: ["users"] }); onClose(); },
  });
  return <WorkDrawer open title={t("identity.changeSystemRole")} onClose={onClose} submitting={save.isPending} onSubmit={() => form.submit()}>
    <Typography.Paragraph>{user.name} · {user.email}</Typography.Paragraph>
    <Form form={form} layout="vertical" initialValues={{ role: user.role ?? "" }} disabled={save.isPending} onFinish={({ role }) => save.mutate(role)}>
      <Form.Item name="role" label={t("identity.systemRole")} extra={t("identity.regularUsersHaveNoPlatformRole")}>
        <Select options={[{ value: "", label: t("identity.regularUser") }, ...roleOptions(roles)]}/>
      </Form.Item>
      {save.error && <Alert type="error" showIcon title={t("identity.updateFailed")} description={<FailureText failure={save.error}/>}/>}
    </Form>
  </WorkDrawer>;
}
