import { useEffect, useRef, useState } from "react";
import { App } from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { usePageLeaveGuard } from "@mothership/ui";
import { ApiError, request } from "./api";
import { subscribeAccountChanges } from "./account-events";
import { readNavigationPreferences, type Page } from "./console-navigation";

/** Public identity snapshot used by the console and its account menu. */
export type AccountActor = { userId: string; email: string; name: string; platformAdmin: boolean };

/** Holds an old tab's unsaved view until it can accept the browser's newly authenticated identity. */
export function useAccountIdentity() {
  const client = useQueryClient(), navigate = useNavigate();
  const { message } = App.useApp();
  const { requestLeave } = usePageLeaveGuard();
  const query = useQuery({ queryKey: ["me"], queryFn: () => request<AccountActor | null>("/api/me"), retry: false });
  const observed = query.error instanceof ApiError && query.error.status === 401 ? null : query.data;
  const [accepted, setAccepted] = useState<AccountActor | null>();
  const [blocked, setBlocked] = useState(false);
  const deciding = useRef(false), manual = useRef(false);

  async function refresh() {
    manual.current = true;
    try {
      const next = await request<AccountActor>("/api/me").catch(error => {
        if (error instanceof ApiError && error.status === 401) return null;
        throw error;
      });
      client.setQueryData(["me"], next);
      setAccepted(next); setBlocked(false);
      let destination: Page = "/workbench";
      try { if (next) destination = readNavigationPreferences(localStorage, next.userId).lastPage ?? "/workbench"; } catch { /* Use a permitted default if storage is unavailable. */ }
      await navigate({ to: destination, replace: true, ignoreBlocker: true });
    } finally { manual.current = false; }
  }
  async function acceptObserved() {
    if (deciding.current || manual.current) return;
    deciding.current = true;
    try {
      if (await requestLeave({ title: "登录账号已在其他标签页变更", content: "本页还有未保存的输入。继续切换将放弃这些输入；也可以先保留本页，查看并复制内容。原账号页面不能继续提交。",
        okText: "放弃修改并切换", cancelText: "保留本页输入" })) await refresh();
    }
    catch (error) { void message.error(error instanceof Error ? error.message : "账号同步失败，请重试。"); }
    finally { deciding.current = false; }
  }
  useEffect(() => subscribeAccountChanges(() => { void client.invalidateQueries({ queryKey: ["me"], exact: true }); }), [client]);
  useEffect(() => {
    if (query.isPending || manual.current) return;
    if (observed === undefined) return;
    if (accepted === undefined || accepted?.userId === observed?.userId) { setAccepted(observed); setBlocked(false); return; }
    setBlocked(true);
    void acceptObserved();
  }, [observed, query.isPending, accepted?.userId]);
  return { actor: accepted, blocked, nextName: observed?.name || observed?.email, refresh, acceptObserved, error: query.error };
}
