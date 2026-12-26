import { useState } from "react";
import { Alert, Button, Empty, Input, Select, Space, Spin, Typography } from "antd";
import { useQuery } from "@tanstack/react-query";
import { FailureText, type BrowserApi } from "@mothership/ui";
import { currentLanguage, useT } from "@mothership/ui/i18n";
import type { AuditEntry, Installation } from "../contracts";
import { ThemeUsage } from "./themes";
import { path } from "./management";

const actions = {
  "theme-allow": "auditThemeAllow", "theme-disallow": "auditThemeDisallow", "theme-default": "auditThemeDefault",
  "theme-default-cleared": "auditThemeClear", "theme-policy-revoked": "auditThemeRevoke",
  select: "auditSelect", reinstall: "auditReinstall", grant: "auditGrant", revoke: "auditRevoke", budget: "auditBudget",
  reset: "auditReset", denied: "auditDenied", provider: "auditProvider", background: "auditBackground", disable: "auditDisable",
  disabled: "auditDisabled", activate: "auditActivate", configure: "auditConfigure", uninstall: "auditUninstall", failed: "auditFailed",
  cleanup: "auditClean", "cleanup-failed": "auditCleanFailed",
  "runtime-cleaned": "auditRuntimeClean", "runtime-cleanup-failed": "auditRuntimeCleanFailed",
  "runtime-cleanup-retry": "auditCleanRetry", "worker-retry": "auditWorker",
} as const;

/** 查询仅针对当前安装。快照按当时的摘要打开，不把新版声明套在旧事件上。 */
export function Audit({ api, item }: { api: BrowserApi; item: Installation }) {
  const t = useT();
  const [filter, setFilter] = useState<Record<string, string>>({});
  const [page, setPage] = useState(1);
  function change(key: string, value?: string) {
    const next = { ...filter };
    if (value) next[key] = value;
    else delete next[key];
    setFilter(next);
    setPage(1);
  }
  function label(key: string) {
    return t(`extensions.${Object.hasOwn(actions, key) ? actions[key as keyof typeof actions] : "auditUnknown"}`);
  }
  const names = new Set(item.history.flatMap(h => Object.keys(h.manifest.features ?? {})));
  const endpoint = path + "/" + item.id + "/events?" + new URLSearchParams({ ...filter, page: String(page) });
  const log = useQuery({ queryKey: [path, endpoint], retry: false, gcTime: 0,
    queryFn: ({ signal }) => api<{ items: AuditEntry[]; more: boolean }>(endpoint, "GET", undefined, signal) });
  return <div className="console-ext-bindings">
    <Select allowClear aria-label={t("extensions.auditFeature")} placeholder={t("extensions.auditFeature")} options={[...names].map(value => ({ value }))} onChange={v => change("feature", v)}/>
    <Select allowClear aria-label={t("extensions.auditAction")} placeholder={t("extensions.auditAction")} options={Object.keys(actions).map(value => ({ value, label: label(value) }))} onChange={v => change("action", v)}/>
    <Input.Search allowClear maxLength={256} aria-label={t("extensions.auditActor")} placeholder={t("extensions.auditActor")} onSearch={v => change("actor", v.trim())}/>
    {log.isPending && <Spin/>}
    {log.error && <Alert type="error" title={<FailureText failure={log.error}/>}/>}
    {log.isSuccess && !log.data.items.length && <Empty description={t("extensions.auditEmpty")}/>}
    {log.isSuccess && log.data.items.map(event => {
      const d = event.details;
      const m = item.history.find(h => h.digest === event.digest)?.manifest;
      return <article key={event.id} className="console-ext-service">
        <Space wrap><strong>{label(event.action)}</strong>{m && "v" + m.version}
          <Typography.Text type="secondary">{new Date(event.at).toLocaleString(currentLanguage())}</Typography.Text></Space>
        <div>{event.actorId ?? t("extensions.auditSystem")}</div>
        {d?.theme && <div><ThemeUsage impact={d.theme.before}/> → <ThemeUsage impact={d.theme.after}/></div>}
        {m?.theme && event.digest && <Typography.Paragraph copyable>{event.digest}</Typography.Paragraph>}
        {!!d?.features?.length && <div>{t("extensions.featureTab")}{t("common.colon")}{d.features.join(t("common.listSeparator"))}</div>}
        <Space wrap>{d?.entry}{d?.modelId}{d?.provider}{d?.methods?.join(t("common.listSeparator"))}</Space>
        {d?.budget !== undefined && <div>{t("models.monthlyBudget")} {d.previous} → {d.budget} · {t(d.paused ? "extensions.auditPaused" : "extensions.auditRunning")}</div>}
        {d?.code && <FailureText failure={{ code: d.code, requestId: d.trace }}/>}
        {d?.reasons?.map(reason => <span key={reason}>{t(`extensions.${reason}`)}</span>)}
        {m?.features && <details><summary>{t("extensions.featureSnapshot")}</summary>
          <pre className="console-ext-schema">{JSON.stringify({ features: m.features, capabilities: m.capabilities, services: m.services }, null, 2)}</pre>
          <Typography.Paragraph copyable>{event.digest}</Typography.Paragraph></details>}
      </article>;
    })}
    <Space wrap><Button disabled={page === 1} onClick={() => setPage(page - 1)}>{t("extensions.auditPrev")}</Button>{page}
      <Button disabled={!log.isSuccess || !log.data.more} onClick={() => setPage(page + 1)}>{t("extensions.auditNext")}</Button></Space>
  </div>;
}
