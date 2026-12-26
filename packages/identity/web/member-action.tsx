import { FailureText } from "@mothership/ui";
import { useT } from "@mothership/ui/i18n";
import { useState } from "react";
import { Alert, Modal, Radio, Space } from "antd";
import { useMutation } from "@tanstack/react-query";

export type MemberAction = "remove" | "disable" | "restore";
/** Confirms the membership change and, for removal, its workspace disposition. */
type MemberActionProps = {
  canDeleteWorkspace: boolean; action: MemberAction; member: { id: string; generation: string; name: string }; workspace?: { persistent: boolean } | null; base: string;
  api: <T>(path: string, method?: string, data?: unknown) => Promise<T>; onClose: () => void; onSaved: () => void;
};

export function MemberActionModal({ action, member, workspace, canDeleteWorkspace, api, base, onClose, onSaved }: MemberActionProps) {
  const t = useT();
  const [choice, setChoice] = useState("retain");
  const remove = action === "remove", disable = action === "disable";
  const title = remove ? t("identity.removeFromOrganization") : disable ? t("identity.disableMember") : t("identity.restoreMember");
  const mutation = useMutation({ mutationFn: () => api(base + "/members/" + member.id, remove ? "DELETE" : "PATCH",
    remove ? { generation: member.generation, workspace: !canDeleteWorkspace || workspace === null ? "retain" : choice } : { active: !disable }), onSuccess: onSaved });
  return <Modal open title={title} okText={remove ? t("identity.confirmRemoval") : disable ? t("common.confirmDisable") : t("identity.confirmRestore")} okButtonProps={{ danger: remove || disable }}
    onOk={() => mutation.mutate()} confirmLoading={mutation.isPending} onCancel={() => { if (!mutation.isPending) onClose(); }}>
    <p><strong>{member.name}</strong> · {remove ? t("identity.accessToThisOrganizationEndsImmediately") :
      disable ? t("identity.suspendAccessHereAndRequestWorkspace") : t("identity.restoreAccessHereTheMemberCan")}</p>
    {remove && workspace === undefined && <Alert type="info" title={t("identity.workspaceStatusUnconfirmedYourSelectionApplies")}/>}
    {remove && workspace !== null && <Radio.Group value={canDeleteWorkspace ? choice : "retain"} onChange={e => setChoice(e.target.value)}><Space orientation="vertical">
      <Radio value="retain">{t("identity.stopAndKeepWorkspace")}<small className="ms-cell-note">{t("identity.inviteThisAccountBackToRestore")}</small></Radio>
      {canDeleteWorkspace && <Radio value="delete">{t("identity.alsoDeleteWorkspace")}<small className="ms-cell-note">{t("identity.permanentlyDeleteTheWorkspaceAndAll")}</small></Radio>}
    </Space></Radio.Group>}
    {workspace && !workspace.persistent && (disable || (remove && choice === "retain")) && <Alert type="warning" title={t("identity.storagePersistenceHasNotBeenVerified")}/>}
    {mutation.error && <Alert type="error" title={<FailureText failure={mutation.error}/>}/>}
  </Modal>;
}
