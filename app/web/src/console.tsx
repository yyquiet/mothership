import { errorMessage, useT } from "@mothership/ui/i18n";
import { businessPages, memberPages } from "./business-pages";
import { useExtensionNavigation } from "./extension-navigation";
import { useConsoleTheme, usePublicTheme } from "./console-theme";
import { extensionSlots, useMemberTheme } from "@mothership/console-extensions/web";
import type { KnowledgeServiceStatus } from "@mothership/knowledge/contracts";
import { Alert, App, Button, Drawer, Dropdown, Layout, Space, Spin } from "antd";
import { FailureText, PermissionContext, Brand, ApartmentOutlined, AppearanceSwitcher, LanguageSwitcher, MenuOutlined, UserOutlined,
  AppstoreOutlined, MenuUnfoldOutlined, WorkDrawer, useBrand, usePageLeaveGuard, ThemeEmblem,
  isResourceBrowserEntry, ResourceBrowserHistory } from "@mothership/ui";
import { useNavigate, useRouter, useRouterState, type RouterHistory } from "@tanstack/react-router";
import { readWorkbenchReconnect, type WorkbenchReconnect } from "@mothership/dsh-integration/contracts";
import { QueryClientProvider, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChangeNameDrawer, ChangePasswordDrawer, LoginPage, OrganizationsPage,
  type Organization } from "@mothership/identity/web";
import { workspaceStatus, type Workspace } from "@mothership/sandboxes/web";
import { forAccount, request } from "./api";
import { createAccountQueryClient } from "./account-query-client";
import { prepareOrganizationSelection } from "./organization-selection";
import { basePage, canManage, groupedNavigationSections, modeDestination, pageInfo, pageMode, pageScope, readNavigationPreferences,
  rememberConsolePage, resolveConsolePage, restoreNavigationPreferences, saveNavigationPreferences,
  type ConsoleMode, type NavigationPreferences, type Page } from "./console-navigation";
import { ConsoleSidebar, navigationIcon } from "./console-sidebar";
import { OrganizationSwitcher } from "./organization-switcher";
import { AccountMenu } from "./account-menu";
import { useAccountIdentity, type AccountActor as Actor } from "./account-identity";

type AccountNotice = { name?: string; accept: () => Promise<void> };

function Login({ onChanged }: { onChanged: () => Promise<void> }) {
  const t = useT();
  usePublicTheme();
  const sessions = useQuery({ queryKey: ["account-sessions"], queryFn: () => request<{ id: string; name: string; email: string }[]>("/api/account-sessions") });
  const activate = useMutation({ mutationFn: async (id: string) => {
    await request(`/api/account-sessions/${id}/activate`, "POST", {});
    await onChanged();
  } });
  return <LoginPage api={request} onSignedIn={onChanged} busy={activate.isPending} accountOptions={sessions.data?.length ? <Space orientation="vertical">
    <span>{t("console.chooseASignedInAccount")}</span>
    {sessions.data.map(session => <Button key={session.id} block icon={<UserOutlined/>} title={session.email}
      disabled={activate.isPending} onClick={() => activate.mutate(session.id)}>{t("console.continueAs", { account: session.name || session.email })}</Button>)}
    {activate.error && <Alert type="error" title={<FailureText failure={activate.error}/>} action={<Button onClick={() => void sessions.refetch()}>{t("common.retry")}</Button>}/>}
  </Space> : undefined}/>;
}

function initialPreferences(userId: string) {
  try {
    return readNavigationPreferences(localStorage, userId);
  } catch { return restoreNavigationPreferences(null); }
}

/** Authenticates before loading account-scoped layout preferences. */
export function Console({ page }: { page: Page }) {
  const t = useT();
  const identity = useAccountIdentity(page === "/console-extensions");
  const search = useRouterState({ select: state => state.location.searchStr });
  const reconnect = page === "/workbench" ? readWorkbenchReconnect(search) : null;
  if (identity.actor === undefined) return identity.error ? <Alert type="error" title={t("console.couldNotLoadSignInInformation")}/> : <Spin fullscreen/>;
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
  const t = useT();
  const client = useQueryClient();
  const api = useMemo(() => forAccount(actor.userId), [actor.userId]);
  const visual = useMemberTheme(api);
  useConsoleTheme(notice ? undefined : visual.theme);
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
  const restoreSidebarFocus = useRef(false);
  const drawerWasOpen = useRef(false);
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

  const history: RouterHistory = useRouter().history;
  const writeResourceHistory = useCallback((action: "push" | "replace", state: object) => {
    // Let the router allocate the entry key and index used to undo a blocked traversal.
    history[action](history.location.href, state, { ignoreBlocker: true });
    history.flush();
  }, [history]);
  // useBlocker omits the hash and history state. Only an inspector traversal at the exact same URL is local.
  useEffect(() => history.block({
    enableBeforeUnload: false,
    blockerFn: async ({ action, currentLocation, nextLocation }) => {
      if (action !== "PUSH" && action !== "REPLACE" && currentLocation.href === nextLocation.href &&
          (isResourceBrowserEntry(currentLocation.state) || isResourceBrowserEntry(nextLocation.state))) return false;
      return !(await requestLeave());
    },
  }), [history, requestLeave]);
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
    // A newly opened tab can resize between the initial render and listener registration.
    change();
    return () => media.removeEventListener("change", change);
  }, []);
  useLayoutEffect(() => {
    if (!restoreSidebarFocus.current) return;
    restoreSidebarFocus.current = false;
    // Wait for the replacement control to be available after the sidebar changes.
    document.getElementById(preferences.sidebarHidden ? "console-sidebar-expand" : "console-sidebar-collapse")?.focus({ preventScroll: true });
  }, [preferences.sidebarHidden]);
  useEffect(() => {
    const justClosed = drawerWasOpen.current && !menuOpen;
    drawerWasOpen.current = menuOpen;
    if (!mobile || !justClosed) return;
    // The drawer releases its focus trap during passive effect cleanup.
    const focused = document.activeElement;
    if (focused === document.body || focused?.closest(".mobile-navigation")) {
      document.getElementById("console-sidebar-expand")?.focus({ preventScroll: true });
    }
  }, [menuOpen, mobile]);
  useEffect(() => {
    if (organizations.isPending || extensions.loading || extensions.error) return;
    if (page !== current) {
      if (current === "/workbench") void message.info(t("console.pageUnavailableOrAccessDeniedYoure"));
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
      restoreSidebarFocus.current = true;
      updatePreferences(previous => ({ ...previous, sidebarHidden: !previous.sidebarHidden }));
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
      if (isCurrent()) void message.error(t("console.couldNotSwitchOrganizationsYourCurrent", { value: error instanceof Error ? errorMessage(error) : t("console.tryAgain") }));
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
  const sections = groupedNavigationSections(access, mode);
  const sidebarProps = { access, current, mode, sections, admin, sidebarHidden: preferences.sidebarHidden,
    onPage: goTo, onMode: changeMode, onToggle: toggleSidebar };
  const toggleLabel = mobile ? t("console.openNavigation") : preferences.sidebarHidden ? t("console.showSidebar") : t("console.hideSidebar");
  const sectionTitle = sections.find(section => section.pages.includes(current))?.title;
  const headerScope = scope === "organization" ? <OrganizationSwitcher organizations={organizations.data ?? []} selected={org}
    loading={switching || organizations.isPending}
    disabled={switching || organizations.isPending || organizations.isError} onChange={id => changeOrganization(id)}/>
    : <span className="header-scope" title={scope === "personal" ? t("console.personalMe") : t("common.platformAllOrganizations")}>
      <ThemeEmblem kind={scope === "personal" ? "user" : "organization"}
        fallback={scope === "personal" ? <UserOutlined/> : <ApartmentOutlined/>}/>
      <span>{scope === "personal" ? t("console.personal") : t("common.allOrganizations")}</span>
    </span>;
  return <Layout className={["shell", preferences.sidebarHidden ? "sidebar-hidden" : ""].join(" ")}>
    <Layout.Sider id="console-sidebar" className="shell-sidebar" width={224}><ConsoleSidebar {...sidebarProps}/></Layout.Sider>
    <Drawer rootClassName="mobile-navigation" title={<Brand/>} placement="left" open={menuOpen} onClose={() => setMenuOpen(false)} size={232}
      focusable={{ focusTriggerAfterClose: false }}>
      <ConsoleSidebar {...sidebarProps} mobile/>
    </Drawer>
    <Layout className="shell-main">
      <Layout.Header className="header"><div className="header-context">
        {(mobile || preferences.sidebarHidden) && <Button id="console-sidebar-expand" className="sidebar-toggle" type="text" icon={mobile ? <MenuOutlined/> : <MenuUnfoldOutlined/>}
          aria-label={toggleLabel} title={toggleLabel} aria-controls={mobile ? undefined : "console-sidebar"}
          aria-expanded={mobile ? menuOpen : false} onClick={toggleSidebar}/>}
        <span className="header-breadcrumb">
          {sectionTitle && <>
            <span className="header-section-title" title={sectionTitle}>{sectionTitle}</span>
            <span className="header-breadcrumb-separator" aria-hidden="true">›</span>
          </>}
          <strong title={info.label}>{info.label}</strong>
        </span>
      </div><div className="header-actions">
        <div className="header-organization">{headerScope}</div>
        {header.length === 1 ? <Button className="extension-action" type="text" icon={navigationIcon(header[0].icon ?? "AppstoreOutlined")}
          title={header[0].label} aria-label={header[0].label} onClick={() => setActionKey(header[0].key)}/> : header.length > 1 &&
          <Dropdown trigger={["click"]} placement="bottomRight" menu={{ items: header.map(menuItem) }}
            styles={{ menu: { maxHeight: "75dvh", overflowY: "auto" } }}>
            <Button className="extension-action" type="text" icon={<AppstoreOutlined/>} aria-label={t("console.extensionShortcuts")} title={t("console.extensionShortcuts")}/>
          </Dropdown>}
        <LanguageSwitcher variant="menu" className="header-language"/>
        <AppearanceSwitcher {...(notice ? {} : visual.picker)}/>
        <AccountMenu actor={actor} api={accountApi} mobile={mobile} actions={account.map(menuItem)} onChanged={onChanged} onPrepare={() => {
          setNameOpen(false); setPasswordOpen(false); setContentEpoch(value => value + 1);
        }} onSettings={kind => { setNameOpen(kind === "name"); setPasswordOpen(kind === "password"); }}/>
      </div></Layout.Header>
      {active && <WorkDrawer key={active.key} open title={active.label} footer={null} onClose={() => setActionKey(undefined)}>
        {active.children}
      </WorkDrawer>}
      {notice && <Alert className="account-change-notice" type="warning" showIcon title={t("console.activeAccountChanged")}
        description={t("console.accountChangedNotice", { value: notice.name ? t("console.newAccount", { name: notice.name }) : t("console.sessionExpired") })}
        action={<Button onClick={() => void notice.accept()}>{t("console.continueSwitching")}</Button>}/>}
      {passwordOpen && <ChangePasswordDrawer api={accountApi} onClose={() => setPasswordOpen(false)}/>}
      {nameOpen && <ChangeNameDrawer api={accountApi} name={actor.name} onClose={() => setNameOpen(false)}/>}
      <div className="shell-intro"><span className="shell-eyebrow">{mode === "manage" ? t("console.adminConsole") : t("common.workspace")} · {scope === "platform" ? t("console.platform") : scope === "personal" ? t("console.personal") : org?.name ?? t("console.teamsAndOrganizations")}</span><p>{"description" in info ? info.description : info.resource?.description ?? info.label}</p></div>
      <ResourceBrowserHistory.Provider value={writeResourceHistory}>
      <PermissionContext.Provider value={scope === "organization" ? permissions : actor.permissions ?? {}}>
      <Layout.Content className="content" key={JSON.stringify([scope, scope === "organization" && [org?.id, org?.memberId, org?.permissions, org?.inviteRoles, org?.assignableRoles], contentEpoch])}>
        {visual.error && <Alert type="error" showIcon closable onClose={visual.dismiss} title={<FailureText failure={visual.error}/>}/>}
        {extensions.schedulerWarning && <Alert type="warning" showIcon title={t("console.couldNotRefreshSchedulerStatusShowing")}
          action={<Button onClick={extensions.retry}>{t("common.retry")}</Button>}/>}
        {scope === "organization" && current !== "/organizations" && organizations.error && <Alert type="error" title={<FailureText failure={organizations.error}/>}
          action={<Button onClick={() => void organizations.refetch()} loading={organizations.isFetching}>{t("common.retry")}</Button>}/>}
        {reconnect && actor.userId !== reconnect.userId ? <Alert type="warning" title={t("console.switchBackToTheOriginalAccount")}
          description={t("console.thisAccountDoesNotMatchThe")} action={<Button href="/workbench">{t("console.backToWorkspace")}</Button>}/> :
          extensions.error ? <Alert type="error" title={current === "/scheduler" ? t("console.couldNotLoadScheduler") : t("console.couldNotLoadExtensionNavigation")} description={<FailureText failure={extensions.error}/>}
            action={<Space wrap><Button onClick={extensions.retry}>{t("common.retry")}</Button><Button onClick={() => goTo("/workbench")}>{t("console.backToWorkspace")}</Button></Space>}/> :
          render ? render({ api:accountApi, actor, organizations:organizations.data ?? [], path:current, catalog:extensions.catalog,
            schedulerOwner: current === "/scheduler" ? new URLSearchParams(search).get("installation") ?? undefined : undefined,
            openSchedules: access.schedulerEnabled ? installation => void navigate({ to: "/scheduler", search: { installation } }) : undefined,
            dynamic:extensions.access.dynamic, onPage:goTo }) :
          current === "/organizations" ? organizations.isPending ? <Spin/> : organizations.error ? <Alert type="error" title={<FailureText failure={organizations.error}/>}
            action={<Button onClick={() => void organizations.refetch()} loading={organizations.isFetching}>{t("common.retry")}</Button>}/>
            : <OrganizationsPage api={accountApi} organizations={scope === "platform" ? organizations.data ?? [] : org ? [org] : []}/> :
          reconnect && !org && !organizations.isPending && !organizations.error ? <Alert type="warning" title={t("console.workspaceOrganizationIsNoLongerAccessible")}
            action={<Button href="/workbench">{t("console.backToWorkspace")}</Button>}/> :
          !org ? organizations.error ? null : <Alert type="info" title={organizations.data?.length ? t("console.selectAnOrganization") : t("console.noOrganizationYet")}
            description={organizations.data?.length ? t("console.chooseAnOrganizationToEnterIts") : t("console.askAnAdministratorForAnInvitation")}/> :
          !org.active && current !== "/members" ? <Alert type="warning" title={t("console.organizationDisabled")}/> :
          current === "/workbench" && org.memberId === null ? <Alert type="warning" title={t("console.membershipRequired")} description={t("console.switchToAnOrganizationYouBelong")}/> :
          memberPages[current as keyof typeof memberPages]({ org, api:accountApi, reconnect, enterAfterStart:!admin && !!permissions["workspace.open"],
            workspaces:memberWorkspaces.isSuccess ? memberWorkspaces.data.map(w => ({ memberId:w.memberId, status:workspaceStatus(w), persistent:w.persistent })) : undefined })}
      </Layout.Content>
      </PermissionContext.Provider>
      </ResourceBrowserHistory.Provider>
    </Layout>
  </Layout>;
}
