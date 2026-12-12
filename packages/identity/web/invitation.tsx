import { Alert, Button, Card, Form, Input, Spin, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Brand, type BrowserApi } from "@mothership/ui";

type Api = BrowserApi;
type Actor = { userId: string; email: string };
type InvitationPreview = {
  email: string;
  organization: { id: string; name: string } | null;
  role: string | null;
  roleName: string | null;
  hasAccount: boolean;
  memberStatus: "active" | "inactive" | null;
};
type JoinInput = { name?: string; password?: string };

/** Validates one invitation and keeps its form and mutation state isolated from other links. */
function InvitationContent({ api, token }: { api: Api; token: string }) {
  const client = useQueryClient();
  const [accepted, setAccepted] = useState<"created" | "joined">();
  const actor = useQuery({ queryKey: ["me"], queryFn: async () => {
    try { return await api<Actor>("/api/me"); }
    catch (error) {
      if (error instanceof Error && "status" in error && error.status === 401) return null;
      throw error;
    }
  }, retry: false });
  const preview = useQuery({
    queryKey: ["invitation-preview", token], enabled: !!token && !accepted, retry: false,
    queryFn: () => api<InvitationPreview>("/api/invitations/preview", "POST", { token }),
  });
  const info = preview.data;
  const organization = info?.organization;
  const matchingAccount = !!actor.data && actor.data.email.toLowerCase() === info?.email;
  const accounts = useQuery({ queryKey: ["account-sessions"], enabled: !!info && !matchingAccount,
    queryFn: () => api<{ id: string; email: string }[]>("/api/account-sessions") });
  const invitedAccount = accounts.data?.find(account => account.email.toLowerCase() === info?.email);
  async function sessionAction(path: string, body: unknown = {}) {
    return api.raw(path, { method: "POST", headers: { "Content-Type": "application/json",
      ...(actor.data ? { "X-Mothership-Account": actor.data.userId } : {}) }, body: JSON.stringify(body) });
  }
  const join = useMutation({
    mutationFn: async (input: JoinInput) => {
      if (!info) throw new Error("邀请信息尚未加载，请稍后重试。");
      if (info.hasAccount && !matchingAccount) {
        await sessionAction("/api/auth/sign-in/email", { email: info.email, password: input.password });
      }
      await api("/api/invitations/accept", "POST", { token, ...(!info.hasAccount ? input : {}) });
      return info.hasAccount ? "joined" as const : "created" as const;
    },
    onSuccess: (result) => {
      history.replaceState(null, "", "/invite");
      setAccepted(result);
      void client.invalidateQueries({ queryKey: ["organizations"] });
      void client.invalidateQueries({ queryKey: ["users"] });
      void client.invalidateQueries({ queryKey: ["platform-invitations"] });
    },
    onSettled: () => client.invalidateQueries({ queryKey: ["me"] }),
  });
  const chooseAccount = useMutation({ mutationFn: () => sessionAction(invitedAccount
    ? `/api/account-sessions/${invitedAccount.id}/activate` : "/api/account-sessions/deactivate"),
    onSettled: async () => { await Promise.all([client.invalidateQueries({ queryKey: ["me"] }), client.invalidateQueries({ queryKey: ["account-sessions"] })]); },
  });
  const issue = join.error && "status" in join.error && join.error.status === 401
    ? "密码不正确，请检查后重试。" : join.error?.message;

  let content;
  if (accepted) content = <Alert type="success" title={accepted === "created"
    ? organization ? "账号已创建并加入组织" : "账号已创建" : organization ? "已加入组织" : "账号已注册"}
    description={accepted === "created" ? `${organization ? "" : "当前尚未加入组织。"}请使用受邀邮箱和刚设置的密码登录。` : undefined}
    action={<Button href="/">{accepted === "created" ? "前往登录" : "进入平台"}</Button>}/>;
  else if (!token || preview.error) content = <Alert type="warning" title="邀请不可用"
    description={preview.error?.message ?? "邀请链接无效，请联系组织管理员。"} action={<Button href="/">前往登录</Button>}/>;
  else if (preview.isPending || actor.isPending) content = <Spin aria-label="正在加载邀请"/>;
  else if (actor.error) content = <Alert type="error" title="无法确认登录状态" description={actor.error.message}
    action={<Button onClick={() => void actor.refetch()}>重试</Button>}/>;
  else if (info) content = <>
    <Typography.Title level={4}>{organization ? `加入 ${organization.name}` : "创建 Mothership 账号"}</Typography.Title>
    <Typography.Paragraph type="secondary">受邀邮箱：{info.email}
      {organization && <><br/>组织内角色：{info.roleName ?? info.role}</>}
    </Typography.Paragraph>
    {!matchingAccount && (actor.data || invitedAccount) ? <>
      <Alert type="info" title={actor.data ? "当前登录账号与受邀邮箱不一致" : "受邀账号已保留登录"}
        description={`${actor.data ? `当前账号：${actor.data.email}。` : ""}现有账号会保留，可稍后切回。请选择受邀邮箱继续。`}/>
      {chooseAccount.error && <Alert type="error" role="alert" title={chooseAccount.error.message}/>}
      {accounts.error && <Alert type="error" title={accounts.error.message} action={<Button onClick={() => void accounts.refetch()}>重试</Button>}/>}
      <Button block onClick={() => chooseAccount.mutate()} loading={chooseAccount.isPending} disabled={accounts.isPending || accounts.isError}>
        {invitedAccount ? "切换为受邀账号" : "使用受邀邮箱继续"}
      </Button>
    </> : info.memberStatus ? <Alert type={info.memberStatus === "active" ? "info" : "warning"}
      title={info.memberStatus === "active" ? "该账号已在组织中，无需再次加入" : "该账号在组织中已停用"}
      description={info.memberStatus === "inactive" ? "请联系组织管理员在成员列表中恢复访问。" : undefined}
      action={<Button href="/">前往平台</Button>}/> : !organization && info.hasAccount ? <Alert type="info"
      title="该邮箱已注册，无需再次创建账号" description="请使用已有账号登录平台。"
      action={<Button href="/">{matchingAccount ? "进入平台" : "前往登录"}</Button>}/> :
    <Form<JoinInput> key={`${info.hasAccount}-${actor.data?.userId ?? "guest"}`} name="accept-invitation"
      layout="vertical" disabled={join.isPending} onFinish={(values) => join.mutate(values)}>
      <Typography.Title level={5}>{!info.hasAccount ? organization ? "创建账号并加入" : "创建账号"
        : matchingAccount ? "确认加入组织" : "登录后加入"}</Typography.Title>
      <Typography.Paragraph type="secondary">{!info.hasAccount ? organization ? "该邮箱尚未注册，请填写姓名并设置登录密码。"
        : "填写姓名并设置登录密码。注册后可登录平台，加入组织后使用工作台。"
        : matchingAccount ? "已登录受邀账号，确认后即可加入组织。" : "该邮箱已有账号，请使用原密码登录并加入组织。"}</Typography.Paragraph>
      {!info.hasAccount && <Form.Item name="name" label="姓名" rules={[{ required: true, whitespace: true, message: "请输入姓名" }]}>
        <Input maxLength={120} autoComplete="name"/>
      </Form.Item>}
      {!matchingAccount && <Form.Item name="password" label={info.hasAccount ? "密码" : "设置密码"} rules={[
        { required: true, message: info.hasAccount ? "请输入登录密码" : "请设置登录密码" },
        ...(!info.hasAccount ? [{ min: 8, max: 128, message: "密码长度应为 8 至 128 个字符" }] : []),
      ]}>
        <Input.Password autoComplete={info.hasAccount ? "current-password" : "new-password"}/>
      </Form.Item>}
      {issue && <Alert type="error" role="alert" title={organization ? "加入未成功" : "注册未成功"} description={issue}/>}
      <Button type="primary" htmlType="submit" loading={join.isPending} block>
        {!info.hasAccount ? organization ? "创建账号并加入" : "创建账号" : matchingAccount ? "加入组织" : "登录并加入"}
      </Button>
    </Form>}
  </>;
  return <main className="auth-page"><header className="auth-brand"><Brand/></header>
    <Card className="auth" title={info ? organization ? "接受组织邀请" : "接受注册邀请" : "接受邀请"}>{content}</Card>
  </main>;
}

/** Shows account creation or sign-in for the invitation in the current URL. */
export function InvitationPage({ api }: { api: Api }) {
  const [token, setToken] = useState(() => location.hash.slice(1));
  useEffect(() => {
    const update = () => setToken(location.hash.slice(1));
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  return <InvitationContent key={token} api={api} token={token}/>;
}
