import { AgentsPage } from "@mothership/agents/web";
import { McpPage } from "@mothership/mcp/web";
import { SkillsPage } from "@mothership/skills/web";
import { ModelsPage } from "@mothership/models/web";
import { createRoot } from "react-dom/client";
import { Alert, Button, Card, Drawer, Dropdown, Form, Input, Layout, Menu, Select, Space, Spin, Typography } from "antd";
import { ThemeProvider, Brand, ApartmentOutlined, TeamOutlined, CloudServerOutlined, ApiOutlined, ReadOutlined,
  LinkOutlined, RobotOutlined, ArrowUpOutlined, LogoutOutlined, MenuOutlined, UserOutlined, SettingOutlined, LockOutlined } from "@mothership/ui";
import zhCN from "antd/locale/zh_CN";
import { createRootRoute, createRoute, createRouter, Outlet, RouterProvider, useNavigate, useRouterState } from "@tanstack/react-router";
import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ChangePasswordModal, LoginPage, MembersPage, OrganizationsPage, type Organization } from "@mothership/identity/web";
import { SandboxesPage } from "@mothership/sandboxes/web";
import { ApiError, request } from "./api";
import "./style.css";

const labels = {
  "/": "成员沙盒", "/organizations": "组织管理", "/members": "成员管理", "/models": "模型网关",
  "/skills": "Skill", "/mcp": "MCP", "/agents": "定制 Agent", "/workbench": "我的工作台",
} as const;
const descriptions: Record<keyof typeof labels, string> = {
  "/": "为每位成员准备独立的 Agent 工作空间。", "/organizations": "管理团队组织与访问权限。",
  "/members": "邀请团队成员，共享企业能力。", "/models": "统一分配与发布团队使用的模型。",
  "/skills": "沉淀团队知识，让经验成为可复用的能力。", "/mcp": "连接企业工具与服务。",
  "/agents": "组合模型、知识与工具，构建团队专属助手。", "/workbench": "连接你的专属 Agent 工作空间。",
};
const icons = { "/organizations": <ApartmentOutlined/>, "/members": <TeamOutlined/>, "/": <CloudServerOutlined/>,
  "/models": <ApiOutlined/>, "/skills": <ReadOutlined/>, "/mcp": <LinkOutlined/>, "/agents": <RobotOutlined/>, "/workbench": <ArrowUpOutlined/> };
type Page = keyof typeof labels;
type Actor = { userId: string; email: string; platformAdmin: boolean };

function Login() {
  const client = useQueryClient();
  return <LoginPage api={request} onSignedIn={() => client.invalidateQueries({ queryKey: ["me"] })}/>;
}

function Invitation() {
  const [token] = useState(() => location.hash.slice(1));
  const [accepted, setAccepted] = useState(false);
  const actor = useQuery({ queryKey: ["me"], queryFn: () => request<Actor>("/api/me"), retry: false });
  const invite = useMutation({ mutationFn: (input: { name?: string; password?: string }) =>
    request("/api/invitations/accept", "POST", { token, ...input }),
    onSuccess: () => { history.replaceState(null, "", "/invite"); setAccepted(true); } });
  return <main className="auth-page"><header className="auth-brand"><Brand/></header><Card className="auth" title="接受组织邀请">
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
  </Card></main>;
}

/** Keeps workspace launch explicit, optionally completing a member's handoff after startup. */
function Workbench({ organizationId, enterAfterStart = false }: { organizationId: string; enterAfterStart?: boolean }) {
  const base = `/api/organizations/${organizationId}/sandboxes`;
  const [automatic, setAutomatic] = useState(false);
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
    onSuccess: () => workspace.refetch(), onError: (error) => { setAutomatic(false); setIssue(error.message); },
  });
  const connect = useMutation({
    mutationFn: (id: string) => request<{ url: string }>(base + "/" + id + "/connect", "POST"),
    onError: (error) => {
      if (automatic && error instanceof ApiError && error.status === 425 && retries < 15) setWaiting(true);
      else { setAutomatic(false); setIssue(error.message); }
    },
  });
  // Per-call callbacks are discarded when switching organizations unmounts this workbench.
  const handoff = { onSuccess: ({ url }: { url: string }) => location.assign(url) };
  const item = workspace.data;
  /** Records the member's explicit request before starting or waiting for their workspace. */
  const enter = () => {
    setIssue(undefined);
    setRetries(0);
    setAttempted(new Set());
    setAutomatic(true);
    if (item && !["ready", "starting"].includes(item.state)) command.mutate(item.id);
  };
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
    if (!automatic || !item || command.isPending) return;
    if (["failed", "stopped", "expired"].includes(item.state)) { setAutomatic(false); return; }
    if (item.state !== "ready") return;
    const operation = item.id + ":" + item.state;
    if (attempted.has(operation)) return;
    connect.mutate(item.id, handoff);
    setAttempted((previous) => new Set([...previous, operation]));
  }, [item, automatic, attempted, command, connect]);
  return <Card title="我的工作台" className="workbench">
    <Space orientation="vertical">
      {(issue || workspace.error) && <Alert type="error" title={issue || workspace.error?.message}/>}
      {workspace.isPending || command.isPending || connect.isPending || waiting ? <Spin/> :
        !item ? <Alert type="info" title="管理员尚未为你分配工作台"/> :
          item.state === "ready" ? <Button type="primary" onClick={enterAfterStart ? enter : () => { setIssue(undefined); connect.mutate(item.id, handoff); }}>进入 DSH 工作台</Button> :
            item.state === "starting" ? <><Alert type="info" title="正在准备工作台"/>
              {enterAfterStart && !automatic && <Button type="primary" onClick={enter}>进入 DSH 工作台</Button>}</> :
              item.state === "stopping" ? <Alert type="info" title="工作台正在停止"/> :
                <Button type={enterAfterStart ? "primary" : "default"} onClick={enterAfterStart ? enter : () => command.mutate(item.id)}>
                  {item.state === "failed" ? "重试启动" : enterAfterStart ? "进入 DSH 工作台" : "启动工作台"}</Button>}
    </Space>
  </Card>;
}

/** Shares one console layout while showing role-specific navigation and content. */
function Console({ page }: { page: Page }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const actor = useQuery({ queryKey: ["me"], queryFn: () => request<Actor>("/api/me"), retry: false });
  const organizations = useQuery({ queryKey: ["organizations"], queryFn: () => request<Organization[]>("/api/organizations"), enabled: !!actor.data });
  const [selection, setSelection] = useState(() => sessionStorage.getItem("mothership-organization"));
  const [menuOpen, setMenuOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const org = organizations.data?.find((item) => item.id === selection) ??
    (organizations.data?.length === 1 ? organizations.data[0] : undefined);
  const admin = actor.data?.platformAdmin || org?.role === "admin";
  const current = !admin ? "/workbench" : actor.data?.platformAdmin && page === "/" && !org ? "/organizations" : page;
  const signOut = async () => {
    await request("/api/auth/sign-out", "POST", {});
    client.clear();
    location.assign("/");
  };
  if (actor.isPending) return <Spin fullscreen/>;
  if (!actor.data) return <Login/>;
  const selector = <Select className="organization-selector" aria-label="选择组织" placeholder="选择组织" value={org?.id}
    options={organizations.data?.map((item) => ({ value: item.id, label: item.name }))}
    onChange={(value) => { setSelection(value); sessionStorage.setItem("mothership-organization", value); }}/>;
  const navigation = admin ? <Menu theme="dark" mode="inline" selectedKeys={[current]} onClick={({ key }) => {
    setMenuOpen(false); void navigate({ to: key as Page });
  }} items={[
    { type: "group", label: "组织与访问", children: (["/organizations", "/members", "/"] as const).map((key) => ({ key, label: labels[key], icon: icons[key] })) },
    { type: "group", label: "企业资源", children: (["/models", "/skills", "/mcp", "/agents"] as const).map((key) => ({ key, label: labels[key], icon: icons[key] })) },
  ]}/> : null;
  const sidebar = <><div className="sidebar-brand"><Brand/><span>企业 Agent 平台</span></div>
    {admin && <nav aria-label="主导航">{navigation}</nav>}<div className="sidebar-note"><span className="sidebar-note-dot"/>共享能力 · 专属空间</div></>;
  return <Layout className="shell">
    <Layout.Sider className="shell-sidebar" width={240}>
      {sidebar}
    </Layout.Sider>
    <Drawer rootClassName="mobile-navigation" title={<Brand/>} placement="left" open={menuOpen} onClose={() => setMenuOpen(false)} size={268}>
      {admin && <nav aria-label="手机导航">{navigation}</nav>}<div className="sidebar-note">共享能力 · 专属空间</div>
    </Drawer>
    <Layout className="shell-main">
      <Layout.Header className="header"><div className="header-context"><Button className="mobile-menu-toggle" type="text" icon={<MenuOutlined/>}
        aria-label="打开导航" onClick={() => setMenuOpen(true)}/><span className="header-breadcrumb">{admin ? "管理控制台" : "个人控制台"}<span>/</span><strong>{labels[current]}</strong></span></div>
        <div className="header-actions">{selector}<Button className="workbench-link" icon={<ArrowUpOutlined/>} onClick={() => void navigate({ to: "/workbench" })}>我的工作台</Button>
          <span className="header-account"><UserOutlined/><span title={actor.data.email}>{actor.data.email}</span></span>
          <Dropdown trigger={["click"]} placement="bottomRight" menu={{ items: [
            { key: "password", label: "修改密码", icon: <LockOutlined/> },
            { key: "sign-out", label: "退出登录", icon: <LogoutOutlined/> },
          ], onClick: ({ key }) => { if (key === "password") setPasswordOpen(true); else if (key === "sign-out") void signOut(); } }}>
            <Button type="text" icon={<SettingOutlined/>} aria-label="账号设置"/>
          </Dropdown></div>
      </Layout.Header>
      {passwordOpen && <ChangePasswordModal api={request} onClose={() => setPasswordOpen(false)}/>}
      <div className="shell-intro"><span className="shell-eyebrow">{org?.name ?? "团队与组织"}</span><p>{descriptions[current]}</p></div>
      <Layout.Content className="content">
        {organizations.error && <Alert type="error" title={organizations.error.message}/>}
        {!admin ? org ? <Workbench key={org.id} organizationId={org.id} enterAfterStart/> :
          <Alert type="info" title={organizations.data?.length ? "请选择组织" : "当前没有可访问的组织"}/> :
          current === "/organizations" ? <OrganizationsPage api={request} organizations={
          actor.data.platformAdmin ? organizations.data ?? [] : org ? [org] : []} platformAdmin={actor.data.platformAdmin}/> :
          !org ? <Alert type="info" title="请先选择组织"/> :
            !org.active && current !== "/members" ? <Alert type="warning" title="当前组织已停用"/> :
              current === "/members" ? <MembersPage key={org.id} api={request} organizationId={org.id}/> :
                current === "/" ? <SandboxesPage key={org.id} api={request} organizationId={org.id}/> :
                  current === "/workbench" ? <Workbench key={org.id} organizationId={org.id}/> :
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
  <ThemeProvider locale={zhCN}>
    <QueryClientProvider client={client}><RouterProvider router={router}/></QueryClientProvider>
  </ThemeProvider>,
);
