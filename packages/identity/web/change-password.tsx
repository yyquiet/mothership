import { WorkDrawer } from "@mothership/ui";
import { Alert, Form, Input } from "antd";
import { useMutation } from "@tanstack/react-query";

type Passwords = { currentPassword: string; newPassword: string; confirmation: string };
const errors: Record<string, string> = {
  INVALID_PASSWORD: "当前密码不正确，请重新输入。",
  PASSWORD_TOO_SHORT: "新密码至少需要 8 个字符。",
  PASSWORD_TOO_LONG: "新密码不能超过 128 个字符。",
};

/** Changes the signed-in account's password and replaces its other sessions. Unmount on close to clear the form. */
export function ChangePasswordDrawer({ api, onClose }: {
  api: <T>(path: string, method?: string, data?: unknown) => Promise<T>;
  onClose: () => void;
}) {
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
  const description = errors[code] ?? (status === 401 ? "登录已过期，请重新登录后修改密码。" :
    status === 429 ? "操作过于频繁，请稍后再试。" : failure?.message);
  return <WorkDrawer dirty={change.isSuccess ? false : undefined} open title="修改密码" onClose={onClose} onSubmit={change.isSuccess ? onClose : undefined}
    submitText={change.isSuccess ? "完成" : "确认修改"}
    cancelButtonProps={{ disabled: change.isPending, style: change.isSuccess ? { display: "none" } : undefined }}
    submitButtonProps={{ form: "change-password", htmlType: change.isSuccess ? "button" : "submit" }}
    submitting={change.isPending} closable={!change.isPending} mask={{ closable: !change.isPending }} keyboard={!change.isPending}>
    {change.isSuccess ? <Alert type="success" showIcon title="密码已修改" description="当前登录已保留，其他设备需要使用新密码重新登录。"/> :
      <Form<Passwords> form={form} name="change-password" id="change-password" layout="vertical" disabled={change.isPending} onFinish={() => change.mutate()}>
        <Form.Item name="currentPassword" label="当前密码" rules={[{ required: true, message: "请输入当前密码" }]}>
          <Input.Password autoComplete="current-password"/>
        </Form.Item>
        <Form.Item name="newPassword" label="新密码" rules={[
          { required: true, message: "请输入新密码" }, { min: 8, max: 128, message: "新密码长度为 8–128 个字符" },
        ]}>
          <Input.Password autoComplete="new-password"/>
        </Form.Item>
        <Form.Item name="confirmation" label="确认新密码" dependencies={["newPassword"]} rules={[
          { required: true, message: "请再次输入新密码" },
          ({ getFieldValue }) => ({ validator: (_, value) => !value || value === getFieldValue("newPassword")
            ? Promise.resolve() : Promise.reject(new Error("两次输入的新密码不一致")) }),
        ]}>
          <Input.Password autoComplete="new-password"/>
        </Form.Item>
        {failure && <Alert type="error" role="alert" showIcon title="修改未成功" description={description}/>}
      </Form>}
  </WorkDrawer>;
}
