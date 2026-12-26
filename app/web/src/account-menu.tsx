import { translatedText, useT } from "@mothership/ui/i18n";
import { useState } from "react";
import { App, Button, Dropdown, Spin, type MenuProps } from "antd";
import { useQuery } from "@tanstack/react-query";
import { CheckOutlined, FailureText, LeftOutlined, RightOutlined, UserOutlined, SettingOutlined, LockOutlined, LogoutOutlined, usePageLeaveGuard } from "@mothership/ui";
import { AccountLoginDrawer } from "@mothership/identity/web";
import type { AccountActor } from "./account-identity";
import type { RequestApi } from "./api";

type AccountSession = { id: string; userId: string; name: string; email: string; active: boolean };

/** Manages the browser's retained identities using only public session IDs and account metadata. */
export function AccountMenu({ actor, api, mobile, onChanged, onPrepare, onSettings, actions }: {
  actor: AccountActor; api: RequestApi; onChanged: () => Promise<void>; onPrepare: () => void;
  mobile: boolean; onSettings: (kind: "name" | "password") => void;
  actions: NonNullable<MenuProps["items"]>;
}) {
  const t = useT();
  const { message, modal } = App.useApp();
  const { requestLeave } = usePageLeaveGuard();
  const [working, setWorking] = useState(false), [adding, setAdding] = useState(false);
  const [open, setOpen] = useState(false), [settingsOpen, setSettingsOpen] = useState(false);
  const sessions = useQuery({ queryKey: ["account-sessions"], queryFn: () => api<AccountSession[]>("/api/account-sessions") });
  const { data: versionLabel } = useQuery({ queryKey: ["/health"], queryFn: async ({ signal }) => {
    const response = await fetch("/health", { signal, credentials: "omit" });
    if (!response.ok) throw new Error(`GET /health (${response.status})`);
    const health = await response.json();
    if (typeof health?.version !== "string") return null;
    const revision = typeof health.gitRevision === "string" ? health.gitRevision.slice(0, 7) : "";
    return revision ? `${health.version}(${revision})` : health.version;
  } });
  async function change(path: string, method: string) {
    if (working || !await requestLeave()) return;
    setWorking(true);
    try { await api(path, method, method === "POST" ? {} : undefined); await onChanged(); }
    catch (error) { void message.error(error instanceof Error ? <FailureText failure={error}/> : t("console.accountActionFailedTryAgain")); void sessions.refetch(); }
    finally { setWorking(false); }
  }
  async function confirmSignOut(session?: AccountSession) {
    const confirmed = await modal.confirm({
      title: translatedText(session ? "console.confirmSignOut" : "console.confirmSignOutAll"),
      content: session ? translatedText("console.signOutOfOtherAccountsIn", { email: session.name || session.email })
        : translatedText("console.thisWillSignOutAllAccounts"),
      okText: translatedText(session ? "console.signOutOfThisAccount" : "console.signOutOfAllAccounts"),
      cancelText: translatedText("common.cancel"), okButtonProps: { danger: true }, focusable: { autoFocusButton: "cancel" } });
    if (!confirmed) return;
    if (session) await change(`/api/account-sessions/${session.id}`, "DELETE");
    else await change("/api/auth/sign-out", "POST");
  }
  const current = sessions.data?.find(session => session.userId === actor.userId);
  const settingsItems: MenuProps["items"] = [
    { key: "name", label: t("common.changeName"), icon: <UserOutlined/> },
    { key: "password", label: t("common.changePassword"), icon: <LockOutlined/> },
  ];
  const items: MenuProps["items"] = mobile && settingsOpen ? [
    { key: "back", label: t("console.backToAccountMenu"), icon: <LeftOutlined/> },
    { type: "divider" },
    ...settingsItems,
  ] : [
    { type: "group", label: t("common.signedInAccounts"), children: sessions.isError ? [{ key: "retry", label: t("console.couldNotLoadAccountsClickTo") }]
      : sessions.isPending ? [{ key: "loading", label: t("console.loadingAccounts"), disabled: true }]
      : sessions.data.map(session => ({ key: `account:${session.id}`, disabled: working,
        label: <div className="account-option"><span><strong>{session.name || session.email}</strong><small>{session.email}</small></span>
          {session.userId === actor.userId && <CheckOutlined className="account-current" aria-label={t("console.currentAccount")}/>}</div> })) },
    { type: "divider" },
    { key: "add", label: (sessions.data?.length ?? 0) >= 5 ? t("console.text5AccountsSavedSignOutOf") : t("common.addAccount"), icon: <UserOutlined/>,
      disabled: working || sessions.isPending || sessions.isError || (sessions.data?.length ?? 0) >= 5 },
    { key: "settings", label: t("common.settings"), icon: <SettingOutlined/>, disabled: working,
      ...(mobile ? { extra: <RightOutlined/>, "aria-haspopup": true } : { children: settingsItems }) },
    ...(actions.length ? [{ type: "group" as const, label: t("common.extensions"), children: actions }] : []),
    { type: "divider" },
    { key: "current-out", label: t("console.signOutOfThisAccount"), icon: <LogoutOutlined/>, danger: true, disabled: working || !current },
    { key: "all-out", label: t("console.signOutOfAllAccounts"), icon: <LogoutOutlined/>, danger: true, disabled: working },
    ...(versionLabel ? [{ type: "divider" as const }, { type: "group" as const, key: "version",
      label: <div className="account-menu-version"><span>{t("console.systemVersion")}</span><span>{versionLabel}</span></div> }] : []),
  ];
  async function select(key: string) {
    if (working) return;
    if (key === "settings") { setSettingsOpen(true); return; }
    if (key === "back") { setSettingsOpen(false); return; }
    setOpen(false);
    if (key === `account:${current?.id}`) return;
    if (key === "retry") { void sessions.refetch(); return; }
    if (key === "name" || key === "password") onSettings(key);
    else if (key === "add") {
      if (await requestLeave()) { onPrepare(); setAdding(true); }
    } else if (key === "current-out" && current) await confirmSignOut(current);
    else if (key === "all-out") await confirmSignOut();
    else if (key.startsWith("account:")) await change(`/api/account-sessions/${key.slice(8)}/activate`, "POST");
  }
  return <>
    {working && <Spin fullscreen/>}
    <Dropdown trigger={["click"]} placement="bottomRight" open={open} destroyOnHidden
      menu={{ items, onClick: ({ key }) => { void select(key); } }} onOpenChange={(next, info) => {
        // Mobile settings navigate within this popup; only leaf actions dismiss it.
        if (info.source === "menu") return;
        setOpen(next);
        if (next) { setSettingsOpen(false); void sessions.refetch(); }
      }} styles={{ root: { maxWidth: "calc(100vw - 32px)" }, menu: { maxHeight: "75dvh", overflowY: "auto" } }}>
      <Button className="account-switcher" type="text" loading={working} disabled={working}
        icon={<span className="account-switcher-avatar" aria-hidden="true">{Array.from(actor.name.trim() || actor.email)[0]}</span>}
        aria-label={t("console.accountMenu")} aria-haspopup="menu" aria-expanded={open} title={`${actor.name} (${actor.email})`}/>
    </Dropdown>
    {adding && <AccountLoginDrawer api={api} onClose={() => setAdding(false)} onSignedIn={onChanged}/>}
  </>;
}
