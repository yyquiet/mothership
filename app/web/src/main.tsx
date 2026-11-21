import { AgentsPage } from "@mothership/agents/web";
import { McpPage } from "@mothership/mcp/web";
import { SkillsPage } from "@mothership/skills/web";
import { ModelsPage } from "@mothership/models/web";
import { createRoot } from "react-dom/client";
import { Alert, Button, Card, ConfigProvider, Form, Input, Layout, Menu, Select, Space, Spin, Typography } from "antd";
import zhCN from "antd/locale/zh_CN";
import { createRootRoute, createRoute, createRouter, Outlet, RouterProvider, useNavigate, useRouterState } from "@tanstack/react-router";
import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { MembersPage, OrganizationsPage, type Organization } from "@mothership/identity/web";
import { SandboxesPage } from "@mothership/sandboxes/web";
import { ApiError, request } from "./api";
import "./style.css";

const labels = {
  "/": "成员沙盒", "/organizations": "组织管理", "/members": "成员管理", "/models": "模型网关",
  "/skills": "Skill", "/mcp": "MCP", "/agents": "定制 Agent", "/workbench": "我的工作台",
} as const;
type Page = keyof typeof labels;
type Actor = { userId: string; email: string; platformAdmin: boolean };

function Login() {
  const client = useQueryClient();
  const signIn = useMutation({ mutationFn: (input: { email: string; password: string }) =>
    request("/api/auth/sign-in/email", "POST", input), onSuccess: () => client.invalidateQueries({ queryKey: ["me"] }) });
  return <Card className="auth" title="登录企业工作台">
    <Form layout="vertical" onFinish={(value) => signIn.mutate(value)}>
      <Form.Item name="email" label="邮箱" rules={[{ required: true, type: "email" }]}><Input autoComplete="username" /></Form.Item>
      <Form.Item name="password" label="密码" rules={[{ required: true }]}><Input.Password autoComplete="current-password" /></Form.Item>
      {signIn.error && <Alert type="error" title={signIn.error.message} />}
      <Button type="primary" htmlType="submit" loading={signIn.isPending} block>登录</Button>
    </Form>
  </Card>;
}

function Invitation() {
  const [token] = useState(() => location.hash.slice(1));
  const [accepted, setAccepted] = useState(false);
  const actor = useQuery({ queryKey: ["me"], queryFn: () => request<Actor>("/api/me"), retry: false });
  const invite = useMutation({ mutationFn: (input: { name?: string; password?: string }) =>
    request("/api/invitations/accept", "POST", { token, ...input }),
    onSuccess: () => { history.replaceState(null, "", "/invite"); setAccepted(true); } });
  return <Card className="auth" title="接受组织邀请">
    {accepted ? <Alert type="success" title="已加入组织" action={<Button href="/">进入平台</Button>}/> :
      !token ? <Alert type="warning" title="邀请链接无效"/> : <Form layout="vertical" onFinish={(values) => invite.mutate(values)}>
        {actor.data ? <Typography.Paragraph>使用当前账号 {actor.data.email} 加入。</Typography.Paragraph> : <>
          <Form.Item name="name" label="姓名" rules={[{ required: true }]}><Input/></Form.Item>
          <Form.Item name="password" label="设置密码" rules={[{ required: true, min: 8 }]}><Input.Password autoComplete="new-password"/></Form.Item>
        </>}
        {invite.error && <Alert type="error" title={invite.error.message}/>}
        <Button type="primary" htmlType="submit" loading={invite.isPending} block>接受邀请</Button>
        {!actor.data && <Typography.Paragraph>已有账号时，请在另一个标签页登录后刷新此页。</Typography.Paragraph>}
      </Form>}
  </Card>;
}

function Workbench({ organizationId, automatic }: { organizationId: string; automatic: boolean }) {
  const base = `/api/organizations/${organizationId}/sandboxes`;
  const [attempted, setAttempted] = useState<Set<string>>(new Set());
  const [issue, setIssue] = useState<string>();
  const [retries, setRetries] = useState(0);
  const [waiting, setWaiting] = useState(false);
  const workspace = useQuery({
    queryKey: ["mine", organizationId],
    queryFn: () => request<{ id: string; state: string } | null>(base + "/mine"),
    refetchInterval: (query) => query.state.data?.state === "starting" ? 2500 : false,
  });
  const command = useMutation({
    mutationFn: (id: string) => request(base + "/" + id + "/start", "POST"),
    onSuccess: () => workspace.refetch(), onError: (error) => setIssue(error.message),
  });
  const connect = useMutation({
    mutationFn: (id: string) => request<{ url: string }>(base + "/" + id + "/connect", "POST"),
    onSuccess: ({ url }) => location.assign(url),
    onError: (error) => {
      if (automatic && error instanceof ApiError && error.status === 425 && retries < 15) setWaiting(true);
      else setIssue(error.message);
    },
  });
  const item = workspace.data;
  useEffect(() => {
    if (!waiting || !item) return;
    const timer = setTimeout(() => {
      setWaiting(false);
      setRetries((value) => value + 1);
      setAttempted((previous) => new Set([...previous].filter((key) => key !== item.id + ":ready")));
    }, 2000);
    return () => clearTimeout(timer);
  }, [waiting, item]);
  useEffect(() => {
    if (!automatic || !item) return;
    const operation = item.id + ":" + item.state;
    if (attempted.has(operation)) return;
    if (["assigned", "expired"].includes(item.state)) command.mutate(item.id);
    else if (item.state === "ready") connect.mutate(item.id);
    else return;
    setAttempted((previous) => new Set([...previous, operation]));
  }, [item, automatic, attempted, command, connect]);
  return <Card title="我的工作台" className="workbench">
    <Space orientation="vertical">
      {(issue || workspace.error) && <Alert type="error" title={issue || workspace.error?.message}/>}
      {workspace.isPending || command.isPending || connect.isPending || waiting ? <Spin/> :
        !item ? <Alert type="info" title="管理员尚未为你分配工作台"/> :
          item.state === "ready" ? <Button type="primary" onClick={() => { setIssue(undefined); connect.mutate(item.id); }}>进入 DSH 工作台</Button> :
            item.state === "starting" ? <Alert type="info" title="正在准备工作台"/> :
              item.state === "stopping" ? <Alert type="info" title="工作台正在停止"/> :
                <Button onClick={() => command.mutate(item.id)}>{item.state === "failed" ? "重试启动" : "启动工作台"}</Button>}
    </Space>
  </Card>;
}

function Console({ page }: { page: Page }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const actor = useQuery({ queryKey: ["me"], queryFn: () => request<Actor>("/api/me"), retry: false });
  const organizations = useQuery({ queryKey: ["organizations"], queryFn: () => request<Organization[]>("/api/organizations"), enabled: !!actor.data });
  const [selection, setSelection] = useState(() => sessionStorage.getItem("mothership-organization"));
  const org = organizations.data?.find((item) => item.id === selection) ??
    (organizations.data?.length === 1 ? organizations.data[0] : undefined);
  const admin = actor.data?.platformAdmin || org?.role === "admin";
  const current = actor.data?.platformAdmin && page === "/" && !org ? "/organizations" : page;
  const signOut = async () => {
    await request("/api/auth/sign-out", "POST", {});
    client.clear();
    location.assign("/");
  };
  if (actor.isPending) return <Spin fullscreen/>;
  if (!actor.data) return <Login/>;
  const selector = <Select aria-label="选择组织" placeholder="选择组织" value={org?.id} style={{ minWidth: 180 }}
    options={organizations.data?.map((item) => ({ value: item.id, label: item.name }))}
    onChange={(value) => { setSelection(value); sessionStorage.setItem("mothership-organization", value); }}/>;
  if (!admin) return <main className="member">
    <Space wrap>{selector}<Button onClick={() => void signOut()}>退出</Button></Space>
    {organizations.error && <Alert type="error" title={organizations.error.message}/>}
    {org ? <Workbench key={org.id} organizationId={org.id} automatic/> :
      <Alert type="info" title={organizations.data?.length ? "请选择组织" : "当前没有可访问的组织"}/>}
  </main>;
  return <Layout className="shell">
    <Layout.Sider width={218} breakpoint="lg" collapsedWidth={0}>
      <div className="brand">Mothership</div>
      <Menu theme="dark" mode="inline" selectedKeys={[current]} onClick={({ key }) => void navigate({ to: key as Page })}
        items={[
          { type: "group", label: "组织与访问", children: ["/organizations", "/members", "/"].map((key) => ({ key, label: labels[key as Page] })) },
          { type: "group", label: "企业资源", children: ["/models", "/skills", "/mcp", "/agents"].map((key) => ({ key, label: labels[key as Page] })) },
        ]}/>
    </Layout.Sider>
    <Layout>
      <Layout.Header className="header"><Space wrap>{selector}<Typography.Text>{actor.data.email}</Typography.Text>
        <Button onClick={() => void navigate({ to: "/workbench" })}>我的工作台</Button>
        <Button onClick={() => void signOut()}>退出</Button></Space></Layout.Header>
      <Layout.Content className="content">
        {organizations.error && <Alert type="error" title={organizations.error.message}/>}
        {current === "/organizations" ? <OrganizationsPage api={request} organizations={
          actor.data.platformAdmin ? organizations.data ?? [] : org ? [org] : []} platformAdmin={actor.data.platformAdmin}/> :
          !org ? <Alert type="info" title="请先选择组织"/> :
            !org.active && current !== "/members" ? <Alert type="warning" title="当前组织已停用"/> :
              current === "/members" ? <MembersPage key={org.id} api={request} organizationId={org.id}/> :
                current === "/" ? <SandboxesPage key={org.id} api={request} organizationId={org.id}/> :
                  current === "/workbench" ? <Workbench key={org.id} organizationId={org.id} automatic={false}/> :
                    current === "/models" ? <ModelsPage key={org.id} api={request} organizationId={org.id} platformAdmin={actor.data.platformAdmin}/> :
                    current === "/skills" ? <SkillsPage key={org.id} api={request} organizationId={org.id}/> :
                    current === "/mcp" ? <McpPage key={org.id} api={request} organizationId={org.id}/> :
                    <AgentsPage key={org.id} api={request} organizationId={org.id}/>}
      </Layout.Content>
    </Layout>
  </Layout>;
}

const rootRoute = createRootRoute({ component: Outlet });
const inviteRoute = createRoute({ getParentRoute: () => rootRoute, path: "/invite", component: Invitation });
const pages = (Object.keys(labels) as Page[]).map((path) => createRoute({
  getParentRoute: () => rootRoute, path, component: function PageView() {
    const pathname = useRouterState({ select: (state) => state.location.pathname });
    return <Console page={(pathname in labels ? pathname : "/") as Page}/>;
  },
}));
const router = createRouter({ routeTree: rootRoute.addChildren([inviteRoute, ...pages]) });
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
createRoot(document.getElementById("root")!).render(
  <ConfigProvider locale={zhCN} theme={{ token: { colorPrimary: "#2447ba", borderRadius: 8 } }}>
    <QueryClientProvider client={client}><RouterProvider router={router}/></QueryClientProvider>
  </ConfigProvider>,
);
