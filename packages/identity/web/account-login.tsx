import { Alert, Form, Input } from "antd";
import { useMutation } from "@tanstack/react-query";
import { WorkDrawer } from "@mothership/ui";

/** Adds an authenticated device account without signing out the existing browser identities. */
export function AccountLoginDrawer({ api, onClose, onSignedIn }: {
  api: <T>(path: string, method?: string, data?: unknown) => Promise<T>;
  onClose: () => void; onSignedIn: () => Promise<void>;
}) {
  const [form] = Form.useForm<{ email: string; password: string }>();
  const signIn = useMutation({ mutationFn: async (values: { email: string; password: string }) => {
    await api("/api/auth/sign-in/email", "POST", values);
    await onSignedIn();
    onClose();
  } });
  return <WorkDrawer open title="添加账号" onClose={onClose} onSubmit={() => form.submit()} submitText="登录并切换"
    submitting={signIn.isPending}>
    <Alert type="info" title="现有账号保持登录" description="添加成功后会切换到新账号，之后可以在右上角快速切回。最多保留 5 个账号。"/>
    <Form form={form} name="add-account" layout="vertical" disabled={signIn.isPending} onFinish={values => signIn.mutate(values)}>
      <Form.Item name="email" label="工作邮箱" rules={[{ required: true, message: "请输入工作邮箱" }, { type: "email", message: "请输入有效邮箱" }]}>
        <Input type="email" autoComplete="username" placeholder="name@company.com"/>
      </Form.Item>
      <Form.Item name="password" label="密码" rules={[{ required: true, message: "请输入密码" }]}>
        <Input.Password autoComplete="current-password" placeholder="请输入密码"/>
      </Form.Item>
      {signIn.error && <Alert type="error" role="alert" title="登录未成功" description={"status" in signIn.error && signIn.error.status === 401
        ? "邮箱或密码不正确，请检查后重试。" : signIn.error.message}/>}
    </Form>
  </WorkDrawer>;
}
