import { errorMessage, translatedText, useT } from "@mothership/ui/i18n";
import { useEffect, useRef, useState } from "react";
import { App } from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type Permissions, usePageLeaveGuard } from "@mothership/ui";
import { ApiError, request } from "./api";
import { subscribeAccountChanges } from "./account-events";
import { readNavigationPreferences, type Page } from "./console-navigation";
import { createIdentitySynchronizer } from "./identity-sync";

/** Public identity snapshot used by the console and its account menu. */
export type AccountActor = { userId: string; email: string; name: string; permissions: Permissions; platformRoles: { key: string; name: string }[] };

/** Holds an old tab's unsaved view until it can accept the browser's newly authenticated identity. */
export function useAccountIdentity(recoverOnStartup = false) {
  const t = useT();
  const client = useQueryClient(), navigate = useNavigate();
  const { message } = App.useApp();
  const { requestLeave } = usePageLeaveGuard();
  const [synchronizer] = useState(() => createIdentitySynchronizer(client, async signal => {
    try { return await request<AccountActor>("/api/me", "GET", undefined, signal); }
    catch (error) { if (error instanceof ApiError && error.status === 401) return null; throw error; }
  }));
  // A reload during a process restart can reach the static shell before the identity endpoint.
  const query = useQuery({
    ...synchronizer.query,
    refetchInterval: 60_000,
    retry: (count, error) => recoverOnStartup && count < 15 && client.getQueryData(synchronizer.query.queryKey) === undefined &&
      (!(error instanceof ApiError) || error.status >= 500),
    retryDelay: 2_000,
  });
  const observed = query.data;
  const [accepted, setAccepted] = useState<AccountActor | null>();
  const [blocked, setBlocked] = useState(false);
  const deciding = useRef(false), manual = useRef(false);

  async function refresh(restoreDestination = true) {
    manual.current = true;
    try {
      const next = await synchronizer.refresh();
      setAccepted(next); setBlocked(false);
      let destination: Page = "/workbench";
      try { if (next) destination = readNavigationPreferences(localStorage, next.userId).lastPage ?? "/workbench"; } catch { /* Use a permitted default if storage is unavailable. */ }
      if (restoreDestination) await navigate({ to: destination, replace: true, ignoreBlocker: true });
    } finally { manual.current = false; }
  }
  async function acceptObserved() {
    if (deciding.current || manual.current) return;
    deciding.current = true;
    try {
      if (await requestLeave({ title: translatedText("console.accountChangedInAnotherTab"), content: translatedText("console.switchingWillDiscardUnsavedInputYou"),
        okText: translatedText("console.discardAndSwitch"), cancelText: translatedText("console.keepMyInput") })) await refresh();
    }
    catch (error) { void message.error(error instanceof Error ? errorMessage(error) : t("console.couldNotSyncAccountsTryAgain")); }
    finally { deciding.current = false; }
  }
  useEffect(() => subscribeAccountChanges(synchronizer.changed), [synchronizer]);
  useEffect(() => {
    if (query.isPending || manual.current) return;
    if (observed === undefined) return;
    if (accepted === undefined || accepted?.userId === observed?.userId) { setAccepted(observed); setBlocked(false); return; }
    setBlocked(true);
    void acceptObserved();
  }, [observed, query.isPending, accepted?.userId]);
  return { actor: accepted, blocked, nextName: observed?.name || observed?.email, refresh: () => refresh(),
    signIn: () => refresh(false), acceptObserved, error: query.error };
}
