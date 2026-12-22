import { failureMessage, translate, useT } from "@mothership/ui/i18n";
import { useState } from "react";
import { Alert, Button, Input, Modal, Select, Space, Table, Tag } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FailureText, usePermissions, PageHeader, TableDateTime } from "@mothership/ui";
import { admissionHelp, expired, workspaceFailure, workspaceStatus, type Api, type Member, type Workspace, type WorkspaceOptions } from "./types";
import { WorkspaceDetails } from "./workspace-details";
import { WorkspaceForm } from "./workspace-form";
export { RuntimePage } from "./runtime-page";
export { expired, workspaceFailure, workspaceStatus, type Workspace } from "./types";

type Action = "start" | "restart" | "stop" | "delete" | "retry";
const confirms = {
  get restart() { return [translate("sandboxes.restartWorkspace"), translate("sandboxes.runningTasksWillStopFilesOn")] as const; },
  get stop() { return [translate("common.stopWorkspace"), translate("sandboxes.runningTasksWillStopWorkspaceFiles")] as const; },
  get delete() { return [translate("sandboxes.removeWorkspace"), translate("sandboxes.permanentlyDeleteTheWorkspaceAndAll")] as const; },
};

/** Manages workspaces for a single organization, including retained and pending rows. */
export function SandboxesPage({ api, organizationId, memberId }: { api: Api; organizationId: string; memberId?: string | null }) {
  const t = useT();
  const permissions = usePermissions();
  const org = "/api/organizations/" + organizationId, base = org + "/sandboxes";
  const client = useQueryClient();
  const [form, setForm] = useState<Workspace | "new">();
  const [details, setDetails] = useState<string>();
  const [confirm, setConfirm] = useState<{ w: Workspace; action: keyof typeof confirms }>();
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const key = ["sandboxes", organizationId];
  const canAssign = !!permissions["workspace.assign"] && !!permissions["workspace.options"] && !!permissions["member.read"];
  const members = useQuery({ enabled: canAssign, queryKey: ["members", organizationId], queryFn: () => api<Member[]>(org + "/members") });
  const options = useQuery({ enabled: !!permissions["workspace.options"], queryKey: ["workspace-options", organizationId], queryFn: () => api<WorkspaceOptions>(org + "/workspace-options") });
  const items = useQuery({ queryKey: key, queryFn: () => api<Workspace[]>(base),
    refetchInterval: q => q.state.data?.some(w => w.operation) ? 2500 : 10000 });
  const refresh = () => Promise.all([client.invalidateQueries({ queryKey: key }), client.invalidateQueries({ queryKey: ["workspace-options", organizationId] })]);
  const command = useMutation({ mutationFn: ({ w, action }: { w: Workspace; action: Action }) =>
    api<Workspace | null>(base + "/" + w.id + (action === "delete" ? "" : "/" + action), action === "delete" ? "DELETE" : "POST"),
    onSuccess: async (result) => { setConfirm(undefined); if (result?.operation && result.error) setDetails(result.id); await refresh(); } });
  const assigned = new Set(items.data?.map(w => w.memberId));
  const candidates = members.data?.filter(m => m.active && !assigned.has(m.id)) ?? [];
  const poolName = (w: Workspace) => options.data?.pools.find(p => p.id === w.poolId)?.name ?? w.poolId ?? t("sandboxes.previousOwnershipUnknown");
  const shown = items.data?.filter(w => (filter === "all" || filter === (w.operation ? "pending" : w.retained ? "retained" : expired(w) ? "expired" : w.state)) &&
    (w.member?.name + " " + w.member?.email).toLowerCase().includes(search.trim().toLowerCase()));
  const selected = items.data?.find(w => w.id === details);
  const issue = items.error ?? options.error ?? members.error ?? (!confirm && command.error);
  const commandHelp = admissionHelp(command.error, options.data?.pools.find(p => p.id === command.variables?.w.poolId), true);
  function actions(w: Workspace) {
    const pending = !!w.operation || ["starting","stopping"].includes(w.state);
    const canManageRuntime = w.persistent && !!w.poolId;
    const active = w.member?.active;
    const canStart = permissions["workspace.start"] && (permissions["workspace.start"] !== "self" || w.memberId === memberId);
    function ask(action: keyof typeof confirms) { command.reset(); setConfirm({ w, action }); }
    return <Space size={8} wrap>
      {pending ? <><Button type="link" onClick={() => setDetails(w.id)}>{t("sandboxes.viewProgress")}</Button>
        {w.operation && w.error && permissions["workspace.retry"] && <Button type="link" onClick={() => command.mutate({ w, action: "retry" })}>{t("common.retry")}</Button>}</> : <>
        {active && canManageRuntime && !expired(w) && (w.state === "ready" ? <>
          {permissions["workspace.restart"] && <Button type="link" onClick={() => ask("restart")}>{t("sandboxes.restart")}</Button>}{permissions["workspace.stop"] && <Button type="link" onClick={() => ask("stop")}>{t("common.stop")}</Button>}</> :
          canStart && <Button type="link" onClick={() => command.mutate({ w, action: "start" })}>{w.retained ? t("common.restore") : w.state === "failed" ? t("common.retryStartup") : t("sandboxes.start")}</Button>)}
      </>}
      {permissions["workspace.update"] && permissions["workspace.options"] && (w.state !== "ready" || permissions["workspace.restart"]) && w.actions.edit && <Button type="link" disabled={!options.data} onClick={() => setForm(w)}>{expired(w) ? t("sandboxes.extendExpiry") : t("common.edit2")}</Button>}
      {w.actions.remove && permissions["workspace.delete"] && <Button type="link" danger onClick={() => ask("delete")}>{t("common.remove")}</Button>}
      {!pending && <Button type="link" onClick={() => setDetails(w.id)}>{t("sandboxes.diagnostics")}</Button>}
    </Space>;
  }
  return <section className="ms-page">
    <PageHeader title={t("common.memberWorkspaces")} description={t("sandboxes.assignRuntimesAndManageConfigurationLifecycle")}
      extra={canAssign && <Button type="primary" disabled={!options.data || !members.data || !items.data} onClick={() => setForm("new")}>{t("sandboxes.assignWorkspace")}</Button>}/>
    <div className="ms-toolbar"><Input allowClear className="identity-user-search" aria-label={t("sandboxes.searchMemberNameOrEmail")} placeholder={t("sandboxes.searchMemberNameOrEmail")} value={search} onChange={e => setSearch(e.target.value)}/>
      <Select aria-label={t("sandboxes.workspaceStatus")} value={filter} onChange={setFilter} options={Object.entries({ all:t("sandboxes.allWorkspaces"), ready:t("common.running"), stopped:t("sandboxes.stopped"), retained:t("common.retained"), pending:t("common.processing"), expired:t("common.expired") }).map(([value,label]) => ({ value,label }))}/></div>
    {issue && <Alert type="error" title={<FailureText failure={issue}/>} description={issue === command.error ? commandHelp : undefined}/>}
    <Table rowKey="id" scroll={{ x: 1120 }} dataSource={shown} loading={items.isPending} columns={[
      { title: t("common.member"), width: 205, render: (_,w) => <><strong>{w.member?.name ?? w.memberId}</strong><small className="ms-cell-note">{w.member?.email}</small>
        {!w.member?.active && <small className="ms-cell-note">{w.member?.removedAt ? (w.retained && !w.operation ? t("sandboxes.removedRestoreAfterRejoining") : t("sandboxes.removedFromOrganization")) : t("sandboxes.memberDisabled")}</small>}</> },
      { title: t("common.status"), width: 125, render: (_,w) => <><Tag color={w.error ? "error" : w.operation ? "processing" : w.state === "ready" && !expired(w) ? "success" : "default"}>{workspaceStatus(w)}</Tag>
        {w.error && <small className="ms-cell-note">{failureMessage(workspaceFailure(w))}</small>}</> },
      { title: t("sandboxes.pool"), render: (_,w) => poolName(w) }, { title: t("sandboxes.resources"), render: (_,w) => <>{w.cpu} {t("sandboxes.cores")} {w.memoryMb} MiB<small className="ms-cell-note">{t("sandboxes.reservedStorage")} {w.diskGb} GiB</small></> },
      { title: t("sandboxes.image"), dataIndex: "image" }, { title: t("sandboxes.expires"), width: 132, render: (_,w) => <TableDateTime value={w.expiresAt}/> },
      { title: t("common.actions"), fixed: "right", width: 136, render: (_,w) => <fieldset className="ms-row-actions" disabled={command.isPending}>{actions(w)}</fieldset> },
    ]}/>
    {form && options.data && <WorkspaceForm api={api} base={base} members={candidates} options={options.data} workspace={form === "new" ? undefined : form} onClose={() => setForm(undefined)}
      onSaved={result => { setForm(undefined); if (result.operation && result.error) setDetails(result.id); void refresh(); }}/>}
    {selected && <WorkspaceDetails workspace={selected} api={api} base={base} poolName={poolName(selected)} busy={command.isPending} onClose={() => setDetails(undefined)}
      onRetry={() => command.mutate({ w: selected, action: "retry" })}/>}
    {confirm && <Modal open title={confirms[confirm.action][0]} okText={confirms[confirm.action][0]} okButtonProps={{ danger: true }} confirmLoading={command.isPending}
      onOk={() => command.mutate({ w: confirm.w, action: confirm.action })} onCancel={() => { if (!command.isPending) { setConfirm(undefined); command.reset(); } }}>
      <p>{confirm.w.member?.name} · {confirms[confirm.action][1]}</p>{command.error && <Alert type="error" title={<FailureText failure={command.error}/>} description={commandHelp}/>}</Modal>}
  </section>;
}
