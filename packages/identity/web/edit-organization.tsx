import { translatedText, useT } from "@mothership/ui/i18n";
import { FailureText, WorkDrawer } from "@mothership/ui";
import { Alert, Form, Input } from "antd";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { Organization } from "./index";

/** Creates an organization or renames it without changing its state or memberships. */
export function OrganizationEditorDrawer({ api, organization, onClose }: {
  api: <T>(path: string, method?: string, data?: unknown) => Promise<T>;
  organization?: Organization;
  onClose: () => void;
}) {
  const t = useT();
  const client = useQueryClient();
  const rename = useMutation({
    mutationFn: ({ name }: { name: string }) => api(`/api/organizations${organization ? "/" + organization.id : ""}`, organization ? "PATCH" : "POST", { name: name.trim() }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["organizations"] });
      onClose();
    },
  });
  return <WorkDrawer open title={organization ? t("identity.editOrganization") : t("identity.createOrganization")} onClose={onClose} submitText={organization ? t("common.save") : t("identity.createOrganization")} submitting={rename.isPending}
    submitButtonProps={{ form: "edit-organization", htmlType: "submit" }} cancelButtonProps={{ disabled: rename.isPending }}
    closable={!rename.isPending} mask={{ closable: !rename.isPending }} keyboard={!rename.isPending}>
    <Form<{ name: string }> id="edit-organization" name="edit-organization" layout="vertical"
      initialValues={{ name: organization?.name }} disabled={rename.isPending} onFinish={(values) => rename.mutate(values)}>
      <Form.Item name="name" label={t("identity.organizationName")} rules={[{ required: true, whitespace: true, message: translatedText("identity.enterAnOrganizationName") }]}>
        <Input maxLength={120} autoFocus/>
      </Form.Item>
      {rename.error && <Alert type="error" role="alert" title={t("identity.updateFailed")} description={<FailureText failure={rename.error}/>}/>}
    </Form>
  </WorkDrawer>;
}
