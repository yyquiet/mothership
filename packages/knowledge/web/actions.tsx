import { MessageError, useIssue, useT } from "@mothership/ui/i18n";
import { Alert, Button, Modal, Space, Spin, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { FailureText, usePageLeaveRegistration, type BrowserApi } from "@mothership/ui";
import type { ResourceReference } from "@mothership/publications/contracts";
import { ResourceReferenceList } from "@mothership/publications/web";
import type { KnowledgeEntry } from "../contracts";
import { knowledgeName, knowledgePath } from "./view";

export type KnowledgeAction = "enable" | "disable" | "unlink";

/** Confirms access changes against the reviewed revision and displays actual Agent references. */
export function KnowledgeActionDialog({ api, entry: openedEntry, action, onClose, onUnlinked }: {
  api: BrowserApi; entry: KnowledgeEntry; action: KnowledgeAction; onClose: () => void; onUnlinked: (id: string) => void;
}) {
  const t = useT();
  const client = useQueryClient();
  const [entry, setEntry] = useState(openedEntry);
  const [reloadError, setReloadError] = useIssue();
  const [reloading, setReloading] = useState(false);
  const references = useQuery({ queryKey: [knowledgePath, entry.id, "references"], staleTime: 0,
    queryFn: () => api<ResourceReference[]>(`${knowledgePath}/${entry.id}/references`) });
  const save = useMutation({ mutationFn: () => {
    if (action === "unlink" && entry.maintenance) throw new MessageError("knowledge.resolveUnfinishedDocumentOperationsInThe");
    return action === "unlink" ? api(`${knowledgePath}/${entry.id}`, "DELETE", { revision: entry.revision })
      : api(`${knowledgePath}/${entry.id}/enabled`, "PATCH", { enabled: action === "enable", revision: entry.revision });
  },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: [knowledgePath] });
      if (action === "unlink") onUnlinked(entry.id);
      onClose();
    } });
  usePageLeaveRegistration(true, { dirty: false, pending: save.isPending });
  async function reload() {
    setReloading(true);
    setReloadError(undefined);
    try { setEntry(await api<KnowledgeEntry>(`${knowledgePath}/${entry.id}`)); save.reset(); await references.refetch(); }
    catch (error) { setReloadError(error instanceof Error ? error : "knowledge.couldNotGetTheLatestStatus"); }
    finally { setReloading(false); }
  }
  const title = action === "unlink" ? t("knowledge.unlink") : action === "enable" ? t("knowledge.enablePlatformAccess") : t("knowledge.disablePlatformAccess");
  return <Modal open title={`${title} · ${knowledgeName(entry)}？`} onCancel={onClose} closable={!save.isPending}
    mask={{ closable: !save.isPending }} keyboard={!save.isPending} confirmLoading={save.isPending}
    okText={title} cancelText={t("common.cancel")} okButtonProps={{ danger: action !== "enable", disabled: references.isPending || references.isError || reloading || action === "unlink" && entry.maintenance }}
    cancelButtonProps={{ disabled: save.isPending }} onOk={() => save.mutate()}>
    <Space orientation="vertical" size={16} className="ms-full-width">
      {save.error && <Alert showIcon type="error" title={<FailureText failure={save.error}/>} description={t("knowledge.newerChangesWerePreservedReloadReview")}
        action={<Button onClick={() => void reload()} loading={reloading}>{t("knowledge.reloadStatus")}</Button>}/>}
      {reloadError && <Alert type="error" title={reloadError}/>}
      <Typography.Paragraph>{action === "unlink"
        ? t("knowledge.revokePlatformAccessAndRemoveThe")
        : action === "disable" ? t("knowledge.organizationsLoseSearchAndSourceAccess")
          : t("knowledge.enablePlatformAccessOnlySearchAlso")}</Typography.Paragraph>
      {entry.maintenance && <Alert type="warning" showIcon title={t("knowledge.knowledgeBaseUnderMaintenance")} description={action === "unlink" ? t("knowledge.verifyRecoveryInTheActivityLog") : t("knowledge.maintenanceRestrictionsStillApplyWhenAccess")}/>}
      <div><Typography.Text strong>{t("knowledge.resourcesReferencingThisKnowledgeBase")}</Typography.Text>
        {references.isPending ? <Spin/> : references.error ? <Alert type="error" title={<FailureText failure={references.error}/>}
          action={<Button onClick={() => void references.refetch()}>{t("common.retry")}</Button>}/> : <ResourceReferenceList api={api} references={references.data ?? []}/>}
      </div>
      {action !== "enable" && <Typography.Text type="secondary">{t("knowledge.linkedAgentsAndPluginsWillLose")}</Typography.Text>}
    </Space>
  </Modal>;
}
