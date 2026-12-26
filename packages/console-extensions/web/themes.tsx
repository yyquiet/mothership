import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Alert, Button, Form, Select, Space, Spin, Typography } from "antd";
import { useEffect, useState } from "react";
import { readApiData } from "@mothership/api/client";
import { safeThemeImageUrl, type VisualTheme } from "@mothership/ui/theme";
import { FailureText, WorkDrawer, type BrowserApi } from "@mothership/ui";
import { useT } from "@mothership/ui/i18n";
import { builtinForestKey, type ThemeImpact } from "../contracts";
import { path } from "./management";

export const themePath = `${path}/theme`;
const policyPath = `${themePath}/policy`;
type ThemeChoice = { key: string; name: string };
type ThemeSelection = { defaultKey: string | null; selectedKey: string | null; preferenceUnavailable?: boolean; choices: ThemeChoice[]; digest?: string; theme: VisualTheme | null };
type ThemePolicy = { defaultKey: string | null; allowedKeys: string[]; choices: ThemeChoice[]; revision: number };

function useThemeLabel() {
  const t = useT();
  return ({ key, name }: ThemeChoice) => key === builtinForestKey ? t("common.builtinForest") : `${name} · ${key}`;
}

// Browser focus and visibility usually arrive together. A save or restart must supersede an older read.
export async function refreshTheme(client: QueryClient) {
  // TanStack reuses the in-flight request for a query without initial data, even on invalidation.
  await client.cancelQueries({ queryKey: [themePath] });
  await client.invalidateQueries({ queryKey: [themePath] });
}

function useThemeRefresh() {
  const client = useQueryClient();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => { clearTimeout(timer); void refreshTheme(client); };
    const resume = () => {
      clearTimeout(timer);
      if (!document.hidden) timer = setTimeout(refresh, 50);
    };
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("mothership:appearance-change", refresh);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("mothership:appearance-change", refresh);
    };
  }, [client]);
}

// Bound optional reads even when the network never returns response headers.
const themeReadSignal = (signal: AbortSignal) => AbortSignal.any([signal, AbortSignal.timeout(1500)]);

/** Public login and invitation styling cannot renew a session or hold up an account change. */
export function useLoginTheme() {
  const theme = useQuery({ queryKey: [themePath, "login"], retry: false, gcTime: 0, refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => readApiData<VisualTheme | null>(await fetch(`${themePath}/login`, {
      credentials: "omit", redirect: "error", cache: "no-store", signal: themeReadSignal(signal),
    })) });
  useThemeRefresh();
  return theme.isError ? undefined : theme.data ?? undefined;
}

/** Mounted in the account's own query client. A refresh never repeats a selection write. */
export function useMemberTheme(api: BrowserApi) {
  const themeLabel = useThemeLabel();
  const client = useQueryClient();
  const selection = useQuery({ queryKey: [themePath], gcTime: 0, retry: false, refetchOnWindowFocus: false,
    queryFn: async ({ signal }): Promise<ThemeSelection> => {
      // A new account gets a new QueryClient. Never reuse a snapshot after a failed read.
      const state = client.getQueryState<ThemeSelection>([themePath]);
      const prior = state?.status === "success" ? state.data : undefined;
      const digest = prior?.theme && prior.digest;
      const url = digest ? `${themePath}?digest=${encodeURIComponent(digest)}` : themePath;
      const { unchanged, ...next } = await api<ThemeSelection & { unchanged?: boolean }>(url, "GET", undefined, themeReadSignal(signal));
      if (unchanged && digest && digest === next.digest &&
        (prior.selectedKey ?? prior.defaultKey) === (next.selectedKey ?? next.defaultKey))
        return { ...next, theme: prior.theme };
      return next;
    } });
  useThemeRefresh();
  const save = useMutation({ mutationFn: (key: string | null) => api(themePath, "PUT", { key }),
    onSettled: () => refreshTheme(client) });
  const active = selection.isError ? undefined : selection.data;
  return {
    theme: active?.theme ?? undefined, error: save.error, dismiss: save.reset,
    picker: {
      themes: active?.choices.map(choice => ({ key: choice.key, name: themeLabel(choice) })),
      selected: active?.selectedKey, preferenceUnavailable: active?.preferenceUnavailable, saving: save.isPending,
      onSelect: (key: string | null) => { if (!save.isPending && (key !== active?.selectedKey || active?.preferenceUnavailable)) save.mutate(key); } },
  };
}

function EditPolicy({ api, initial, close }: { api: BrowserApi; initial: ThemePolicy; close: () => void }) {
  const t = useT();
  const client = useQueryClient();
  // Freeze the revision together with its values. Never apply a draft against a silently refreshed baseline.
  const [base] = useState(initial);
  const [defaultKey, setDefault] = useState(base.defaultKey);
  const [allowedKeys, setAllowed] = useState(base.allowedKeys);
  const [stale, setStale] = useState(false);
  const themeLabel = useThemeLabel();
  const options = base.choices.map(choice => ({ label: themeLabel(choice), value: choice.key }));
  const optionRender = ({ label }: { label?: React.ReactNode }) => <span className="console-theme-choice">{label}</span>;
  const inactiveDefault = base.defaultKey && !options.some(option => option.value === base.defaultKey)
    ? [{ label: `${base.defaultKey}${t("common.disabled2")}`, value: base.defaultKey }]
    : [];
  const defaultOptions = [{ label: t("common.builtinForest"), value: "" }, ...inactiveDefault, ...options.filter(option => option.value !== builtinForestKey)];
  const inactive = [...new Set([...base.allowedKeys, ...(base.defaultKey ? [base.defaultKey] : [])])]
    .filter(key => !options.some(option => option.value === key));
  const dirty = defaultKey !== base.defaultKey || allowedKeys.length !== base.allowedKeys.length ||
    allowedKeys.some(key => !base.allowedKeys.includes(key));
  const save = useMutation({ mutationFn: () => api(policyPath, "PUT", { defaultKey, allowedKeys, revision: base.revision }),
    onSuccess: () => {
      void refreshTheme(client);
      void client.invalidateQueries({ queryKey: [path] });
      close();
    },
    onError: error => {
      if ("code" in error && error.code === "EXTENSION_STATE_CHANGED") {
        setStale(true);
        void refreshTheme(client);
        // Refresh in the background so a stalled GET never traps the expired draft drawer.
        for (const key of [policyPath, path]) void client.invalidateQueries({ queryKey: [key] });
      }
    } });
  return <WorkDrawer open title={t("extensions.themePolicy")} dirty={dirty && !stale} onClose={close}
    submitting={save.isPending} submitButtonProps={{ disabled: !dirty || stale }} onSubmit={() => { if (!stale) save.mutate(); }}>
    <Form layout="vertical" disabled={save.isPending || stale}>
      {inactive.length > 0 && <Alert showIcon type="warning" title={t("extensions.themeInactive", { keys: inactive.join(t("common.listSeparator")) })}/>}
      <Form.Item label={t("extensions.themeDefault")}>
        <Select aria-label={t("extensions.themeDefault")} value={defaultKey ?? ""} options={defaultOptions} optionRender={optionRender}
          onChange={key => setDefault(key || null)}/>
      </Form.Item>
      <Form.Item label={t("extensions.themeChoices")} extra={t("extensions.themeChoicesHelp")}>
        <Select mode="multiple" allowClear aria-label={t("extensions.themeChoices")} value={allowedKeys} options={options} optionRender={optionRender} onChange={setAllowed}/>
      </Form.Item>
      {save.error && <Alert type="error" showIcon title={<FailureText failure={save.error}/>}/>}
    </Form>
  </WorkDrawer>;
}

export function ThemeSettings({ api, disabled }: { api: BrowserApi; disabled: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return <>
    <Button disabled={disabled} onClick={() => setOpen(true)}>{t("extensions.themePolicy")}</Button>
    {open && <PolicyLoader api={api} close={close}/>}
  </>;
}

function PolicyLoader({ api, close }: { api: BrowserApi; close: () => void }) {
  const t = useT();
  const policy = useQuery({ queryKey: [policyPath], gcTime: 0, refetchOnWindowFocus: false,
    queryFn: ({ signal }) => api<ThemePolicy>(policyPath, "GET", undefined, signal) });
  if (policy.data && policy.isFetchedAfterMount) return <EditPolicy api={api} initial={policy.data} close={close}/>;
  return <WorkDrawer open title={t("extensions.themePolicy")} onClose={close} footer={null}>
    {policy.error ? <Alert type="error" title={<FailureText failure={policy.error}/>}
      action={<Button onClick={() => void policy.refetch()}>{t("common.retry")}</Button>}/> : <Spin/>}
  </WorkDrawer>;
}

export function ThemeUsage({ impact }: { impact: ThemeImpact }) {
  const t = useT();
  return <span>{[
    t("extensions.themeRevision", { revision: impact.revision }),
    t(impact.isDefault ? "extensions.themeCurrentDefault" : "extensions.themeNotDefault"),
    t(impact.allowed ? "extensions.themeSelectable" : "extensions.themeUnavailable"),
    t("extensions.themePreferenceCount", { count: impact.selections }),
  ].join(" · ")}</span>;
}

/** Only a validated projection is previewed. No global styles, external paths or real customer records. */
export function ThemePreview({ theme }: { theme: VisualTheme }) {
  const t = useT();
  const previewScene = safeThemeImageUrl(theme.assets?.scene);
  const previewAssets = Object.entries(theme.assets ?? {}).flatMap(([key, src]) => {
    const safe = key === "scene" ? undefined : safeThemeImageUrl(src);
    return safe ? [[key, safe] as const] : [];
  });
  return <Space orientation="vertical" className="ms-full-width">
    <Typography.Text type="secondary">{t("extensions.themePreview")}</Typography.Text>
    {[theme.light, theme.dark].map((palette, i) => <div key={i} className="console-theme-preview"
      style={{ backgroundColor: palette.paper, color: palette.ink, borderRadius: theme.metrics.cardRadius, padding: theme.metrics.spacing }}>
      <strong>{i ? t("common.dark") : t("common.light")}</strong>
      <span style={{ backgroundColor: palette.brand, color: palette["on-brand"], borderRadius: theme.metrics.radius }}>{t("common.save")}</span>
      {previewScene && <img src={previewScene} alt=""/>}
    </div>)}
    <Space wrap>{previewAssets.map(([key, src]) =>
      <img key={key} alt={key} src={src} width={56} height={56} style={{ objectFit: "contain" }}/>)}</Space>
    <div>{[t("common.visualTheme"), theme.targets?.login && t("extensions.themeLogin"),
      theme.targets?.workbench && t("extensions.themeWorkbench")].filter(Boolean).join(t("common.listSeparator"))}</div>
  </Space>;
}
