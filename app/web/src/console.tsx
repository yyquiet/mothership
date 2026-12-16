import { businessPages, memberPages } from "./business-pages";
import { useExtensionNavigation } from "./extension-navigation";
import { extensionSlots } from "@mothership/console-extensions/web";
import type { KnowledgeServiceStatus } from "@mothership/knowledge/contracts";
import { Alert, App, Button, Drawer, Dropdown, Layout, Space, Spin } from "antd";
import { PermissionContext, Brand, ApartmentOutlined, AppearanceSwitcher, MenuOutlined, UserOutlined,
  AppstoreOutlined, MenuUnfoldOutlined, WorkDrawer, useBrand, usePageLeaveGuard } from "@mothership/ui";
import { useBlocker, useNavigate, useRouterState } from "@tanstack/react-router";
import { readWorkbenchReconnect, type WorkbenchReconnect } from "@mothership/dsh-integration/contracts";
import { QueryClientProvider, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChangeNameDrawer, ChangePasswordDrawer, LoginPage, OrganizationsPage,
  type Organization } from "@mothership/identity/web";
import { workspaceStatus, type Workspace } from "@mothership/sandboxes/web";
import { forAccount, request } from "./api";
import { createAccountQueryClient } from "./account-query-client";
import { prepareOrganizationSelection } from "./organization-selection";
import { basePage, canManage, modeDestination, pageInfo, pageMode, pageScope, readNavigationPreferences,
  rememberConsolePage, resolveConsolePage, restoreNavigationPreferences, saveNavigationPreferences,
  type ConsoleMode, type NavigationPreferences, type Page } from "./console-navigation";
import { ConsoleSidebar, navigationIcon } from "./console-sidebar";
import { OrganizationSwitcher } from "./organization-switcher";
import { AccountMenu } from "./account-menu";
import { useAccountIdentity, type AccountActor as Actor } from "./account-identity";

type AccountNotice = { name?: string; accept: () => Promise<void> };

function Login({ onChanged }: { onChanged: () => Promise<void> }) {
  const sessions = useQuery({ queryKey: ["account-sessions"], queryFn: () => request<{ id: string; name: string; email: string }[]>("/api/account-sessions") });
  const activate = useMutation({ mutationFn: async (id: string) => {
    await request(`/api/account-sessions/${id}/activate`, "POST", {});
    await onChanged();
  } });
  return <LoginPage api={request} onSignedIn={onChanged} busy={activate.isPending} accountOptions={sessions.data?.length ? <Space orientation="vertical">
    <span>选择已登录账号</span>
    {sessions.data.map(session => <Button key={session.id} block icon={<UserOutlined/>} title={session.email}
      disabled={activate.isPending} onClick={() => activate.mutate(session.id)}>以 {session.name || session.email} 继续</Button>)}
    {activate.error && <Alert type="error" title={activate.error.message} action={<Button onClick={() => void sessions.refetch()}>重试</Button>}/>}
  </Space> : undefined}/>;
}

function initialPreferences(userId: string) {
  try {
    return readNavigationPreferences(localStorage, userId);
  } catch { return restoreNavigationPreferences(null); }
}

/** Authenticates before loading account-scoped layout preferences. */
export function Console({ page }: { page: Page }) {
  const identity = useAccountIdentity(page === "/console-extensions");
  const search = useRouterState({ select: state => state.location.searchStr });
  const reconnect = page === "/workbench" ? readWorkbenchReconnect(search) : null;
  if (identity.actor === undefined) return identity.error ? <Alert type="error" title="无法读取登录信息，请刷新重试。"/> : <Spin fullscreen/>;
  if (!identity.actor) return <Login onChanged={identity.signIn}/>;
  return <AccountConsole key={JSON.stringify([identity.actor.userId, identity.actor.permissions, identity.actor.platformRoles])} actor={identity.actor} page={page} onChanged={reconnect ? identity.signIn : identity.refresh} reconnect={reconnect}
    notice={identity.blocked ? { name: identity.nextName, accept: identity.acceptObserved } : undefined}/>;
}

/** Disposes all business data when the authenticated identity changes, while retaining its own route state. */
function AccountConsole({ actor, page, onChanged, notice, reconnect }: { actor: Actor; page: Page; onChanged: () => Promise<void>; notice?: AccountNotice; reconnect: WorkbenchReconnect | null }) {
  const authentication = useQueryClient();
  const [client] = useState(() => createAccountQueryClient(authentication));
  const brand = useBrand();
  const title = brand.title ?? brand.name;
  useEffect(() => {
    document.title = `${title}(${actor.name || actor.email})`;
    return () => { document.title = title; };
  }, [title, actor.name, actor.email]);
  useEffect(() => () => { void client.cancelQueries(); client.clear(); }, [client]);
  return <QueryClientProvider client={client}><ConsoleLayout actor={actor} page={page} authentication={authentication} onChanged={onChanged} notice={notice} reconnect={reconnect}/></QueryClientProvider>;
}

/** Shares context and navigation while business pages stay assembled by their feature packages. */
function ConsoleLayout({ actor, page, authentication, onChanged, notice, reconnect }: {
  actor: Actor; page: Page; authentication: QueryClient; onChanged: () => Promise<void>; notice?: AccountNotice; reconnect: WorkbenchReconnect | null;
}) {
  const client = useQueryClient();
  const api = useMemo(() => forAccount(actor.userId), [actor.userId]);
  const navigate = useNavigate();
  const search = useRouterState({ select: state => state.location.searchStr });
  const { message } = App.useApp();
  const { requestLeave } = usePageLeaveGuard();
  const [preferences, setPreferences] = useState(() => initialPreferences(actor.userId));
  const organizations = useQuery({ queryKey: ["organizations"], refetchInterval: 60_000, queryFn: ({ signal }) => api<Organization[]>("/api/organizations", "GET", undefined, signal) });
  const knowledge = useQuery({ queryKey: ["/api/knowledge/service"], enabled: !!actor.permissions?.["knowledge.read"],
    queryFn: ({ signal }) => api<KnowledgeServiceStatus>("/api/knowledge/service", "GET", undefined, signal) });
  const [menuOpen, setMenuOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [nameOpen, setNameOpen] = useState(false);
  const [actionKey, setActionKey] = useState<string>();
  const [switching, setSwitching] = useState(false);
  const [contentEpoch, setContentEpoch] = useState(0);
  const [mobile, setMobile] = useState(() => matchMedia("(max-width: 1000px)").matches);
  const mounted = useRef(true), switchLock = useRef(false);
  const context = useRef({ page, generation: 0 });
  if (context.current.page !== page) context.current = { page, generation: context.current.generation + 1 };
  const org = organizations.data?.find(item => item.id === (reconnect?.organizationId ?? preferences.organizationId))
    ?? (!reconnect && organizations.data?.length === 1 ? organizations.data[0] : undefined);
  const permissions = { ...actor.permissions, ...org?.permissions };
  const extensions = useExtensionNavigation(api, actor.permissions, org?.active && org.memberId ? org.id : undefined, page);
  const access = { permissions, ...extensions.access, knowledgeEnabled: knowledge.data?.configured === true };
  const admin = canManage(access);
  const current = extensions.loading || extensions.error ? page : resolveConsolePage(page, access);
  const info = pageInfo(current, access);
  const scope = pageScope(current, access), mode = pageMode(current, access);
  const render = businessPages[basePage(current) as keyof typeof businessPages];
  const memberWorkspaces = useQuery({ queryKey: ["sandboxes", org?.id], enabled: !!org && !!permissions["member.read"] && !!permissions["workspace.read"] && permissions["workspace.read"] !== "self" && current === "/members",
    queryFn: () => api<Workspace[]>("/api/organizations/" + org!.id + "/sandboxes"), refetchInterval: current === "/members" ? 10000 : false });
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
    setActionKey(undefined);
  }, [page, org?.id, org?.memberId]);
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
    if (organizations.isPending || extensions.loading || extensions.error) return;
    if (page !== current) {
      if (current === "/workbench") void message.info("页面已停用或无权访问，已进入工作区。");
      // A revoked permission cannot leave a forbidden route active behind a discard prompt.
      void navigate({ to: current, replace: true, ignoreBlocker: true });
      return;
    }
    updatePreferences(previous => rememberConsolePage(previous, current, access));
    setMenuOpen(false);
  }, [page, current, info.group, mode, organizations.isPending, extensions.loading, extensions.error, message, navigate, updatePreferences]);

  function goTo(target: Page) {
    if (target === page) { setMenuOpen(false); return; }
    void navigate({ to: target });
  }
  function changeMode(next: ConsoleMode) { goTo(modeDestination(next, preferences, access)); }
  function toggleSidebar() {
    if (mobile) setMenuOpen(value => !value);
    else {
      updatePreferences(previous => ({ ...previous, sidebarHidden: !previous.sidebarHidden }));
      // The clicked control unmounts or becomes hidden; retain keyboard access at its counterpart.
      requestAnimationFrame(() => document.getElementById(preferences.sidebarHidden ? "console-sidebar-collapse" : "console-sidebar-expand")?.focus());
    }
  }
  async function changeOrganization(id: string) {
    if (id === org?.id || switchLock.current) return;
    switchLock.current = true;
    setSwitching(true);
    const generation = context.current.generation;
    const isCurrent = () => mounted.current && context.current.generation === generation;
    try {
      const selection = await prepareOrganizationSelection(client, id, () => api<Organization[]>("/api/organizations"),
        () => isCurrent() ? requestLeave() : Promise.resolve(false), isCurrent);
      if (!selection || !isCurrent()) return;
      const { target } = selection;
      // 动态页须等待新组织的目录，不能用旧目录或空目录决定是否保留深链。
      const next = current !== basePage(current) ? current : resolveConsolePage(current, { permissions: { ...actor.permissions, ...target.permissions } });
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
  const accountApi = useMemo(() => Object.assign(async <T,>(path: string, method = "GET", value?: unknown, signal?: AbortSignal, headers?: HeadersInit): Promise<T> => {
    const result = await api<T>(path, method, value, signal, headers);
    if ((path === "/api/me" || path === `/api/users/${actor.userId}`) && method === "PATCH") await authentication.invalidateQueries({ queryKey: ["me"] });
    return result;
  }, api), [api, authentication, actor.userId]);

  const header = extensionSlots(accountApi, extensions.catalog.items, "header.actions");
  const account = extensionSlots(accountApi, extensions.catalog.items, "account.menu");
  const active = header.find(action => action.key === actionKey) ?? account.find(action => action.key === actionKey);
  useEffect(() => {
    if (actionKey && !active) setActionKey(undefined);
  }, [actionKey, active?.key]);
  const menuItem = ({ key, label, icon }: typeof header[number]) => ({ key, label: <span className="extension-action-label" title={label}>{label}</span>,
    icon: navigationIcon(icon ?? "AppstoreOutlined"), onClick: () => setActionKey(key) });
  if (extensions.loading || page !== current || organizations.isPending && (scope === "organization" || page !== basePage(page))) return <Spin fullscreen/>;
  const sidebarProps = { access, current, preferences, onPage: goTo, onMode: changeMode, onToggle: toggleSidebar,
    onGroups: (openGroups: NavigationPreferences["openGroups"]) => updatePreferences(previous => ({ ...previous, openGroups })) };
  const toggleLabel = mobile ? "打开导航" : preferences.sidebarHidden ? "显示侧边栏" : "隐藏侧边栏";
  return <Layout className={["shell", preferences.sidebarHidden ? "sidebar-hidden" : ""].join(" ")}>
    <Layout.Sider id="console-sidebar" className="shell-sidebar" width={240}><ConsoleSidebar {...sidebarProps}/></Layout.Sider>
    <Drawer rootClassName="mobile-navigation" title={<Brand/>} placement="left" open={menuOpen} onClose={() => setMenuOpen(false)} size={268}>
      <ConsoleSidebar {...sidebarProps} mobile/>
    </Drawer>
    <Layout className="shell-main">
      <Layout.Header className="header"><div className="header-context">
        {(mobile || preferences.sidebarHidden) && <Button id="console-sidebar-expand" className="sidebar-toggle" type="text" icon={mobile ? <MenuOutlined/> : <MenuUnfoldOutlined/>}
          aria-label={toggleLabel} title={toggleLabel} aria-controls={mobile ? undefined : "console-sidebar"}
          aria-expanded={mobile ? menuOpen : false} onClick={toggleSidebar}/>}
        {scope === "organization" ? <OrganizationSwitcher organizations={organizations.data ?? []} selected={org}
          loading={switching || organizations.isPending}
          disabled={switching || organizations.isPending || organizations.isError} onChange={changeOrganization}/>
          : <span className="header-scope">{scope === "personal" ? <UserOutlined/> : <ApartmentOutlined/>}
            {scope === "personal" ? "个人范围 · 本人" : "平台范围 · 全部组织"}</span>}
        <span className="header-breadcrumb"><span>/</span><strong title={info.label}>{info.label}</strong></span>
      </div><div className="header-actions">
        {header.length === 1 ? <Button className="extension-action" type="text" icon={navigationIcon(header[0].icon ?? "AppstoreOutlined")}
          title={header[0].label} aria-label={header[0].label} onClick={() => setActionKey(header[0].key)}/> : header.length > 1 &&
          <Dropdown trigger={["click"]} placement="bottomRight" menu={{ items: header.map(menuItem) }}
            styles={{ menu: { maxHeight: "75dvh", overflowY: "auto" } }}>
            <Button className="extension-action" type="text" icon={<AppstoreOutlined/>} aria-label="扩展快捷操作" title="扩展快捷操作"/>
          </Dropdown>}
        <AppearanceSwitcher/>
        <AccountMenu actor={actor} api={accountApi} mobile={mobile} actions={account.map(menuItem)} onChanged={onChanged} onPrepare={() => {
          setNameOpen(false); setPasswordOpen(false); setContentEpoch(value => value + 1);
        }} onSettings={kind => { setNameOpen(kind === "name"); setPasswordOpen(kind === "password"); }}/>
      </div></Layout.Header>
      {active && <WorkDrawer key={active.key} open title={active.label} footer={null} onClose={() => setActionKey(undefined)}>
        {active.children}
      </WorkDrawer>}
      {notice && <Alert className="account-change-notice" type="warning" showIcon title="当前登录账号已变更"
        description={`本页未保存的输入仍保留；当前登录${notice.name ? `为「${notice.name}」` : "已失效"}，原账号页面不能继续提交。确认后将进入当前账号。`}
        action={<Button onClick={() => void notice.accept()}>继续切换</Button>}/>}
      {passwordOpen && <ChangePasswordDrawer api={accountApi} onClose={() => setPasswordOpen(false)}/>}
      {nameOpen && <ChangeNameDrawer api={accountApi} name={actor.name} onClose={() => setNameOpen(false)}/>}
      <div className="shell-intro"><span className="shell-eyebrow">{mode === "manage" ? "管理控制台" : "工作区"} · {scope === "platform" ? "平台范围" : scope === "personal" ? "个人范围" : org?.name ?? "团队与组织"}</span><p>{"description" in info ? info.description : info.resource?.description ?? info.label}</p></div>
      <PermissionContext.Provider value={scope === "organization" ? permissions : actor.permissions ?? {}}>
      <Layout.Content className="content" key={JSON.stringify([scope, scope === "organization" && [org?.id, org?.memberId, org?.permissions, org?.inviteRoles, org?.assignableRoles], contentEpoch])}>
        {extensions.schedulerWarning && <Alert type="warning" showIcon title="调度状态刷新失败，暂时显示上次的状态。"
          action={<Button onClick={extensions.retry}>重试</Button>}/>}
        {scope === "organization" && current !== "/organizations" && organizations.error && <Alert type="error" title={organizations.error.message}
          action={<Button onClick={() => void organizations.refetch()} loading={organizations.isFetching}>重试</Button>}/>}
        {reconnect && actor.userId !== reconnect.userId ? <Alert type="warning" title="请切换回原工作台账号"
          description="当前登录账号与这个工作台不一致，请在右上角切换账号后重新连接。" action={<Button href="/workbench">返回工作区</Button>}/> :
          extensions.error ? <Alert type="error" title={current === "/scheduler" ? "无法加载调度中心" : "无法加载扩展导航"} description={extensions.error.message}
            action={<Space wrap><Button onClick={extensions.retry}>重试</Button><Button onClick={() => goTo("/workbench")}>返回工作区</Button></Space>}/> :
          render ? render({ api:accountApi, actor, organizations:organizations.data ?? [], path:current, catalog:extensions.catalog,
            schedulerOwner: current === "/scheduler" ? new URLSearchParams(search).get("installation") ?? undefined : undefined,
            openSchedules: access.schedulerEnabled ? installation => void navigate({ to: "/scheduler", search: { installation } }) : undefined,
            dynamic:extensions.access.dynamic, onPage:goTo }) :
          current === "/organizations" ? organizations.isPending ? <Spin/> : organizations.error ? <Alert type="error" title={organizations.error.message}
            action={<Button onClick={() => void organizations.refetch()} loading={organizations.isFetching}>重试</Button>}/>
            : <OrganizationsPage api={accountApi} organizations={scope === "platform" ? organizations.data ?? [] : org ? [org] : []}/> :
          reconnect && !org && !organizations.isPending && !organizations.error ? <Alert type="warning" title="原工作台组织已不可访问"
            action={<Button href="/workbench">返回工作区</Button>}/> :
          !org ? organizations.error ? null : <Alert type="info" title={organizations.data?.length ? "请选择组织" : "暂未加入组织"}
            description={organizations.data?.length ? "请选择一个组织，进入对应工作空间。" : "联系组织管理员获取加入邀请后，即可使用工作台；姓名和密码可在右上角账号设置中修改。"}/> :
          !org.active && current !== "/members" ? <Alert type="warning" title="当前组织已停用"/> :
          current === "/workbench" && org.memberId === null ? <Alert type="warning" title="需要组织成员身份" description="请切换到已加入的组织。"/> :
          memberPages[current as keyof typeof memberPages]({ org, api:accountApi, reconnect, enterAfterStart:!admin && !!permissions["workspace.open"],
            workspaces:memberWorkspaces.isSuccess ? memberWorkspaces.data.map(w => ({ memberId:w.memberId, status:workspaceStatus(w), persistent:w.persistent })) : undefined })}
      </Layout.Content>
      </PermissionContext.Provider>
    </Layout>
  </Layout>;
}
