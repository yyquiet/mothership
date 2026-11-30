import { AgentsPage } from "@mothership/agents/web";
import { McpPage } from "@mothership/mcp/web";
import { SkillsPage } from "@mothership/skills/web";
import { ModelsPage, MyModelUsagePage } from "@mothership/models/web";
import { Alert, App, Button, Drawer, Dropdown, Layout, Spin } from "antd";
import { Brand, ApartmentOutlined, LogoutOutlined, MenuOutlined, UserOutlined, SettingOutlined, LockOutlined,
  MenuFoldOutlined, MenuUnfoldOutlined, usePageLeaveGuard } from "@mothership/ui";
import { useBlocker, useNavigate } from "@tanstack/react-router";
import { QueryClientProvider, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChangeNameDrawer, ChangePasswordDrawer, LoginPage, MembersPage, OrganizationsPage, UserManagementPage,
  type Organization } from "@mothership/identity/web";
import { SandboxesPage, RuntimePage, workspaceStatus, type Workspace } from "@mothership/sandboxes/web";
import { Workbench } from "./workbench";
import { ApiError, request } from "./api";
import { createAccountQueryClient } from "./account-query-client";
import { prepareOrganizationSelection } from "./organization-selection";
import { canManage, modeDestination, pageDescriptions, pageLabels, pageMode, pageScope, readNavigationPreferences,
  rememberConsolePage, resolveConsolePage, restoreNavigationPreferences, saveNavigationPreferences,
  type ConsoleMode, type NavigationPreferences, type Page } from "./console-navigation";
import { ConsoleSidebar } from "./console-sidebar";
import { OrganizationSwitcher } from "./organization-switcher";

type Actor = { userId: string; email: string; name: string; platformAdmin: boolean };

function Login() {
  const client = useQueryClient();
  return <LoginPage api={request} onSignedIn={() => client.invalidateQueries({ queryKey: ["me"] })}/>;
}

function initialPreferences(userId: string) {
  try {
    return readNavigationPreferences(localStorage, userId);
  } catch { return restoreNavigationPreferences(null); }
}

/** Authenticates before loading account-scoped layout preferences. */
export function Console({ page }: { page: Page }) {
  const actor = useQuery({ queryKey: ["me"], queryFn: () => request<Actor>("/api/me"), retry: false });
  if (actor.isPending) return <Spin fullscreen/>;
  if (!actor.data || actor.error instanceof ApiError && actor.error.status === 401) return <Login/>;
  return <AccountConsole key={actor.data.userId} actor={actor.data} page={page}/>;
}

/** Disposes all business data when the authenticated identity changes, while retaining its own route state. */
function AccountConsole({ actor, page }: { actor: Actor; page: Page }) {
  const authentication = useQueryClient();
  const [client] = useState(() => createAccountQueryClient(authentication));
  useEffect(() => {
    document.title = `Mothership(${actor.name || actor.email})`;
    return () => { document.title = "Mothership"; };
  }, [actor.name, actor.email]);
  useEffect(() => () => { void client.cancelQueries(); client.clear(); }, [client]);
  return <QueryClientProvider client={client}><ConsoleLayout actor={actor} page={page} authentication={authentication}/></QueryClientProvider>;
}

/** Shares context and navigation while business pages stay assembled by their feature packages. */
function ConsoleLayout({ actor, page, authentication }: { actor: Actor; page: Page; authentication: QueryClient }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const { message } = App.useApp();
  const { requestLeave } = usePageLeaveGuard();
  const [preferences, setPreferences] = useState(() => initialPreferences(actor.userId));
  const organizations = useQuery({ queryKey: ["organizations"], queryFn: ({ signal }) => request<Organization[]>("/api/organizations", "GET", undefined, signal) });
  const [menuOpen, setMenuOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [nameOpen, setNameOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [mobile, setMobile] = useState(() => matchMedia("(max-width: 1000px)").matches);
  const mounted = useRef(true), switchLock = useRef(false);
  const context = useRef({ page, generation: 0 });
  if (context.current.page !== page) context.current = { page, generation: context.current.generation + 1 };
  const org = organizations.data?.find(item => item.id === preferences.organizationId)
    ?? (organizations.data?.length === 1 ? organizations.data[0] : undefined);
  const access = { platformAdmin: actor.platformAdmin, organizationRole: org?.role };
  const admin = canManage(access);
  const resolved = resolveConsolePage(page, access);
  const current = resolved;
  const scope = pageScope(current, access), mode = pageMode(current);
  const systemResourcePage = current === "/skills" || current === "/mcp" || current === "/agents";
  const memberWorkspaces = useQuery({ queryKey: ["sandboxes", org?.id], enabled: !!org && admin && current === "/members",
    queryFn: () => request<Workspace[]>("/api/organizations/" + org!.id + "/sandboxes"), refetchInterval: current === "/members" ? 10000 : false });
  const updatePreferences = useCallback((update: (previous: NavigationPreferences) => NavigationPreferences) => {
    setPreferences(previous => {
      const next = update(previous);
      try { saveNavigationPreferences(localStorage, actor.userId, next); } catch { /* Storage may be unavailable. */ }
      return next;
    });
  }, [actor.userId]);

  useBlocker({ shouldBlockFn: async () => !(await requestLeave()), enableBeforeUnload: false });
  useEffect(() => {
    setNameOpen(false); setPasswordOpen(false);
  }, [page]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    const media = matchMedia("(max-width: 1000px)");
    const change = () => { setMobile(media.matches); if (!media.matches) setMenuOpen(false); };
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  useEffect(() => {
    if (organizations.isPending) return;
    if (page !== current) {
      if (resolved !== page) void message.info("当前组织没有此页面的管理权限，已进入工作区。");
      // A revoked permission cannot leave a forbidden route active behind a discard prompt.
      void navigate({ to: current, replace: true, ignoreBlocker: true });
      return;
    }
    updatePreferences(previous => rememberConsolePage(previous, current));
    setMenuOpen(false);
  }, [page, current, organizations.isPending, resolved, message, navigate, updatePreferences]);

  function goTo(target: Page) {
    if (target === current) { setMenuOpen(false); return; }
    void navigate({ to: target });
  }
  function changeMode(next: ConsoleMode) { goTo(modeDestination(next, preferences, access)); }
  function toggleSidebar() {
    if (mobile) setMenuOpen(value => !value);
    else updatePreferences(previous => ({ ...previous, sidebarHidden: !previous.sidebarHidden }));
  }
  async function changeOrganization(id: string) {
    if (id === org?.id || switchLock.current) return;
    switchLock.current = true;
    setSwitching(true);
    const generation = context.current.generation;
    const isCurrent = () => mounted.current && context.current.generation === generation;
    try {
      const selection = await prepareOrganizationSelection(client, id, () => request<Organization[]>("/api/organizations"),
        () => isCurrent() ? requestLeave() : Promise.resolve(false), isCurrent);
      if (!selection || !isCurrent()) return;
      const { target } = selection;
      const next = resolveConsolePage(current, { platformAdmin: actor.platformAdmin, organizationRole: target.role });
      setPasswordOpen(false); setNameOpen(false); setMenuOpen(false);
      updatePreferences(previous => ({ ...previous, organizationId: id }));
      if (next !== current) {
        // This organization transition already obtained permission to discard the previous context.
        void navigate({ to: next, replace: true, ignoreBlocker: true });
      }
    } catch (error) {
      if (isCurrent()) void message.error(`切换组织失败，当前组织与输入已保留。${error instanceof Error ? error.message : "请重试。"}`);
    } finally {
      switchLock.current = false;
      if (mounted.current) setSwitching(false);
    }
  }
  async function signOut() {
    if (signingOut || !await requestLeave()) return;
    setSigningOut(true);
    try {
      await request("/api/auth/sign-out", "POST", {});
      client.clear();
      authentication.clear();
      location.assign("/");
    } catch (error) {
      setSigningOut(false);
      void message.error(error instanceof Error ? error.message : "退出失败，请重试。");
    }
  }
  async function accountApi<T>(path: string, method = "GET", value?: unknown): Promise<T> {
    const result = await request<T>(path, method, value);
    if (path === "/api/me" && method === "PATCH") await authentication.invalidateQueries({ queryKey: ["me"] });
    return result;
  }

  if (signingOut || !actor.platformAdmin && organizations.isPending) return <Spin fullscreen/>;
  const sidebarProps = { access, current, preferences, onPage: goTo, onMode: changeMode,
    onGroups: (openGroups: NavigationPreferences["openGroups"]) => updatePreferences(previous => ({ ...previous, openGroups })) };
  const toggleLabel = mobile ? "打开导航" : preferences.sidebarHidden ? "显示侧边栏" : "隐藏侧边栏";
  return <Layout className={["shell", preferences.sidebarHidden ? "sidebar-hidden" : ""].join(" ")}>
    <Layout.Sider className="shell-sidebar" width={240}><ConsoleSidebar {...sidebarProps}/></Layout.Sider>
    <Drawer rootClassName="mobile-navigation" title={<Brand/>} placement="left" open={menuOpen} onClose={() => setMenuOpen(false)} size={268}>
      <ConsoleSidebar {...sidebarProps} mobile/>
    </Drawer>
    <Layout className="shell-main">
      <Layout.Header className="header"><div className="header-context">
        <Button className="sidebar-toggle" type="text" icon={mobile ? <MenuOutlined/> : preferences.sidebarHidden ? <MenuUnfoldOutlined/> : <MenuFoldOutlined/>}
          aria-label={toggleLabel} title={toggleLabel} onClick={toggleSidebar}/>
        {scope === "organization" ? <OrganizationSwitcher organizations={organizations.data ?? []} selected={org}
          platformAdmin={actor.platformAdmin} working={mode === "work"} loading={switching || organizations.isPending}
          disabled={switching || organizations.isPending || organizations.isError} onChange={changeOrganization}/>
          : <span className="header-scope">{scope === "personal" ? <UserOutlined/> : <ApartmentOutlined/>}
            {scope === "personal" ? "个人范围 · 本人" : "平台范围 · 全部组织"}</span>}
        <span className="header-breadcrumb"><span>/</span><strong>{pageLabels[current]}</strong></span>
      </div><div className="header-actions">
        <span className="header-account"><UserOutlined/><span title={`${actor.name} (${actor.email})`}>{actor.name || actor.email}</span></span>
        <Dropdown trigger={["click"]} placement="bottomRight" menu={{ items: [
          { key: "name", label: "修改姓名", icon: <UserOutlined/> },
          { key: "password", label: "修改密码", icon: <LockOutlined/> },
          { key: "sign-out", label: "退出登录", icon: <LogoutOutlined/> },
        ], onClick: ({ key }) => {
          if (key === "name") setNameOpen(true);
          else if (key === "password") setPasswordOpen(true);
          else if (key === "sign-out") void signOut();
        } }}><Button type="text" icon={<SettingOutlined/>} aria-label="账号设置"/></Dropdown>
      </div></Layout.Header>
      {passwordOpen && <ChangePasswordDrawer api={request} onClose={() => setPasswordOpen(false)}/>}
      {nameOpen && <ChangeNameDrawer api={accountApi} name={actor.name} onClose={() => setNameOpen(false)}/>}
      <div className="shell-intro"><span className="shell-eyebrow">{mode === "manage" ? "管理控制台" : "工作区"} · {scope === "platform" ? "平台范围" : scope === "personal" ? "个人范围" : org?.name ?? "团队与组织"}</span><p>{pageDescriptions[current]}</p></div>
      <Layout.Content className="content" key={scope === "organization" ? org?.id ?? "no-organization" : scope}>
        {scope === "organization" && current !== "/organizations" && organizations.error && <Alert type="error" title={organizations.error.message}
          action={<Button onClick={() => void organizations.refetch()} loading={organizations.isFetching}>重试</Button>}/>}
        {current === "/model-usage" ? <MyModelUsagePage api={request}/> :
          systemResourcePage ? current === "/skills" ? <SkillsPage api={request}/> : current === "/mcp" ? <McpPage api={request}/> : <AgentsPage api={request}/> :
          current === "/models" ? <ModelsPage api={request}/> :
          current === "/runtime" || current === "/sandbox-resources" ? <RuntimePage api={request} kind={current === "/runtime" ? "workspace" : "tool"}/> :
          current === "/users" ? <UserManagementPage api={request} organizations={organizations.data ?? []}/> :
          current === "/organizations" ? organizations.isPending ? <Spin/> : organizations.error ? <Alert type="error" title={organizations.error.message}
            action={<Button onClick={() => void organizations.refetch()} loading={organizations.isFetching}>重试</Button>}/>
            : <OrganizationsPage api={request} organizations={actor.platformAdmin ? organizations.data ?? [] : org ? [org] : []} platformAdmin={actor.platformAdmin}/> :
          !org ? organizations.error ? null : <Alert type="info" title={organizations.data?.length ? "请选择组织" : "暂未加入组织"}
            description={organizations.data?.length ? "请选择一个组织，进入对应工作空间。" : "联系组织管理员获取加入邀请后，即可使用工作台；姓名和密码可在右上角账号设置中修改。"}/> :
          !org.active && current !== "/members" ? <Alert type="warning" title="当前组织已停用"/> :
          current === "/members" ? <MembersPage key={org.id} api={request} organizationId={org.id} workspaces={memberWorkspaces.isSuccess ? memberWorkspaces.data.map(w => ({ memberId: w.memberId, status: workspaceStatus(w), persistent: w.persistent })) : undefined}/> :
          current === "/" ? <SandboxesPage key={org.id} api={request} organizationId={org.id}/> :
          <Workbench key={org.id} organizationId={org.id} enterAfterStart={!admin}/>}
      </Layout.Content>
    </Layout>
  </Layout>;
}
