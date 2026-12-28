import { FailureText } from "@mothership/ui";
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Collapse, Empty, Space, Tag, Typography } from "antd";
import { usePermissions, WorkDrawer } from "@mothership/ui";
import { currentLanguage, useT } from "@mothership/ui/i18n";
import { entryDependencies } from "@mothership/console-sdk/web";
import { extensionText, type Candidate, type EntryIssue, type EntryReport, type Installation } from "../contracts";
import { addedStoragePermissions, expandedOperations, manifestOf, path } from "./management";

type Manifest = Candidate["manifest"];
type Repair = "models" | "budget" | "scheduler";
export type Repairs = (kind: Repair, id: string) => React.ReactNode;

export function EntryChanges({ previous, next }: { previous?: Manifest; next: Manifest }) {
  const t = useT();
  const actionLabels = {
    read: t("extensions.fileRead"), write: t("extensions.fileWrite"), delete: t("extensions.fileDelete"),
    transfers: t("extensions.fileTransfers"), readAll: t("extensions.fileReadAll"),
  };
  const before = previous ? entryDependencies(previous) : {};
  const changes = Object.entries(entryDependencies(next)).flatMap(([key, deps]) => {
    const changed = deps.filter(d => {
      if (!before[key]?.some(p => p.key === d.key && p.optional === d.optional)) return true;
      const alias = d.key.split(".")[1];
      if (d.key.startsWith("services.")) return JSON.stringify(previous?.services?.consumes?.[alias]) !== JSON.stringify(next.services?.consumes?.[alias]);
      return false;
    });
    if (!changed.length) return [];
    return <div key={key}><strong>{key}</strong> · {changed.map(d =>
      <Tag key={d.key}>{d.key} · {t(d.optional ? "extensions.entryOptional" : "extensions.entryRequired")}</Tag>)}</div>;
  });
  for (const { entry, added } of expandedOperations(previous, next)) {
    changes.push(<div key={"access." + entry}><strong>{entry}</strong> · {added.join(t("common.listSeparator"))}</div>);
  }
  for (const { space, added, entries } of addedStoragePermissions(previous, next)) {
    changes.push(<div key={"storage." + space + ":" + added.join(",")}>
      <strong>{t("extensions.storageExpanded", { space, permissions: added.map(action => actionLabels[action]).join(t("common.listSeparator")) })}</strong>
      {!!entries.length && <div>{t("extensions.entryImpact")}{t("common.colon")}{entries.join(t("common.listSeparator"))}</div>}
    </div>);
  }
  return changes.length ? <Alert className="console-ext-break" showIcon type="warning" title={t("extensions.entryUpgrade")} description={changes}/> : null;
}

export function EntryCounts({ item, open }: { item: Installation; open?: () => void }) {
  const t = useT();
  const list = Object.values(item.entryStates ?? {});
  const blocked = list.filter(r => r.status === "blocked").length;
  const degraded = list.filter(r => r.status === "degraded").length;
  const unconfirmed = list.filter(r => r.status === "unconfirmed").length;
  const summary = [blocked && t("extensions.entryBlocked", { count: blocked }), degraded && t("extensions.entryDegraded", { count: degraded }),
    unconfirmed && t("extensions.entryUnconfirmed", { count: unconfirmed })].filter(Boolean);
  if (open) return summary.length ? <Button type="link" onClick={open}>{summary.join(t("common.listSeparator"))}</Button> : null;
  return list.length ? <span role="status">{[t("extensions.entryAvailable", { count: list.length - blocked - degraded - unconfirmed }), ...summary].join(t("common.listSeparator"))}</span> : null;
}

export function Entries({ item, repair, refresh, disabled, scheduling }: {
  item: Installation; repair?: Repairs; refresh(): void; disabled: boolean; scheduling: boolean;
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
  if (!m) return <Empty description={t("extensions.noEntries")} />;
  const graph = entryDependencies(m);
  const titles = { models: t("common.modelGateway"), budget: t("models.extensionBudgets"), scheduler: t("extensions.openScheduler") };
  function action(issue: EntryIssue) {
    if (issue.startsWith("service") || issue === "backgroundDenied") return;
    if (!repair || issue === "spendUnconfirmed" || issue === "modelStateUnconfirmed") return;
    const kind = issue === "schedulerOff" ? scheduling && permissions["scheduler.read"] && permissions["scheduler.manage"] && "scheduler" :
      issue.startsWith("budget") ? permissions["budget.read"] &&
        (permissions["budget.update"] || (issue === "budgetEmpty" && permissions["budget.reset"])) && "budget" :
      issue === "storageDown" ? undefined : permissions["model.read"] && (permissions["model.grant"] || permissions["model.enable"]) && "models";
    return kind && <Button type="link" onClick={() => setPanel(kind)}>{titles[kind]}</Button>;
  }
  const rows = Object.keys(graph).map(key => {
    const report = item.entryStates?.[key];
    const deps: EntryReport["dependencies"] = report?.dependencies ?? graph[key].map(d => ({ ...d, issues: [] }));
    const status = report?.status;
    return { key, label: <strong>{key}</strong>,
      extra: status && <Tag color={status === "available" ? "success" : status === "blocked" ? "error" : "warning"}>{t(`extensions.${status}`)}</Tag>,
      children: <div className="console-ext-bindings">
        {!deps.length && <span>{t("extensions.entryNone")}</span>}
        {deps.map(d => {
          const [kind, alias] = d.key.split(".");
          const purpose = kind === "storage" ? m.capabilities?.storage?.[alias]?.purpose :
            kind === "services" ? m.services?.consumes?.[alias]?.contract : undefined;
          return <div key={d.key}>
            <Space wrap><strong>{d.key}</strong><Tag>{t(d.optional ? "extensions.entryOptional" : "extensions.entryRequired")}</Tag></Space>
            {purpose && <div>{extensionText(m.locales, currentLanguage(), "capabilities." + d.key + ".purpose", purpose)}</div>}
            {d.issues.map(issue => <Space key={issue} wrap><Typography.Text type="warning">{t(`extensions.${issue}`)}</Typography.Text>{action(issue)}</Space>)}
          </div>;
        })}
      </div> };
  });
  return <div className="console-ext-bindings">
    <Space wrap><EntryCounts item={item}/><Button disabled={disabled} onClick={refresh}>{t("extensions.entryRefresh")}</Button></Space>
    {item.services?.map((s, index) => <div key={index}>{s.contract} · {s.provider}
      {s.diagnostic && <FailureText failure={{ code: s.diagnostic.code, details: { params: s.diagnostic.params } }} />}</div>)}
    {!item.entryStates && <Alert type="info" title={t("extensions.entryInactive")} />}
    <Collapse defaultActiveKey={rows.filter(r => item.entryStates?.[r.key] && item.entryStates[r.key].status !== "available").map(r => r.key)} items={rows}/>
    {panel && <WorkDrawer open title={titles[panel]} size={1120} footer={null} onClose={() => { setPanel(undefined); refresh(); }}>
      {repair?.(panel, item.id)}
    </WorkDrawer>}
  </div>;
}
