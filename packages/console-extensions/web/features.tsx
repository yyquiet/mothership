import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Collapse, Empty, Space, Tag, Typography } from "antd";
import { usePermissions, WorkDrawer, type BrowserApi } from "@mothership/ui";
import { currentLanguage, useT } from "@mothership/ui/i18n";
import { featureDependencies } from "@mothership/console-sdk/web";
import { extensionText, type Candidate, type FeatureIssue, type FeatureReport, type Installation } from "../contracts";
import { addedStoragePermissions, expandedOperations, manifestOf, path } from "./management";
import { ServiceSettings } from "./service-settings";

type Manifest = Candidate["manifest"];
type Repair = "models" | "budget" | "scheduler";
export type Repairs = (kind: Repair, id: string) => React.ReactNode;

function name(m: Manifest, key: string) {
  return extensionText(m.locales, currentLanguage(), "features." + key, m.features?.[key]?.name ?? key);
}

function description(m: Manifest, key: string) {
  const fallback = m.features?.[key].description;
  return fallback && <div>{extensionText(m.locales, currentLanguage(), "features." + key + ".description", fallback)}</div>;
}

function entries(m: Manifest, key: string) {
  const result: string[] = [];
  for (const area of ["operations", "pages", "slots", "schedules", "resources"] as const)
    for (const entry of m[area] ?? []) if (entry.feature === key) result.push(area + "." + entry.key);
  for (const [alias, offer] of Object.entries(m.services?.provides ?? {})) if (offer.feature === key) result.push("services." + alias);
  return result;
}

/** 升级时同一功能新增任务也是新的使用场景，不能只比较包级能力名称。 */
export function FeatureChanges({ previous, next }: { previous?: Manifest; next: Manifest }) {
  const t = useT();
  const before = featureDependencies(previous?.features);
  const changes = Object.entries(featureDependencies(next.features)).flatMap(([key, deps]) => {
    const linked = entries(next, key);
    const old = previous ? entries(previous, key) : [];
    const added = linked.some(entry => !old.includes(entry));
    const changed = deps.filter(d => {
      if (added || !before[key]?.some(p => p.key === d.key && p.optional === d.optional)) return true;
      const alias = d.key.split(".")[1];
      if (d.key.startsWith("models.")) return previous?.capabilities?.models?.[alias]?.stream !== next.capabilities?.models?.[alias]?.stream;
      if (d.key.startsWith("services.")) return JSON.stringify(previous?.services?.consumes?.[alias]) !== JSON.stringify(next.services?.consumes?.[alias]);
      return false;
    });
    if (!changed.length) return [];
    return <div key={key}><strong>{name(next, key)}</strong> · {changed.map(d => d.key).join(t("common.listSeparator"))}
      {description(next, key)}{linked.join(t("common.listSeparator"))}</div>;
  });
  for (const { entry, added } of expandedOperations(previous, next)) {
    changes.push(<div key={entry}><strong>{entry}</strong> · {added.join(t("common.listSeparator"))}</div>);
  }
  for (const { space, added, entries } of addedStoragePermissions(previous, next)) {
    changes.push(<div key={"storage." + space + ":" + added.join(",")}>
      <strong>{t("extensions.storageExpanded", { space, permissions: added.map(action =>
        t(action === "read" ? "extensions.fileRead" : action === "write" ? "extensions.fileWrite" : "extensions.fileDelete")
      ).join(t("common.listSeparator")) })}</strong>
      {!!entries.length && <div>{t("extensions.featureImpact")}{t("common.colon")}{entries.join(t("common.listSeparator"))}</div>}
    </div>);
  }
  return changes.length ? <Alert className="console-ext-break" showIcon type="warning" title={t("extensions.featureUpgrade")} description={changes}/> : null;
}

export function FeatureCounts({ item, open }: { item: Installation; open?: () => void }) {
  const t = useT();
  const list = Object.values(item.features ?? {});
  const blocked = list.filter(r => r.status === "blocked").length;
  const degraded = list.filter(r => r.status === "degraded").length;
  const unconfirmed = list.filter(r => r.status === "unconfirmed").length;
  const summary = [blocked && t("extensions.featureBlocked", { count: blocked }), degraded && t("extensions.featureDegraded", { count: degraded }),
    unconfirmed && t("extensions.featureUnconfirmed", { count: unconfirmed })].filter(Boolean);
  if (open) return summary.length ? <Button type="link" onClick={open}>{summary.join(t("common.listSeparator"))}</Button> : null;
  return list.length ? <span role="status">{[t("extensions.featureAvailable", { count: list.length - blocked - degraded - unconfirmed }), ...summary].join(t("common.listSeparator"))}</span> : null;
}

export function Features({ api, item, repair, refresh, disabled, scheduling }: {
  api: BrowserApi; item: Installation; repair?: Repairs; refresh(): void; disabled: boolean; scheduling: boolean;
}) {
  const t = useT();
  const permissions = usePermissions();
  const [panel, setPanel] = useState<Repair>();
  const client = useQueryClient();
  // 修复面板复用业务包原有表单。保存后只失效读查询，不重放操作或重建页面。
  useEffect(() => {
    if (!panel) return;
    return client.getMutationCache().subscribe(event => {
      if (event.type !== "updated" || event.action.type !== "success") return;
      void client.invalidateQueries({ queryKey: [path] });
      void client.invalidateQueries({ queryKey: ["extension-catalog"] });
    });
  }, [client, panel]);
  const m = manifestOf(item);
  if (!m?.features) return <Empty description={t("extensions.noFeatures")} />;
  const graph = item.features ? undefined : featureDependencies(m.features);
  const titles = { models: t("common.modelGateway"), budget: t("models.extensionBudgets"), scheduler: t("extensions.openScheduler") };
  function action(issue: FeatureIssue) {
    if (issue.startsWith("service") || issue === "backgroundDenied") return permissions["extension.manage"] &&
      <ServiceSettings api={api} disabled={disabled} refresh={refresh}/>;
    if (!repair || issue === "spendUnconfirmed" || issue === "modelStateUnconfirmed") return;
    const kind = issue === "schedulerOff" ? scheduling && permissions["scheduler.read"] && permissions["scheduler.manage"] && "scheduler" :
      issue.startsWith("budget") ? permissions["budget.read"] &&
        (permissions["budget.update"] || (issue === "budgetEmpty" && permissions["budget.reset"])) && "budget" :
      issue === "storageDown" ? undefined : permissions["model.read"] && (permissions["model.grant"] || permissions["model.enable"]) && "models";
    return kind && <Button type="link" onClick={() => setPanel(kind)}>{titles[kind]}</Button>;
  }
  const rows = Object.keys(m.features).map(key => {
    const report = item.features?.[key];
    const deps: FeatureReport["dependencies"] = report?.dependencies ?? graph?.[key]?.map(d => ({ ...d, issues: [] })) ?? [];
    const linked = entries(m, key);
    const status = report?.status;
    return { key, label: <strong>{name(m, key)}</strong>,
      extra: status && <Tag color={status === "available" ? "success" : status === "blocked" ? "error" : "warning"}>{t(`extensions.${status}`)}</Tag>,
      children: <div className="console-ext-bindings">
        {description(m, key)}
        {!!linked.length && <Typography.Text type="secondary">{t("extensions.featureImpact")}{t("common.colon")}{linked.join(t("common.listSeparator"))}</Typography.Text>}
        {!deps.length && <span>{t("extensions.featureNone")}</span>}
        {deps.map(d => {
          const [kind, alias] = d.key.split(".");
          const purpose = kind === "models" ? m.capabilities?.models?.[alias]?.purpose : kind === "storage" ? m.capabilities?.storage?.[alias]?.purpose :
            kind === "scheduler" ? m.capabilities?.scheduler?.purpose : m.services?.consumes?.[alias]?.contract;
          return <div key={d.key}>
            <Space wrap><strong>{d.key}</strong><Tag>{t(d.optional ? "extensions.featureOptional" : "extensions.featureRequired")}</Tag></Space>
            {purpose && <div>{extensionText(m.locales, currentLanguage(), "capabilities." + d.key + ".purpose", purpose)}</div>}
            {d.issues.map(issue => <Space key={issue} wrap><Typography.Text type="warning">{t(`extensions.${issue}`)}</Typography.Text>{action(issue)}</Space>)}
            {!!(d.affectedTasks?.length || d.disabledTasks?.length) && <div>{t("extensions.affectedTasks", {
              tasks: (d.affectedTasks ?? d.disabledTasks)!.join(t("common.listSeparator")),
            })}</div>}
          </div>;
        })}
      </div> };
  });
  return <div className="console-ext-bindings">
    <Space wrap><FeatureCounts item={item}/><Button disabled={disabled} onClick={refresh}>{t("extensions.featureRefresh")}</Button></Space>
    {!item.features && <Alert type="info" title={t("extensions.featureInactive")} />}
    <Collapse defaultActiveKey={rows.filter(r => item.features?.[r.key] && item.features[r.key].status !== "available").map(r => r.key)} items={rows}/>
    {panel && <WorkDrawer open title={titles[panel]} size={1120} footer={null} onClose={() => { setPanel(undefined); refresh(); }}>
      {repair?.(panel, item.id)}
    </WorkDrawer>}
  </div>;
}
