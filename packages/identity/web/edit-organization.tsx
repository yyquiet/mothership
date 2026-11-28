import { WorkDrawer } from "@mothership/ui";
import { Alert, Form, Input } from "antd";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { Organization } from "./index";

/** Edits an organization's name without changing its enabled state or member relationships. */
export function EditOrganizationDrawer({ api, organization, onClose }: {
  api: <T>(path: string, method?: string, data?: unknown) => Promise<T>;
  organization: Organization;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const rename = useMutation({
    mutationFn: ({ name }: { name: string }) => api(`/api/organizations/${organization.id}`, "PATCH", { name: name.trim() }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["organizations"] });
      onClose();
    },
  });
  return <WorkDrawer open title="修改组织" onClose={onClose} submitText="保存" submitting={rename.isPending}
    submitButtonProps={{ form: "edit-organization", htmlType: "submit" }} cancelButtonProps={{ disabled: rename.isPending }}
    closable={!rename.isPending} mask={{ closable: !rename.isPending }} keyboard={!rename.isPending}>
    <Form<{ name: string }> id="edit-organization" name="edit-organization" layout="vertical"
      initialValues={{ name: organization.name }} disabled={rename.isPending} onFinish={(values) => rename.mutate(values)}>
      <Form.Item name="name" label="组织名称" rules={[{ required: true, whitespace: true, message: "请输入组织名称" }]}>
        <Input maxLength={120} autoFocus/>
      </Form.Item>
      {rename.error && <Alert type="error" role="alert" title="修改未成功" description={rename.error.message}/>}
    </Form>
  </WorkDrawer>;
}
