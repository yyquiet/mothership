import { FailureText } from "@mothership/ui";
import { translate, useT } from "@mothership/ui/i18n";
import { Alert, Form, Input, Modal, Space, Spin, Typography } from "antd";
import { useMutation, useQuery } from "@tanstack/react-query";
import { DependencyImpactList, PublicationSummary, ResourceReferenceList } from "@mothership/publications/web";
import type { ResourceReference } from "@mothership/publications/contracts";
import { readSkillImpact, skillPath, type SkillAction, type SkillApi, type SkillEntry, type SkillVersion } from "./resource";

const titles = {
  get publish() { return translate("common.checkAndPublish"); }, get enable() { return translate("skills.enableSkill"); }, get disable() { return translate("skills.disableSkill"); }, get delete() { return translate("skills.deleteSkill"); }, get discard() { return translate("common.discardDraft"); },
  get copy() { return translate("common.copyToDraft"); }, get withdraw() { return translate("common.withdrawVersion"); }, get restore() { return translate("common.restoreVersion"); },
} as const;

const descriptions = {
  get enable() { return translate("skills.authorizedOrganizationsCanUsePublishedVersions"); },
  get disable() { return translate("skills.organizationsLoseAccessDraftsHistoryAnd"); },
  get delete() { return translate("skills.permanentlyRemoveAllVersionsAndDrafts"); },
  get discard() { return translate("skills.removeTheDraftAndKeepThe"); },
  get withdraw() { return translate("skills.agentsPinnedToThisVersionWill"); },
  get restore() { return translate("skills.restoreAvailabilityWhileKeepingTheCurrent"); },
} as const;

/** Confirms draft and availability changes with live checks tied to the observed resource revision. */
export function SkillActionDialog({ api, entry, action, notes, onNotes, onClose, onSuccess }: {
  api: SkillApi; entry: SkillEntry; action: SkillAction; notes: string; onNotes: (notes: string) => void;
  onClose: () => void; onSuccess: (versionId?: string) => void | Promise<void>;
}) {
  const t = useT();
  const proposed = action.type === "disable" ? { enabled: false } : action.type === "withdraw" ? { withdrawnVersionId: action.version.id } : null;
  const impacts = useQuery({
    queryKey: ["skill-impact", entry.id, entry.revision, proposed], enabled: proposed !== null, retry: false,
    queryFn: () => readSkillImpact(api, entry, proposed!),
  });
  const references = useQuery({ queryKey: ["skill-delete-references", entry.id, entry.revision], enabled: action.type === "delete", retry: false,
    queryFn: () => api<ResourceReference[]>(`${skillPath}/${entry.id}/references`) });
  const base = `${skillPath}/${entry.id}`;
  const revision = { revision: entry.revision };
  const check = useQuery({
    queryKey: ["skill-draft-check", entry.id, entry.revision], enabled: action.type === "publish", retry: false, gcTime: 0,
    queryFn: () => api<{ fileCount: number }>(`${base}/draft/check`, "POST", revision),
  });
  const update = useMutation({
    mutationFn: async () => {
      switch (action.type) {
        case "publish": return (await api<SkillVersion>(base + "/publish", "POST", { ...revision, notes })).id;
        case "enable":
        case "disable": await api(base + "/enabled", "PATCH", { ...revision, enabled: action.type === "enable" }); break;
        case "delete": await api(base, "DELETE", revision); break;
        case "discard": await api(base + "/draft", "DELETE", revision); break;
        case "copy": await api(`${base}/versions/${action.version.id}/copy-draft`, "POST", revision); break;
        case "withdraw": await api(`${base}/versions/${action.version.id}`, "DELETE", revision); break;
        case "restore": await api(`${base}/versions/${action.version.id}/restore`, "POST", revision); break;
      }
      return undefined;
    },
    onSuccess: async (versionId) => { await onSuccess(versionId); onClose(); },
  });
  const isPublish = action.type === "publish";
  const error = update.error ?? impacts.error ?? references.error;
  const danger = ["disable", "withdraw", "delete", "discard"].includes(action.type);
  const blocked = action.type === "delete" ? !references.isSuccess || references.isFetching
    : isPublish ? !check.isSuccess || check.isFetching : !!proposed && !impacts.isSuccess;
  return <Modal open title={`${titles[action.type]} · ${entry.name}${"version" in action ? ` v${action.version.number}` : ""}`}
    width={isPublish ? 680 : 560} okText={isPublish ? t("common.publish") : titles[action.type]} cancelText={isPublish ? t("common.backToSettings") : t("common.cancel")}
    confirmLoading={update.isPending} okButtonProps={{ danger, disabled: blocked }}
    onOk={() => update.mutate()} onCancel={() => { if (!update.isPending) onClose(); }}>
    <Space orientation="vertical" className="ms-full-width" size={12}>
      {action.type === "publish" ? <>
        <PublicationSummary api={api} organizationIds={entry.organizationIds} userIds={entry.userIds} enabled={entry.enabled}
          checks={check.error ? <Alert type="error" showIcon title={<FailureText failure={check.error}/>}/> : check.isFetching || !check.data
            ? <Space size={8}><Spin size="small"/>{t("skills.validatingPackage")}</Space>
            : <Typography.Text type="success">{t("skills.skillMdPathsAndFilesVerified")} {check.data.fileCount} {t("skills.files")}</Typography.Text>}
          impact={t("skills.thisBecomesTheCurrentReleasePinned")}/>
        <Form layout="vertical"><Form.Item label={t("common.releaseNotesOptional")} htmlFor="skill-release-notes" className="skill-notes-field">
          <Input.TextArea id="skill-release-notes" value={notes} onChange={(event) => onNotes(event.target.value)} disabled={update.isPending}
            maxLength={2000} showCount rows={3} placeholder={t("skills.describeChangesToSaveWithThis")}/>
        </Form.Item></Form>
      </> : action.type === "copy" ? <>
        <Typography.Text>{t("skills.useV")}{action.version.number} {t("skills.toCreateADraftKeepThe")}</Typography.Text>
        {entry.draft && <Alert type="warning" showIcon title={t("skills.thisWillReplaceThePendingDraft")}/>}
      </> : <Typography.Text>{descriptions[action.type]}</Typography.Text>}
      {proposed && (impacts.isPending ? <Spin size="small"/> : impacts.data?.length
        ? <DependencyImpactList api={api} impacts={impacts.data}/>
        : impacts.isSuccess && <Typography.Text type="secondary">{t("skills.noReferencesAffected")}</Typography.Text>)}
      {action.type === "delete" && <section><Typography.Title level={5}>{t("common.referencedResources")}</Typography.Title>
        {references.isPending ? <Spin size="small"/> : references.isSuccess && <ResourceReferenceList api={api} references={references.data}/>}
      </section>}
      {error && <Alert type="error" showIcon title={<FailureText failure={error}/>}/>}
    </Space>
  </Modal>;
}
