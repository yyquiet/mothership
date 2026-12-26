import { useT } from "@mothership/ui/i18n";
import { FailureText, ReadinessList, ResourceSection, usePermissions, WorkDrawer } from "@mothership/ui";
import { Alert, Button, Descriptions, Space, Spin } from "antd";
import { useQuery } from "@tanstack/react-query";
import { dateText, stateLabels, workspaceFailure, workspaceStatus, type Api, type Workspace } from "./types";

type DiagnosticProps = { api: Api; base: string; workspace: Workspace };

function useDiagnostic({ api, base, workspace }: DiagnosticProps) {
  const path = base + "/" + workspace.id + "/diagnostic";
  return useQuery({ queryKey: [path], queryFn: ({ signal }) => api<{ workspace: Workspace; dsh: string }>(path, "GET", undefined, signal),
    refetchInterval: workspace.operation ? 2500 : 10000 });
}

function dshLabel(state: string, t: ReturnType<typeof useT>) {
  const labels: Record<string, string> = { ready: t("sandboxes.accessible"), failed: t("common.startupFailed"),
    starting: t("sandboxes.starting"), unavailable: t("sandboxes.inaccessible") };
  return labels[state] ?? t("common.unknown");
}

function DiagnosticReadiness({ data }: { data: { workspace: Workspace; dsh: string } }) {
  const t = useT();
  const compute = data.workspace.state;
  const computeTone = compute === "ready" ? "success" : compute === "failed" ? "error"
    : compute === "starting" || compute === "stopping" ? "info" : compute === "expired" ? "warning" : "neutral";
  const dshTone = data.dsh === "ready" ? "success" : data.dsh === "failed" ? "error" : data.dsh === "starting" ? "info"
    : data.dsh === "unavailable" ? "warning" : "neutral";
  return <ReadinessList items={[
    { label: t("sandboxes.computeInstance"), value: stateLabels[compute] ?? t("common.unknown"), tone: computeTone },
    { label: t("sandboxes.dshService"), value: dshLabel(data.dsh, t), tone: dshTone },
  ]}/>;
}

/** Shows runtime readiness separately from DSH and polls unfinished operations. */
export function WorkspaceDetails({ api, base, workspace: w, poolName, onClose, onRetry, busy }: DiagnosticProps & {
  poolName: string; onClose: () => void; onRetry: () => void; busy: boolean;
}) {
  const t = useT();
  const permissions = usePermissions();
  const diag = useDiagnostic({ api, base, workspace: w });
  const pending = w.pendingConfig;
  return <WorkDrawer footer={null} title={t("sandboxes.workspaceDetails")} open size="min(500px, 100vw)" onClose={onClose} extra={<Button onClick={() => void diag.refetch()} loading={diag.isFetching}>{t("sandboxes.refreshDiagnostics")}</Button>}>
    <Space orientation="vertical" size="middle" className="ms-full-width">
      <ResourceSection title={t("sandboxes.workspaceConfiguration")}><Descriptions column={1} size="small" items={[
        { key: "member", label: t("common.member"), children: w.member?.name ?? w.memberId },
        { key: "status", label: t("sandboxes.runtimeStatus"), children: workspaceStatus(w) },
        { key: "id", label: t("sandboxes.workspaceId"), children: w.id },
        { key: "pool", label: t("sandboxes.pool"), children: poolName },
        { key: "node", label: t("sandboxes.hostNode"), children: w.nodeId ?? t("common.notConfigured") },
        { key: "image", label: t("sandboxes.workspaceImage"), children: w.image },
        { key: "resources", label: t("sandboxes.resources"), children: w.cpu + t("sandboxes.cores4") + w.memoryMb + t("sandboxes.mibReservedStorage") + w.diskGb + " GiB" },
        { key: "expires", label: t("sandboxes.expires"), children: dateText(w.expiresAt) },
        { key: "data", label: t("sandboxes.workspaceData"), children: w.persistent ? t("sandboxes.persistence") : t("common.configurationError") },
        { key: "updated", label: t("identity.lastUpdated"), children: dateText(w.updatedAt) },
      ]}/></ResourceSection>
      {pending && <Alert type="info" title={t("sandboxes.pendingConfiguration")} description={pending.image + " · " + pending.cpu + t("sandboxes.cores4") + pending.memoryMb + " MiB / " + pending.diskGb + " GiB · " + dateText(pending.expiresAt)}/>}
      {w.operation && <Alert type={w.error ? "warning" : "info"} title={workspaceStatus(w)} description={t("sandboxes.statusRefreshesAutomaticallyAfterServerConfirmation")}/>}
      {w.error && <Alert type="error" title={<FailureText failure={workspaceFailure(w)}/> }/>}
      {w.operation && w.error && permissions["workspace.retry"] && <Button danger={w.operation === "delete"} onClick={onRetry} loading={busy}>
        {t(w.operation === "delete" ? "sandboxes.retryWorkspaceDeletion" : "sandboxes.retryAction")}</Button>}
      <ResourceSection title={t("sandboxes.runDiagnostics")}>
        {diag.error ? <Alert type="error" title={<FailureText failure={diag.error}/>}/> : diag.data ? <DiagnosticReadiness data={diag.data}/> : <Spin/>}
      </ResourceSection>
    </Space>
  </WorkDrawer>;
}
