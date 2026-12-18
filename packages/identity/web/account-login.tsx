import { translatedText, useT } from "@mothership/ui/i18n";
import { Alert, Form, Input } from "antd";
import { useMutation } from "@tanstack/react-query";
import { FailureText, WorkDrawer } from "@mothership/ui";

/** Adds an authenticated device account without signing out the existing browser identities. */
export function AccountLoginDrawer({ api, onClose, onSignedIn }: {
  api: <T>(path: string, method?: string, data?: unknown) => Promise<T>;
  onClose: () => void; onSignedIn: () => Promise<void>;
}) {
  const t = useT();
  const [form] = Form.useForm<{ email: string; password: string }>();
  const signIn = useMutation({ mutationFn: async (values: { email: string; password: string }) => {
    await api("/api/auth/sign-in/email", "POST", values);
    await onSignedIn();
    onClose();
  } });
  return <WorkDrawer open title={t("common.addAccount")} onClose={onClose} onSubmit={() => form.submit()} submitText={t("identity.signInAndSwitch")}
    submitting={signIn.isPending}>
    <Alert type="info" title={t("identity.otherAccountsStaySignedIn")} description={t("identity.youllSwitchToTheNewAccount")}/>
    <Form form={form} name="add-account" noValidate layout="vertical" disabled={signIn.isPending} onFinish={values => signIn.mutate(values)}>
      <Form.Item name="email" label={t("identity.workEmail")} rules={[{ required: true, message: translatedText("identity.enterYourWorkEmail") }, { type: "email", message: translatedText("identity.enterAValidEmail") }]}>
        <Input type="email" autoComplete="username" placeholder="name@company.com"/>
      </Form.Item>
      <Form.Item name="password" label={t("identity.password")} rules={[{ required: true, message: translatedText("identity.enterYourPassword") }]}>
        <Input.Password autoComplete="current-password" placeholder={t("identity.enterYourPassword")}/>
      </Form.Item>
      {signIn.error && <Alert type="error" role="alert" title={t("identity.signInFailed")} description={<FailureText failure={signIn.error}
        summary={"status" in signIn.error && signIn.error.status === 401 && !("code" in signIn.error && signIn.error.code === "UNAUTHENTICATED")
          ? t("identity.incorrectEmailOrPasswordCheckAnd") : undefined}/>}/>}
    </Form>
  </WorkDrawer>;
}
