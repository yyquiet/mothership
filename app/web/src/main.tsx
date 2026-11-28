import { AgentsPage } from "@mothership/agents/web";
import { McpPage } from "@mothership/mcp/web";
import { SkillsPage } from "@mothership/skills/web";
import { ModelsPage, MyModelUsagePage } from "@mothership/models/web";
import { createRoot } from "react-dom/client";
import { Alert, Button, Drawer, Dropdown, Layout, Menu, Select, Spin } from "antd";
import { ThemeProvider, Brand, ApartmentOutlined, TeamOutlined, CloudServerOutlined, ApiOutlined, ReadOutlined,
  LinkOutlined, RobotOutlined, ArrowUpOutlined, LogoutOutlined, MenuOutlined, UserOutlined, SettingOutlined, LockOutlined } from "@mothership/ui";
import zhCN from "antd/locale/zh_CN";
import { createRootRoute, createRoute, createRouter, Outlet, RouterProvider, useNavigate, useRouterState } from "@tanstack/react-router";
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ChangeNameDrawer, ChangePasswordDrawer, InvitationPage, LoginPage, MembersPage, OrganizationsPage, UserManagementPage, type Organization } from "@mothership/identity/web";
import { SandboxesPage, RuntimePage, workspaceStatus, type Workspace } from "@mothership/sandboxes/web";
import { Workbench } from "./workbench";
import { request } from "./api";
import "./style.css";

const labels = {
  "/users": "用户管理",
  "/runtime": "工作台资源", "/sandbox-resources": "沙盒资源", "/": "成员工作台", "/organizations": "组织管理", "/members": "成员管理", "/models": "模型网关",
  "/skills": "Skill", "/mcp": "MCP", "/agents": "定制 Agent", "/workbench": "我的工作台", "/model-usage": "我的用量",
} as const;
const descriptions: Record<keyof typeof labels, string> = {
  "/runtime": "管理成员工作台的资源池、节点与实例。", "/sandbox-resources": "管理 Agent 执行工具所用的独立沙盒资源。", "/users": "了解每个账号，以及他们所属的组织。",
  "/": "为每位成员准备独立的 Agent 工作空间。", "/organizations": "管理团队组织与访问权限。",
  "/members": "邀请团队成员，共享企业能力。", "/models": "统一接入企业模型、配置个人额度与查看平台用量。",
  "/skills": "沉淀团队知识，让经验成为可复用的能力。", "/mcp": "连接企业工具与服务。",
  "/agents": "组合指令、Skill 与 MCP，使用工作台当前模型运行专属助手。", "/workbench": "连接你的专属 Agent 工作空间。",
  "/model-usage": "查看你的企业模型额度与跨组织用量。",
};
const icons = { "/sandbox-resources": <CloudServerOutlined/>, "/runtime": <CloudServerOutlined/>, "/users": <TeamOutlined/>, "/organizations": <ApartmentOutlined/>, "/members": <TeamOutlined/>, "/": <CloudServerOutlined/>,
  "/models": <ApiOutlined/>, "/skills": <ReadOutlined/>, "/mcp": <LinkOutlined/>, "/agents": <RobotOutlined/>, "/workbench": <ArrowUpOutlined/>, "/model-usage": <UserOutlined/> };
type Page = keyof typeof labels;
type Actor = { userId: string; email: string; name: string; platformAdmin: boolean };

function Login() {
  const client = useQueryClient();
  return <LoginPage api={request} onSignedIn={() => client.invalidateQueries({ queryKey: ["me"] })}/>;
}

function Invitation() {
  return <InvitationPage api={request}/>;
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
  const [nameOpen, setNameOpen] = useState(false);
  const org = organizations.data?.find((item) => item.id === selection) ??
    (organizations.data?.length === 1 ? organizations.data[0] : undefined);
  const admin = actor.data?.platformAdmin || org?.role === "admin";
  const systemResourcePage = page === "/skills" || page === "/mcp" || page === "/agents";
  const platformPage = page === "/users" || page === "/runtime" || page === "/sandbox-resources" || page === "/models" || systemResourcePage;
  const personalUsage = page === "/model-usage";
  const current = platformPage || personalUsage ? page : !admin ? "/workbench" : actor.data?.platformAdmin && page === "/" && !org ? "/organizations" : page;
  const memberWorkspaces = useQuery({ queryKey: ["sandboxes",org?.id], enabled: !!org && !!admin && current === "/members",
    queryFn: () => request<Workspace[]>("/api/organizations/" + org!.id + "/sandboxes"), refetchInterval: current === "/members" ? 10000 : false });
  const signOut = async () => {
    await request("/api/auth/sign-out", "POST", {});
    client.clear();
    location.assign("/");
  };
  if (actor.isPending) return <Spin fullscreen/>;
  if (!actor.data) return <Login/>;
  const selector = platformPage ? <span className="header-scope"><ApartmentOutlined/>平台范围 · 全部组织</span> :
    personalUsage ? <span className="header-scope"><UserOutlined/>个人范围 · 本人</span> :
    <Select className="organization-selector" aria-label="选择组织" placeholder="选择组织" value={org?.id}
    options={organizations.data?.map((item) => ({ value: item.id, label: item.name }))}
    onChange={(value) => { setSelection(value); sessionStorage.setItem("mothership-organization", value); }}/>;
  const navigation = <Menu theme="dark" mode="inline" selectedKeys={[current]} onClick={({ key }) => {
    setMenuOpen(false); void navigate({ to: key as Page });
  }} items={[
    ...(actor.data.platformAdmin ? [
      { type: "group" as const, label: "系统管理", children: (["/users", "/runtime", "/sandbox-resources"] as const).map(key => ({ key, label: labels[key], icon: icons[key] })) },
      { type: "group" as const, label: "系统资源", children: (["/models", "/skills", "/mcp", "/agents"] as const).map(key => ({ key, label: labels[key], icon: icons[key] })) },
    ] : []),
    ...(admin ? [
      { type: "group" as const, label: "组织与访问", children: (["/organizations", "/members", "/"] as const).map((key) => ({ key, label: labels[key], icon: icons[key] })) },
    ] : []),
    { type: "group", label: "个人", children: (["/workbench", "/model-usage"] as const).map((key) => ({ key, label: labels[key], icon: icons[key] })) },
  ]}/>;
  const sidebar = <><div className="sidebar-brand"><Brand/><span>企业 Agent 平台</span></div>
    <nav aria-label="主导航">{navigation}</nav><div className="sidebar-note"><span className="sidebar-note-dot"/>共享能力 · 专属空间</div></>;
  return <Layout className="shell">
    <Layout.Sider className="shell-sidebar" width={240}>
      {sidebar}
    </Layout.Sider>
    <Drawer rootClassName="mobile-navigation" title={<Brand/>} placement="left" open={menuOpen} onClose={() => setMenuOpen(false)} size={268}>
      <nav aria-label="手机导航">{navigation}</nav><div className="sidebar-note">共享能力 · 专属空间</div>
    </Drawer>
    <Layout className="shell-main">
      <Layout.Header className="header"><div className="header-context"><Button className="mobile-menu-toggle" type="text" icon={<MenuOutlined/>}
        aria-label="打开导航" onClick={() => setMenuOpen(true)}/><span className="header-breadcrumb">{admin && !personalUsage ? "管理控制台" : "个人控制台"}<span>/</span><strong>{labels[current]}</strong></span></div>
        <div className="header-actions">{selector}<Button className="workbench-link" icon={<ArrowUpOutlined/>} onClick={() => void navigate({ to: "/workbench" })}>我的工作台</Button>
          <span className="header-account"><UserOutlined/><span title={`${actor.data.name} (${actor.data.email})`}>{actor.data.name || actor.data.email}</span></span>
          <Dropdown trigger={["click"]} placement="bottomRight" menu={{ items: [
            { key: "name", label: "修改姓名", icon: <UserOutlined/> },
            { key: "password", label: "修改密码", icon: <LockOutlined/> },
            { key: "sign-out", label: "退出登录", icon: <LogoutOutlined/> },
          ], onClick: ({ key }) => {
            if (key === "name") setNameOpen(true);
            else if (key === "password") setPasswordOpen(true);
            else if (key === "sign-out") void signOut();
          } }}>
            <Button type="text" icon={<SettingOutlined/>} aria-label="账号设置"/>
          </Dropdown></div>
      </Layout.Header>
      {passwordOpen && <ChangePasswordDrawer api={request} onClose={() => setPasswordOpen(false)}/>}
      {nameOpen && <ChangeNameDrawer api={request} name={actor.data.name} onClose={() => setNameOpen(false)}/>}
      <div className="shell-intro"><span className="shell-eyebrow">{platformPage ? "平台范围" : personalUsage ? "个人范围" : org?.name ?? "团队与组织"}</span><p>{descriptions[current]}</p></div>
      <Layout.Content className="content">
        {current !== "/models" && !personalUsage && organizations.error && <Alert type="error" title={organizations.error.message}/>}
        {personalUsage ? <MyModelUsagePage api={request}/> :
          systemResourcePage ? actor.data.platformAdmin ? current === "/skills" ? <SkillsPage api={request}/> :
            current === "/mcp" ? <McpPage api={request}/> : <AgentsPage api={request}/> : <Alert type="error" title="此页面仅限系统管理员访问"/> :
          current === "/models" ? actor.data.platformAdmin ? <ModelsPage api={request}/> : <Alert type="error" title="此页面仅限系统管理员访问"/> :
          current === "/runtime" || current === "/sandbox-resources" ? actor.data.platformAdmin ? <RuntimePage api={request} kind={current === "/runtime" ? "workspace" : "tool"}/> : <Alert type="error" title="此页面仅限系统管理员访问"/> :
          current === "/users" ? actor.data.platformAdmin ? <UserManagementPage api={request} organizations={organizations.data ?? []}/> :
          <Alert type="error" title="此页面仅限系统管理员访问" description="组织管理员可在成员管理中管理本组织成员。"/> :
          !admin ? organizations.isPending ? <Spin aria-label="正在加载组织"/> : org ? <Workbench key={org.id} organizationId={org.id} enterAfterStart/> :
          <Alert type="info" title={organizations.data?.length ? "请选择组织" : "暂未加入组织"}
            description={organizations.data?.length ? "请选择一个组织，进入你的工作台。" : "账号已可使用。联系组织管理员获取加入邀请后，即可使用工作台；姓名和密码可在右上角账号设置中修改。"}/> :
          current === "/organizations" ? <OrganizationsPage api={request} organizations={
          actor.data.platformAdmin ? organizations.data ?? [] : org ? [org] : []} platformAdmin={actor.data.platformAdmin}/> :
          !org ? <Alert type="info" title="请先选择组织"/> :
            !org.active && current !== "/members" ? <Alert type="warning" title="当前组织已停用"/> :
              current === "/members" ? <MembersPage key={org.id} api={request} organizationId={org.id} workspaces={memberWorkspaces.isSuccess ? memberWorkspaces.data.map(w => ({ memberId: w.memberId, status: workspaceStatus(w), persistent: w.persistent })) : undefined}/> :
                current === "/" ? <SandboxesPage key={org.id} api={request} organizationId={org.id}/> :
                  <Workbench key={org.id} organizationId={org.id}/>}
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
