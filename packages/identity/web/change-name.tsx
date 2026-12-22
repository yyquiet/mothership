import { translatedText, useT } from "@mothership/ui/i18n";
import { FailureText, WorkDrawer } from "@mothership/ui";
import { Alert, Form, Input } from "antd";
import { useMutation, useQueryClient } from "@tanstack/react-query";

/** Renames the signed-in account and refreshes its name in the console and member lists. */
export function ChangeNameDrawer({ api, name, onClose }: {
  api: <T>(path: string, method?: string, data?: unknown) => Promise<T>;
  name: string;
  onClose: () => void;
}) {
  const t = useT();
  const client = useQueryClient();
  const change = useMutation({
    mutationFn: ({ name }: { name: string }) => api("/api/me", "PATCH", { name: name.trim() }),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ["me"] }),
        client.invalidateQueries({ queryKey: ["members"] }),
        client.invalidateQueries({ queryKey: ["users"] }),
      ]);
      onClose();
    },
  });
  return <WorkDrawer open title={t("common.changeName")} onClose={onClose} submitText={t("common.save")} submitting={change.isPending}
    submitButtonProps={{ form: "change-name", htmlType: "submit" }} cancelButtonProps={{ disabled: change.isPending }}
    closable={!change.isPending} mask={{ closable: !change.isPending }} keyboard={!change.isPending}>
    <Form<{ name: string }> id="change-name" name="change-name" layout="vertical" initialValues={{ name }}
      disabled={change.isPending} onFinish={(values) => change.mutate(values)}>
      <Form.Item name="name" label={t("identity.name")} rules={[{ required: true, whitespace: true, message: translatedText("identity.enterAName") }]}>
        <Input maxLength={120} autoComplete="name" autoFocus/>
      </Form.Item>
      {change.error && <Alert type="error" role="alert" title={t("identity.updateFailed")} description={<FailureText failure={change.error}/>}/>}
    </Form>
  </WorkDrawer>;
}
