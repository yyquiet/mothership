import { translate, useT } from "@mothership/ui/i18n";
import { useState } from "react";
import { Alert, Button, Descriptions, Input, Modal, Select, Space } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FailureText, usePermissions, PageHeader, ResourceActions, ResourceBrowser, useResourceSnapshot, ResourceInspector, ResourceRowContent, ResourceSection, SearchOutlined, StatusBadge, TableDateTime } from "@mothership/ui";
import { admissionHelp, expired, matchesWorkspaceStatus, workspaceFailure, workspaceStatus, workspaceStatusFilters, workspaceStatusTone, type Api, type Member, type Workspace, type WorkspaceOptions, type WorkspaceStatusFilter } from "./types";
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
export function SandboxesPage({ api, organizationId, memberId, organizationName }: {
  api: Api; organizationId: string; memberId?: string | null; organizationName?: string;
}) {
  const t = useT();
  const permissions = usePermissions();
  const org = "/api/organizations/" + organizationId, base = org + "/sandboxes";
  const client = useQueryClient();
  const [form, setForm] = useState<Workspace | "new">();
  const [details, setDetails] = useState<string>();
  const [confirm, setConfirm] = useState<{ w: Workspace; action: keyof typeof confirms }>();
  const [filter, setFilter] = useState<WorkspaceStatusFilter>("all");
  const [search, setSearch] = useState("");
  const key = ["sandboxes", organizationId];
  const canAssign = !!permissions["workspace.assign"] && !!permissions["workspace.options"] && !!permissions["member.read"];
  const members = useQuery({ enabled: canAssign, queryKey: ["members", organizationId], queryFn: () => api<Member[]>(org + "/members") });
  const options = useQuery({ enabled: !!permissions["workspace.options"], queryKey: ["workspace-options", organizationId], queryFn: () => api<WorkspaceOptions>(org + "/workspace-options") });
  const items = useQuery({ queryKey: key, queryFn: () => api<Workspace[]>(base),
    refetchInterval: q => q.state.data?.some(w => w.operation) ? 2500 : 10000 });
  const { data: workspaces } = useResourceSnapshot(items, client, key);
  const unavailable = items.isError && !workspaces;
  const refresh = () => Promise.all([client.invalidateQueries({ queryKey: key }), client.invalidateQueries({ queryKey: ["workspace-options", organizationId] })]);
  const command = useMutation({ mutationFn: ({ w, action }: { w: Workspace; action: Action }) =>
    api<Workspace | null>(base + "/" + w.id + (action === "delete" ? "" : "/" + action), action === "delete" ? "DELETE" : "POST"),
    onSuccess: async (result) => { setConfirm(undefined); if (result?.operation && result.error) setDetails(result.id); await refresh(); } });
  const assigned = new Set(workspaces?.map(w => w.memberId));
  const candidates = members.data?.filter(m => m.active && !assigned.has(m.id)) ?? [];
  const poolName = (w: Workspace) => options.data?.pools.find(p => p.id === w.poolId)?.name ?? w.poolId ?? t("sandboxes.previousOwnershipUnknown");
  const query = search.trim().toLocaleLowerCase();
  const filtering = !!query || filter !== "all";
  const emptyText = unavailable ? <FailureText failure={items.error}/>
    : filtering ? <Space orientation="vertical">
      {t("sandboxes.noMatchingWorkspaces")}<Button type="link" onClick={() => { setSearch(""); setFilter("all"); }}>{t("sandboxes.clearWorkspaceFilters")}</Button>
    </Space> : t("sandboxes.noAssignedWorkspaces");
  const shown = workspaces?.filter(w => matchesWorkspaceStatus(w, filter) &&
    [w.id, w.member?.name, w.member?.email, organizationName].join(" ").toLocaleLowerCase().includes(query));
  const filterLabels: Record<WorkspaceStatusFilter, string> = {
    all: t("common.allStatuses"), assigned: t("sandboxes.assigned"), ready: t("common.running"),
    stopped: t("sandboxes.stopped"), starting: t("sandboxes.starting"), stopping: t("common.stopping"),
    failed: t("common.failed"), retained: t("common.retained"), pending: t("common.processing"), expired: t("common.expired"),
  };
  const filters = workspaceStatusFilters.map(value => ({ value, label: filterLabels[value] }));
  const selected = workspaces?.find(w => w.id === details);
  const issue = items.error ?? options.error ?? (canAssign ? members.error : null) ?? (!confirm && command.error);
  const commandHelp = admissionHelp(command.error, options.data?.pools.find(p => p.id === command.variables?.w.poolId), true);
  function workspaceControls(w: Workspace) {
    const pending = matchesWorkspaceStatus(w, "pending");
    const canManageRuntime = w.persistent && !!w.poolId;
    const active = w.member?.active;
    const canStart = permissions["workspace.start"] && (permissions["workspace.start"] !== "self" || w.memberId === memberId);
    function ask(action: keyof typeof confirms) { command.reset(); setConfirm({ w, action }); }
    const canStartNow = !pending && active && canManageRuntime && !expired(w) && w.state !== "ready" && canStart;
    const diagnostics = <Button data-resource-handoff type={canStartNow ? "link" : "primary"} onClick={() => setDetails(w.id)}>
      {pending ? t("sandboxes.viewProgress") : t("sandboxes.diagnostics")}</Button>;
    // Runtime commands report errors on the page or open diagnostics. Only the
    // inline readiness query can display its own retry result inside the inspector.
    const start = canStartNow && <Button data-resource-handoff type="primary" onClick={() => command.mutate({ w, action: "start" })}>
      {w.retained ? t("common.restore") : w.state === "failed" ? t("common.retryStartup") : t("sandboxes.start")}</Button>;
    const runtimeActions = pending ? w.operation && w.error && permissions["workspace.retry"] &&
      <Button data-resource-handoff type="link" danger={w.operation === "delete"} onClick={() => command.mutate({ w, action: "retry" })}>
        {t(w.operation === "delete" ? "sandboxes.retryWorkspaceDeletion" : "common.retry")}</Button>
      : active && canManageRuntime && !expired(w) && w.state === "ready" && <>
        {permissions["workspace.restart"] && <Button data-resource-handoff type="link" onClick={() => ask("restart")}>{t("sandboxes.restart")}</Button>}
        {permissions["workspace.stop"] && <Button data-resource-handoff type="link" onClick={() => ask("stop")}>{t("common.stop")}</Button>}
      </>;
    const edit = permissions["workspace.update"] && permissions["workspace.options"] && (w.state !== "ready" || permissions["workspace.restart"]) && w.actions.edit &&
      <Button data-resource-handoff type="link" disabled={!options.data} onClick={() => setForm(w)}>{expired(w) ? t("sandboxes.extendExpiry") : t("common.edit2")}</Button>;
    const remove = w.actions.remove && permissions["workspace.delete"] &&
      <Button data-resource-handoff type="link" danger onClick={() => ask("delete")}>{t("common.remove")}</Button>;
    return { diagnostics, start, runtimeActions, edit, remove };
  }
  const memberNote = (w: Workspace) => !w.member?.active && <small className="ms-cell-note">{w.member?.removedAt ? (w.retained && !w.operation ? t("sandboxes.removedRestoreAfterRejoining") : t("sandboxes.removedFromOrganization")) : t("sandboxes.memberDisabled")}</small>;
  const workspaceTitle = (w: Workspace) => w.member?.name ? t("sandboxes.workspaceForMember", { name: w.member.name }) : t("common.cloudWorkspace");
  const resources = (w: Workspace) => <>{w.cpu} {t("sandboxes.cores")} {w.memoryMb} MiB<small className="ms-cell-note">{t("sandboxes.reservedStorage")} {w.diskGb} GiB</small></>;
  const profile = (w: Workspace) => {
    const controls = workspaceControls(w);
    return <>
      <ResourceSection title={t("sandboxes.workspaceOwner")}>
        <Descriptions size="small" column={1} items={[
          { key: "member", label: t("common.member"), children: w.member?.name ?? w.memberId },
          { key: "organization", label: t("common.organization"), children: organizationName ?? organizationId },
        ]}/>
        {memberNote(w)}
      </ResourceSection>
      <ResourceSection title={t("sandboxes.runDiagnostics")}>
        <Descriptions size="small" column={1} items={[
          { key: "resources", label: t("sandboxes.resources"), children: resources(w) },
          { key: "node", label: t("sandboxes.hostNode"), children: w.nodeId ?? t("common.notConfigured") },
        ]}/>
        {w.operation && <Alert type={w.error ? "warning" : "info"} title={workspaceStatus(w)} description={t("sandboxes.statusRefreshesAutomaticallyAfterServerConfirmation")}/>}
        {w.error && <Alert type="error" title={<FailureText failure={workspaceFailure(w)}/>}/>}
        <fieldset className="ms-row-actions" disabled={command.isPending}>
          <ResourceActions primary={controls.start || controls.diagnostics}>
            {controls.runtimeActions}{controls.start && controls.diagnostics}
          </ResourceActions>
        </fieldset>
      </ResourceSection>
      <ResourceSection title={t("sandboxes.workspaceConfiguration")}>
        <Descriptions size="small" column={1} items={[
          { key: "id", label: t("sandboxes.workspaceId"), children: w.id },
          { key: "pool", label: t("sandboxes.pool"), children: poolName(w) },
          { key: "image", label: t("sandboxes.image"), children: w.image },
          { key: "expires", label: t("sandboxes.expires"), children: <TableDateTime value={w.expiresAt}/> },
          { key: "data", label: t("sandboxes.workspaceData"), children: w.persistent ? t("sandboxes.persistence") : t("common.configurationError") },
        ]}/>
        {(controls.edit || controls.remove) && <fieldset className="ms-row-actions" disabled={command.isPending}>
          <ResourceActions>{controls.edit}{controls.remove}</ResourceActions>
        </fieldset>}
      </ResourceSection>
    </>;
  };
  return <section className="ms-page">
    <PageHeader title={t("common.memberWorkspaces")} description={t("sandboxes.assignRuntimesAndManageConfigurationLifecycle")}
      extra={canAssign && <Button type="primary" disabled={!options.data || !members.data || !workspaces} onClick={() => setForm("new")}>{t("sandboxes.assignWorkspace")}</Button>}/>
    {issue && <Alert type="error" title={<FailureText failure={issue}/>} description={issue === command.error ? commandHelp : undefined}/>}
    <ResourceBrowser<Workspace> items={shown ?? []} kind="workspace" label={t("common.memberWorkspaces")} loading={items.isPending} error={unavailable} emptyText={emptyText}
      columns={[t("common.workspace2"), t("common.member"), t("common.status")]}
      toolbar={<div className="ms-toolbar">
        <Input prefix={<SearchOutlined aria-hidden="true"/>} allowClear className="identity-user-search" aria-label={t("sandboxes.searchWorkspaceOrMember")}
          placeholder={t("sandboxes.searchWorkspaceOrMember")} value={search} onChange={e => setSearch(e.target.value)}/>
        <Select aria-label={t("sandboxes.workspaceStatus")} value={filter} onChange={setFilter} options={filters}/>
      </div>}
      renderItem={w => <ResourceRowContent
        identity={<><strong>{workspaceTitle(w)}</strong><small className="ms-cell-note">{organizationName ?? organizationId}</small></>}
        scope={<><strong>{w.member?.name ?? w.memberId}</strong><small className="ms-cell-note">{w.member?.email}</small>{memberNote(w)}</>}
        status={<StatusBadge tone={workspaceStatusTone(w)}>{workspaceStatus(w)}</StatusBadge>}/>}
      renderInspector={w => <ResourceInspector kind="workspace" title={workspaceTitle(w)}
        classification={t("common.memberWorkspaces")} subtitle={w.member?.email ?? w.id}
        status={<StatusBadge tone={workspaceStatusTone(w)}>{workspaceStatus(w)}</StatusBadge>}>
        {profile(w)}
      </ResourceInspector>}/>
    {form && options.data && <WorkspaceForm api={api} base={base} members={candidates} options={options.data} workspace={form === "new" ? undefined : form} onClose={() => setForm(undefined)}
      onSaved={result => { setForm(undefined); if (result.operation && result.error) setDetails(result.id); void refresh(); }}/>}
    {selected && <WorkspaceDetails workspace={selected} api={api} base={base} poolName={poolName(selected)} busy={command.isPending} onClose={() => setDetails(undefined)}
      onRetry={() => command.mutate({ w: selected, action: "retry" })}/>}
    {confirm && <Modal open title={confirms[confirm.action][0]} okText={confirms[confirm.action][0]} okButtonProps={{ danger: true }} confirmLoading={command.isPending}
      onOk={() => command.mutate({ w: confirm.w, action: confirm.action })} onCancel={() => { if (!command.isPending) { setConfirm(undefined); command.reset(); } }}>
      <p>{confirm.w.member?.name} · {confirms[confirm.action][1]}</p>{command.error && <Alert type="error" title={<FailureText failure={command.error}/>} description={commandHelp}/>}</Modal>}
  </section>;
}
