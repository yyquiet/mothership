import { errorMessage, useT } from "@mothership/ui/i18n";
import { FailureText, usePermissions, WorkDrawer } from "@mothership/ui";
import { Alert, Button, Descriptions, Space, Spin } from "antd";
import { useQuery } from "@tanstack/react-query";
import { dateText, stateLabels, workspaceStatus, type Api, type Workspace } from "./types";

/** Shows runtime readiness separately from DSH and polls unfinished operations. */
export function WorkspaceDetails({ api, base, workspace: w, poolName, onClose, onRetry, busy }: {
  api: Api; base: string; workspace: Workspace; poolName: string; onClose: () => void; onRetry: () => void; busy: boolean;
}) {
  const t = useT();
  const permissions = usePermissions();
  const path = base + "/" + w.id + "/diagnostic";
  const diag = useQuery({ queryKey: [path], queryFn: () => api<{ workspace: Workspace; dsh: string }>(path), refetchInterval: w.operation ? 2500 : 10000 });
  const dsh: Record<string, string> = { ready: t("sandboxes.accessible"), failed: t("common.startupFailed"), starting: t("sandboxes.starting"), unavailable: t("sandboxes.inaccessible") };
  const pending = w.pendingConfig;
  return <WorkDrawer footer={null} title={t("sandboxes.workspaceDetails")} open size="min(500px, 100vw)" onClose={onClose} extra={<Button onClick={() => void diag.refetch()} loading={diag.isFetching}>{t("sandboxes.refreshDiagnostics")}</Button>}>
    <Space orientation="vertical" size="middle" className="ms-full-width">
      <Descriptions column={1} size="small" items={Object.entries({
        [t("common.member")]: w.member?.name ?? w.memberId, [t("sandboxes.runtimeStatus")]: workspaceStatus(w), [t("sandboxes.workspaceId")]: w.id, [t("sandboxes.pool")]: poolName, [t("sandboxes.hostNode")]: w.nodeId ?? t("common.notConfigured"),
        [t("sandboxes.workspaceImage")]: w.image, [t("sandboxes.resources")]: w.cpu + t("sandboxes.cores4") + w.memoryMb + t("sandboxes.mibReservedStorage") + w.diskGb + " GiB", [t("sandboxes.expires")]: dateText(w.expiresAt),
        [t("sandboxes.workspaceData")]: w.persistent ? t("sandboxes.persistence") : t("common.configurationError"), [t("identity.lastUpdated")]: dateText(w.updatedAt),
      }).map(([label, children]) => ({ key: label, label, children }))}/>
      {pending && <Alert type="info" title={t("sandboxes.pendingConfiguration")} description={pending.image + " · " + pending.cpu + t("sandboxes.cores4") + pending.memoryMb + " MiB / " + pending.diskGb + " GiB · " + dateText(pending.expiresAt)}/>}
      {w.operation && <Alert type={w.error ? "warning" : "info"} title={workspaceStatus(w)} description={t("sandboxes.statusRefreshesAutomaticallyAfterServerConfirmation")}/>}
      {w.error && <Alert type="error" title={<FailureText failure={{ code: w.errorCode, message: w.error }}/> }/>}
      {w.operation && w.error && permissions["workspace.retry"] && <Button onClick={onRetry} loading={busy}>{t("sandboxes.retryAction")}</Button>}
      <strong>{t("sandboxes.runDiagnostics")}</strong>
      {diag.error ? <Alert type="error" title={errorMessage(diag.error)}/> : diag.data ?
        <Descriptions column={1} size="small" items={[{ key: "compute", label: t("sandboxes.computeInstance"), children: stateLabels[diag.data.workspace.state] ?? diag.data.workspace.state },
          { key: "dsh", label: t("sandboxes.dshService"), children: dsh[diag.data.dsh] ?? diag.data.dsh }]}/> : <Spin/>}
    </Space>
  </WorkDrawer>;
}
