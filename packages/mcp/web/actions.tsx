import { FailureText } from "@mothership/ui";
import type { ReactNode } from "react";
import { translatedText, useT } from "@mothership/ui/i18n";
import { Alert, Input, Modal, Typography } from "antd";
import { useQuery } from "@tanstack/react-query";
import type { ResourceDependencyImpact, ResourceImpactProposal, ResourceReference } from "@mothership/publications/contracts";
import { DependencyImpactList, PublicationSummary, ResourceReferenceList, type ResourcePageProps } from "@mothership/publications/web";
import type { McpEntry } from "./config-fields";

const path = "/api/mcp";
type Api = ResourcePageProps["api"];

/** Captures the resource revision when an MCP action is requested. */
export type McpConfirmation = { title: ReactNode; text: ReactNode; url: string; method: string; revision: number; proposal?: ResourceImpactProposal;
  enabled?: boolean; copy?: boolean; publish?: boolean; stop?: string; remove?: boolean; deleteResource?: boolean };

/** Builds the same lifecycle confirmation for list and detail controls. */
export function mcpLifecycleConfirmation(entry: McpEntry, action: "toggle" | "delete"): McpConfirmation {
  const resource = `${path}/${entry.id}`;
  if (action === "delete") return { title: translatedText("mcp.deleteMcp", { name: entry.name }), deleteResource: true, method: "DELETE", url: resource,
    revision: entry.revision, text: translatedText("mcp.allVersionsAndDraftsWillBecome") };
  return { title: entry.enabled ? translatedText("mcp.disableMcp") : translatedText("mcp.enableMcp"), text: entry.enabled ? translatedText("mcp.membersWillLoseAccessToAll") : translatedText("mcp.restoreExistingVersionsUnderCurrentGrants"),
    revision: entry.revision, enabled: !entry.enabled, url: resource + "/enabled", method: "PATCH", proposal: entry.enabled ? { enabled: false } : undefined };
}

/** Loads references for the whole resource or one immutable version. */
export function useMcpReferences(api: Api, id: string, versionId?: string, enabled = true) {
  return useQuery({ queryKey: [path, id, "references", versionId], enabled,
    queryFn: () => api<ResourceReference[]>(`${path}/${id}/references${versionId ? "?versionId=" + versionId : ""}`) });
}

/** Confirms MCP actions after loading their dependency impact and resource references. */
export function McpActionDialog({ api, entry, action, publication, working, error, onClose, onConfirm }: {
  api: Api; entry: McpEntry; action: McpConfirmation; working: boolean; error: Error | null;
  publication?: { notes: string; setNotes: (value: string) => void; checks: string; canPublish: boolean; edit: () => void };
  onClose: () => void; onConfirm: () => void;
}) {
  const t = useT();
  const impact = useQuery({ queryKey: [path, entry.id, "impact", action.revision, action.proposal], enabled: !!action.proposal,
    queryFn: () => api<ResourceDependencyImpact[]>(`${path}/${entry.id}/impact`, "POST", { ...action.proposal, revision: action.revision }) });
  const refs = useMcpReferences(api, entry.id, action.stop, !!action.stop || !!action.deleteResource);
  const failure = error ?? impact.error ?? refs.error;
  const text = action.publish ? t("common.publish") : action.copy ? t("mcp.confirmCopy") : action.stop ? t("mcp.endSessions") : t("common.confirm");
  return <Modal open title={action.title} okText={text} cancelText={action.publish ? t("common.backToSettings") : t("common.cancel")} confirmLoading={working}
    onOk={onConfirm} onCancel={() => {
      if (working) return;
      if (action.publish && publication) publication.edit();
      else onClose();
    }} okButtonProps={{
      danger: !action.copy && !action.publish, disabled: (action.publish && !publication?.canPublish) || (!!action.proposal && (!impact.isSuccess || impact.isFetching)) || ((!!action.stop || !!action.deleteResource) && (!refs.isSuccess || refs.isFetching)) }}>
    <div className="ms-mcp-stack">
      <Typography.Text>{action.text}</Typography.Text>
      {action.publish && publication && <><PublicationSummary api={api} organizationIds={entry.organizationIds} userIds={entry.userIds} enabled={entry.enabled} checks={publication.checks}
        impact={t("mcp.newRequestsUseTheNewRelease")}/>
        <label>{t("common.releaseNotesOptional")}<Input.TextArea aria-label={t("common.releaseNotes")} value={publication.notes} maxLength={2000} rows={3} onChange={e => publication.setNotes(e.target.value)}/></label></>}
      {action.copy && entry.draft && <Alert type="warning" showIcon title={t("mcp.thePendingDraftWillBeReplaced")}/>}
      {(action.stop || action.deleteResource) && <section><Typography.Title level={5}>{t("common.referencedResources")}</Typography.Title>
        {refs.isSuccess ? <ResourceReferenceList api={api} references={refs.data}/> : t("common.loadingReferences")}</section>}
      {impact.data && <DependencyImpactList api={api} impacts={impact.data}/>}
      {failure && <Alert type="error" showIcon title={<FailureText failure={failure}/>}/>}
    </div>
  </Modal>;
}
