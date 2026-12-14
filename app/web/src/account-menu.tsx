import { useState } from "react";
import { App, Button, Dropdown, Spin, type MenuProps } from "antd";
import { useQuery } from "@tanstack/react-query";
import { CheckOutlined, LeftOutlined, RightOutlined, UserOutlined, SettingOutlined, LockOutlined, LogoutOutlined, usePageLeaveGuard } from "@mothership/ui";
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
  const { message, modal } = App.useApp();
  const { requestLeave } = usePageLeaveGuard();
  const [working, setWorking] = useState(false), [adding, setAdding] = useState(false);
  const [open, setOpen] = useState(false), [settingsView, setSettingsView] = useState(false);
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
    catch (error) { void message.error(error instanceof Error ? error.message : "账号操作失败，请重试。"); void sessions.refetch(); }
    finally { setWorking(false); }
  }
  async function confirmSignOut(session?: AccountSession) {
    const label = session ? "退出当前账号" : "退出全部账号";
    const confirmed = await modal.confirm({ title: `${label}？`,
      content: session ? `将退出「${session.name || session.email}」，本浏览器中的其他账号仍保持登录。`
        : "这会退出本浏览器中已登录的所有账号。继续使用控制台时，需要重新登录。",
      okText: label, cancelText: "取消", okButtonProps: { danger: true }, focusable: { autoFocusButton: "cancel" } });
    if (!confirmed) return;
    if (session) await change(`/api/account-sessions/${session.id}`, "DELETE");
    else await change("/api/auth/sign-out", "POST");
  }
  const current = sessions.data?.find(session => session.userId === actor.userId);
  const settingsItems: MenuProps["items"] = [
    { key: "name", label: "修改姓名", icon: <UserOutlined/> },
    { key: "password", label: "修改密码", icon: <LockOutlined/> },
  ];
  const items: MenuProps["items"] = mobile && settingsView ? [
    { key: "back", label: "返回账号菜单", icon: <LeftOutlined/> },
    { type: "divider" },
    ...settingsItems,
  ] : [
    { type: "group", label: "已登录账号", children: sessions.isError ? [{ key: "retry", label: "账号列表加载失败，点击重试" }]
      : sessions.isPending ? [{ key: "loading", label: "正在读取账号…", disabled: true }]
      : sessions.data.map(session => ({ key: `account:${session.id}`, disabled: working,
        label: <div className="account-option"><span><strong>{session.name || session.email}</strong><small>{session.email}</small></span>
          {session.userId === actor.userId && <CheckOutlined className="account-current" aria-label="当前账号"/>}</div> })) },
    { type: "divider" },
    { key: "add", label: (sessions.data?.length ?? 0) >= 5 ? "已保留 5 个账号，请先退出一个" : "添加账号", icon: <UserOutlined/>,
      disabled: working || sessions.isPending || sessions.isError || (sessions.data?.length ?? 0) >= 5 },
    { key: "settings", label: "设置", icon: <SettingOutlined/>, disabled: working,
      ...(mobile ? { extra: <RightOutlined/>, "aria-haspopup": true } : { children: settingsItems }) },
    ...(actions.length ? [{ type: "group" as const, label: "扩展", children: actions }] : []),
    { type: "divider" },
    { key: "current-out", label: "退出当前账号", icon: <LogoutOutlined/>, danger: true, disabled: working || !current },
    { key: "all-out", label: "退出全部账号", icon: <LogoutOutlined/>, danger: true, disabled: working },
    ...(versionLabel ? [{ type: "divider" as const }, { type: "group" as const, key: "version",
      label: <div className="account-menu-version"><span>系统版本</span><span>{versionLabel}</span></div> }] : []),
  ];
  async function select(key: string) {
    if (working) return;
    if (key === "settings") { setSettingsView(true); return; }
    if (key === "back") { setSettingsView(false); return; }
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
        if (next) { setSettingsView(false); void sessions.refetch(); }
      }} styles={{ root: { maxWidth: "calc(100vw - 32px)" }, menu: { maxHeight: "75dvh", overflowY: "auto" } }}>
      <Button className="account-switcher" type="text" icon={<UserOutlined/>} loading={working} disabled={working}
        aria-label="账号与切换" title={`${actor.name} (${actor.email})`}>
        <span className="account-switcher-name">{actor.name || actor.email}</span>
      </Button>
    </Dropdown>
    {adding && <AccountLoginDrawer api={api} onClose={() => setAdding(false)} onSignedIn={onChanged}/>}
  </>;
}
