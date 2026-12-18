import { translate, translatedText, useT } from "@mothership/ui/i18n";
import { FailureText, WorkDrawer } from "@mothership/ui";
import { Alert, Form, Input } from "antd";
import { useMutation } from "@tanstack/react-query";

type Passwords = { currentPassword: string; newPassword: string; confirmation: string };
const errors: Record<string, string> = {
  get CREDENTIAL_ACCOUNT_NOT_FOUND() { return translate("identity.passwordUnavailable"); },
  get INVALID_PASSWORD() { return translate("identity.incorrectCurrentPasswordTryAgain"); },
  get PASSWORD_TOO_SHORT() { return translate("identity.useAtLeast8CharactersFor"); },
  get PASSWORD_TOO_LONG() { return translate("identity.newPasswordsCanHaveUpTo"); },
};

/** Changes the signed-in account's password and replaces its other sessions. Unmount on close to clear the form. */
export function ChangePasswordDrawer({ api, onClose }: {
  api: <T>(path: string, method?: string, data?: unknown) => Promise<T>;
  onClose: () => void;
}) {
  const t = useT();
  const [form] = Form.useForm<Passwords>();
  const change = useMutation({
    mutationFn: async () => {
      const { currentPassword, newPassword } = form.getFieldsValue();
      await api("/api/auth/change-password", "POST", { currentPassword, newPassword, revokeOtherSessions: true });
    },
    onSuccess: () => form.resetFields(),
  });
  const failure = change.error;
  const code = failure && "code" in failure ? String(failure.code) : "";
  const status = failure && "status" in failure ? failure.status : undefined;
  const description = Object.hasOwn(errors, code) ? errors[code] : (status === 401 ? t("identity.sessionExpiredSignInAgainTo") :
    status === 429 ? t("identity.tooManyAttemptsTryAgainLater") : undefined);
  return <WorkDrawer dirty={change.isSuccess ? false : undefined} open title={t("common.changePassword")} onClose={onClose} onSubmit={change.isSuccess ? onClose : undefined}
    submitText={change.isSuccess ? t("common.done") : t("common.confirmChanges")}
    cancelButtonProps={{ disabled: change.isPending, style: change.isSuccess ? { display: "none" } : undefined }}
    submitButtonProps={{ form: "change-password", htmlType: change.isSuccess ? "button" : "submit" }}
    submitting={change.isPending} closable={!change.isPending} mask={{ closable: !change.isPending }} keyboard={!change.isPending}>
    {change.isSuccess ? <Alert type="success" showIcon title={t("identity.passwordChanged")} description={t("identity.youreStillSignedInHereUse")}/> :
      <Form<Passwords> form={form} name="change-password" id="change-password" layout="vertical" disabled={change.isPending} onFinish={() => change.mutate()}>
        <Form.Item name="currentPassword" label={t("identity.currentPassword")} rules={[{ required: true, message: translatedText("identity.enterYourCurrentPassword") }]}>
          <Input.Password autoComplete="current-password"/>
        </Form.Item>
        <Form.Item name="newPassword" label={t("identity.newPassword")} rules={[
          { required: true, message: translatedText("identity.enterANewPassword") }, { min: 8, max: 128, message: translatedText("identity.use8128Characters") },
        ]}>
          <Input.Password autoComplete="new-password"/>
        </Form.Item>
        <Form.Item name="confirmation" label={t("identity.confirmNewPassword")} dependencies={["newPassword"]} rules={[
          { required: true, message: translatedText("identity.reEnterYourNewPassword") },
          ({ getFieldValue }) => ({ validator: (_, value) => !value || value === getFieldValue("newPassword")
            ? Promise.resolve() : Promise.reject(translatedText("identity.passwordsDoNotMatch")) }),
        ]}>
          <Input.Password autoComplete="new-password"/>
        </Form.Item>
        {failure && <Alert type="error" role="alert" showIcon title={t("identity.updateFailed")}
          description={<FailureText failure={failure} summary={description}/>}/>}
      </Form>}
  </WorkDrawer>;
}
