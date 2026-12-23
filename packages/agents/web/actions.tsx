import { translate, useT } from "@mothership/ui/i18n";
import { FailureText, usePermissions } from "@mothership/ui";
import { Alert, Button, Input, Modal, Space, Spin, Tag, Typography, theme } from "antd";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { ResourceDependencyImpact } from "@mothership/publications/contracts";
import { useGrantCheck, DependencyWarnings, DependencyImpactList, OrganizationScope, PublicationSummary, type ResourcePageProps } from "@mothership/publications/web";
import type { AgentVersion } from "./details";
import type { AgentEntry } from "./editor";
import { findUnavailableDependencies, type AgentDependencyCatalog } from "./dependencies";
import { canConfirmAgentImpact } from "./impact";
import { DependencyChanges } from "./presentation";

export type AgentAction = { type: "publish" | "discard" | "delete" | "history" } | { type: "enabled"; enabled: boolean } |
  { type: "copy" | "withdraw" | "restore"; version: AgentVersion };

const actionTitle = (action: AgentAction, entry: AgentEntry) => {
  switch (action.type) {
    case "publish": return translate("agents.confirmPublication");
    case "copy": return translate("common.copyToDraft");
    case "discard": return entry.versions.length ? translate("common.discardDraft") : translate("common.deleteUnpublishedResource");
    case "delete": return translate("agents.deleteAgent");
    case "enabled": return action.enabled ? translate("common.enableResource") : translate("common.disableResource");
    case "restore": return translate("common.restoreVersion");
    case "withdraw": return translate("common.withdrawVersion");
  }
};

/** Confirms each Agent lifecycle action against the observed resource revision. */
export function AgentActionModal({ api, path, entry, action, catalog, initialNotes, onClose, onBack, onSaved }: {
  api: ResourcePageProps["api"]; path: string; entry: AgentEntry; action: AgentAction; catalog: AgentDependencyCatalog;
  initialNotes?: string; onClose: () => void; onBack: (notes: string) => void;
  onSaved: (result: unknown) => void | Promise<void>;
}) {
  const t = useT();
  const permissions = usePermissions();
  const { token } = theme.useToken();
  const base = `${path}/${entry.id}`;
  const publishing = action.type === "publish";
  const [notes, setNotes] = useState(initialNotes ?? "");
  const check = useQuery({
    queryKey: [path, entry.id, "publish-check", entry.revision], enabled: publishing, staleTime: 0,
    queryFn: () => api<{ issues: string[]; issueCodes?: string[]; dependencyWarnings?: string[] }>(base + "/publish-check"),
  });
  const mutation = useMutation({
    mutationFn: async () => {
      const body = { revision: entry.revision };
      switch (action.type) {
        case "publish": return api(base + "/publish", "POST", { ...body, notes });
        case "discard": return api(base + "/draft", "DELETE", body);
        case "delete": return api(base, "DELETE", body);
        case "enabled": return api(base + "/enabled", "PATCH", { ...body, enabled: action.enabled });
        case "withdraw": return api(`${base}/versions/${action.version.id}`, "DELETE", body);
        case "restore": return api(`${base}/versions/${action.version.id}/restore`, "POST", body);
        case "copy": return api(`${base}/versions/${action.version.id}/copy-draft`, "POST", body);
      }
    },
    onSuccess: onSaved,
  });
  const title = actionTitle(action, entry);
  const pending = mutation.isPending;
  const disable = action.type === "enabled" && !action.enabled;
  const needsImpact = disable || action.type === "delete" || action.type === "withdraw";
  const proposal = action.type === "withdraw" ? { withdrawnVersionId: action.version.id } : { enabled: false };
  const impact = useQuery({ queryKey: [path, entry.id, "impact", action.type, entry.revision, proposal], enabled: needsImpact, staleTime: 0, refetchOnMount: "always", retry: false,
    queryFn: () => api<ResourceDependencyImpact[]>(base + "/impact", "POST", { ...proposal, revision: entry.revision }) });
  const activeVersions = entry.versions.filter(({ withdrawnAt }) => !withdrawnAt);
  const impacted = action.type === "withdraw" ? [action.version] : disable || action.type === "delete" ? activeVersions : [];
  const reactivating = action.type === "restore" ? [action.version]
    : action.type === "enabled" && action.enabled ? activeVersions : [];
  const recheck = reactivating.length > 0;
  const grants = useGrantCheck(api, base, entry.revision, recheck, action.type === "restore" ? action.version.id : undefined);
  // Only structural failures block reactivation. Audience gaps are advisory.
  const issues = [...new Set(reactivating.flatMap(({ definition }) => findUnavailableDependencies(definition, catalog)))];
  const publishIssues = check.data?.issues ?? [];
  const publishBlocked = publishing && (!check.data || check.isFetching || !!check.error || !!publishIssues.length);
  const blocked = publishBlocked || recheck && (!grants.isSuccess || grants.isFetching) || issues.length > 0 || !canConfirmAgentImpact(needsImpact, impact);
  const draft = entry.draft?.definition;
  // Match AntD's confirmation layer: a sibling detail drawer may mount after this dialog.
  return <Modal open zIndex={token.zIndexPopupBase + 1000} title={`${title} · ${entry.name}${"version" in action ? ` · v${action.version.number}` : ""}`}
    onCancel={() => {
      if (pending) return;
      if (publishing) onBack(notes);
      else onClose();
    }} closable={!pending} confirmLoading={pending}
    okText={publishing ? t("common.publish") : title} cancelText={publishing && permissions["agent.write"] ? t("agents.backToEditing") : t("common.cancel")}
    okButtonProps={{ danger: disable || action.type === "discard" || action.type === "delete" || action.type === "withdraw", disabled: blocked }}
    onOk={() => { if (!blocked) mutation.mutate(); }}>
    <Space orientation="vertical" size={16} className="ms-full-width">
      {mutation.error && <Alert type="error" showIcon title={<FailureText failure={mutation.error}/>}/>}
      {recheck && <DependencyWarnings check={grants}/>}
      {publishing && <>
        <DependencyWarnings warnings={check.data?.dependencyWarnings}/>
        {check.error && <Alert type="error" showIcon title={<FailureText failure={check.error}/>}
          action={<Button size="small" onClick={() => void check.refetch()}>{t("agents.retryCheck")}</Button>}/>}
        {publishIssues.length > 0 && <Alert type="warning" showIcon title={t("agents.publicationCheckFailed")} description={<>
          <ul className="agent-change-list">{publishIssues.map((issue, index) => <li key={issue}><FailureText failure={{ message: issue, code: check.data?.issueCodes?.[index] }}/></li>)}</ul>
          <div>{t("agents.draftSavedReturnToEditingAt")}</div>
        </>}/>}
        <PublicationSummary api={api} organizationIds={entry.organizationIds} userIds={entry.userIds} enabled={entry.enabled}
          checks={<Space wrap>{check.isFetching ? <Spin size="small"/> : <Tag color={publishBlocked ? "error" : "success"}>
            {publishBlocked ? t("agents.failed") : t("common.passed")}
          </Tag>}{t("agents.instructionsAndPinnedDependencies")}</Space>}
          impact={t("agents.switchTheCurrentReleaseNewSessions")}/>
        {draft?.pins && draft.previousPins && <Alert type="info" title={t("agents.dependencyUpdates")}
          description={<DependencyChanges previousPins={draft.previousPins} pins={draft.pins} catalog={catalog}/>}/>}
        <label htmlFor="agent-publish-notes" className="agent-publication-notes">
          <Typography.Text strong>{t("common.releaseNotesOptional")}</Typography.Text>
          <Input.TextArea id="agent-publish-notes" value={notes} onChange={(event) => setNotes(event.target.value)}
            disabled={pending} maxLength={2000} showCount rows={3} placeholder={t("agents.describeTheMainChanges")}/>
        </label>
      </>}
      {needsImpact && (impact.isPending || impact.fetchStatus !== "idle"
        ? <Space><Spin size="small"/>{t("agents.loadingImpactPreview")}</Space>
        : impact.error ? <Alert type="error" showIcon title={<FailureText failure={impact.error}/>}
          action={<Button size="small" onClick={() => void impact.refetch()}>{t("agents.retryPreview")}</Button>}/>
          : impact.data.length ? <DependencyImpactList api={api} impacts={impact.data}/>
            : <Typography.Text type="secondary">{t("agents.noPluginReferencesAffected")}</Typography.Text>)}
      {impacted.length > 0 && <Alert type="warning" showIcon title={t("agents.affectedAgentVersionsAndOrganizations")} description={<>
        <div>{impacted.map(({ number }) => `v${number}`).join(translate("common.listSeparator"))}</div>
        <OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/>
      </>}/>}
      {issues.length > 0 && <Alert type="warning" showIcon title={t("agents.dependencyCheckFailed")}
        description={<ul className="agent-change-list">{issues.map((issue) => <li key={issue}>{issue}</li>)}</ul>}/>}
      {action.type === "discard" && <Typography.Text>{entry.versions.length
        ? t("agents.youCanCopyAPreviousVersion")
        : t("agents.thisResourceWasNeverPublishedDeleting")}</Typography.Text>}
      {action.type === "delete" && <Alert type="warning" showIcon title={t("agents.deletionIsPermanent")} description={<>
        <p>{t("agents.deleteImpact", { name: entry.name, count: entry.versions.length })}</p>
        <p>{t("agents.historyAndAuditRecordsAreRetained")}</p>
      </>}/>}
      {action.type === "copy" && <>
        <Typography.Text>{t("agents.copyImpact", { version: action.version.number })}</Typography.Text>
        {entry.draft && <Alert type="warning" showIcon title={t("agents.thisReplacesTheExistingDraft")}/>}
      </>}
      {action.type === "enabled" && action.enabled && !issues.length && <Typography.Text>{t("agents.enablingChecksPinnedDependenciesAndOrganization")}</Typography.Text>}
      {disable && <Typography.Text>{t("agents.membersWillLoseAccessToThis")}</Typography.Text>}
      {action.type === "restore" && !issues.length && <Typography.Text>{t("agents.restoreImpact", { version: action.version.number })}</Typography.Text>}
      {action.type === "withdraw" && <Typography.Text>{t("agents.withdrawImpact", { version: action.version.number })}</Typography.Text>}
    </Space>
  </Modal>;
}
