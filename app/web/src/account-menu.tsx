import { useState } from "react";
import { App, Button, Dropdown, Spin, type MenuProps } from "antd";
import { useQuery } from "@tanstack/react-query";
import { UserOutlined, LogoutOutlined, usePageLeaveGuard } from "@mothership/ui";
import { AccountLoginDrawer } from "@mothership/identity/web";
import type { AccountActor } from "./account-identity";
import type { RequestApi } from "./api";

type AccountSession = { id: string; userId: string; name: string; email: string; active: boolean };

/** Manages the browser's retained identities using only public session IDs and account metadata. */
export function AccountMenu({ actor, api, onChanged, onPrepare }: {
  actor: AccountActor; api: RequestApi; onChanged: () => Promise<void>; onPrepare: () => void;
}) {
  const { message } = App.useApp();
  const { requestLeave } = usePageLeaveGuard();
  const [working, setWorking] = useState(false), [adding, setAdding] = useState(false);
  const sessions = useQuery({ queryKey: ["account-sessions"], queryFn: () => api<AccountSession[]>("/api/account-sessions") });
  async function change(path: string, method: string) {
    if (working || !await requestLeave()) return;
    setWorking(true);
    try { await api(path, method, method === "POST" ? {} : undefined); await onChanged(); }
    catch (error) { void message.error(error instanceof Error ? error.message : "账号操作失败，请重试。"); void sessions.refetch(); }
    finally { setWorking(false); }
  }
  const current = sessions.data?.find(session => session.userId === actor.userId);
  const items: MenuProps["items"] = [
    { type: "group", label: "已登录账号", children: sessions.isError ? [{ key: "retry", label: "账号列表加载失败，点击重试" }]
      : sessions.isPending ? [{ key: "loading", label: "正在读取账号…", disabled: true }]
      : sessions.data.map(session => ({ key: `account:${session.id}`, disabled: working || session.userId === actor.userId,
        label: <div className="account-option"><span><strong>{session.name || session.email}</strong><small>{session.email}</small></span>
          {session.userId === actor.userId && <span className="account-current">当前</span>}</div> })) },
    { type: "divider" },
    { key: "add", label: (sessions.data?.length ?? 0) >= 5 ? "已保留 5 个账号，请先退出一个" : "添加账号", icon: <UserOutlined/>,
      disabled: working || sessions.isPending || sessions.isError || (sessions.data?.length ?? 0) >= 5 },
    { key: "current-out", label: "退出当前账号", icon: <LogoutOutlined/>, danger: true, disabled: working || !current },
    { key: "all-out", label: "退出全部账号", icon: <LogoutOutlined/>, danger: true, disabled: working },
  ];
  async function select(key: string) {
    if (key === "retry") { void sessions.refetch(); return; }
    if (key === "add") {
      if (await requestLeave()) { onPrepare(); setAdding(true); }
    } else if (key === "current-out" && current) await change(`/api/account-sessions/${current.id}`, "DELETE");
    else if (key === "all-out") await change("/api/auth/sign-out", "POST");
    else if (key.startsWith("account:")) await change(`/api/account-sessions/${key.slice(8)}/activate`, "POST");
  }
  return <>
    {working && <Spin fullscreen/>}
    <Dropdown trigger={["click"]} placement="bottomRight" menu={{ items, onClick: ({ key }) => { void select(key); } }}
      onOpenChange={open => { if (open) void sessions.refetch(); }} styles={{ root: { maxWidth: "calc(100vw - 32px)" } }}>
      <Button className="account-switcher" type="text" icon={<UserOutlined/>} loading={working} disabled={working}
        aria-label="账号与切换" title={`${actor.name} (${actor.email})`}>
        <span className="account-switcher-name">{actor.name || actor.email}</span>
      </Button>
    </Dropdown>
    {adding && <AccountLoginDrawer api={api} onClose={() => setAdding(false)} onSignedIn={onChanged}/>}
  </>;
}
