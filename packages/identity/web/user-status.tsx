import { FailureText } from "@mothership/ui";
import { useT } from "@mothership/ui/i18n";
import { Alert, Modal, Typography } from "antd";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { IdentityApi, PlatformUser } from "./user-management-types";

/** Confirms account-wide access changes while preserving independent organization and budget settings. */
export function UserStatusModal({ user, api, onClose }: { user: PlatformUser; api: IdentityApi; onClose: () => void }) {
  const t = useT();
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: () => api(`/api/users/${user.id}`, "PATCH", { active: !user.active }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: ["users"] }); onClose(); },
  });
  return <Modal open title={user.active ? t("identity.disableUser") : t("identity.restoreUser")} okText={user.active ? t("common.confirmDisable") : t("identity.confirmRestore")}
    okButtonProps={{ danger: user.active }} confirmLoading={mutation.isPending} cancelText={t("common.cancel")}
    onOk={() => { if (!mutation.isPending) mutation.mutate(); }}
    onCancel={() => { if (!mutation.isPending) onClose(); }} closable={!mutation.isPending} keyboard={!mutation.isPending}
    mask={{ closable: !mutation.isPending }} cancelButtonProps={{ disabled: mutation.isPending }}>
    <Typography.Paragraph><strong>{user.name}</strong> · {user.email}</Typography.Paragraph>
    <Typography.Paragraph>{user.active
      ? t("identity.disablingRevokesAllSessionsBlocksSign")
      : t("identity.signInAgainAfterRestorationDisabled")}</Typography.Paragraph>
    {user.active && user.role && <Alert type="warning" showIcon title={t("identity.disablingAlsoRevokesAccessGrantedBy")}/>}
    {mutation.error && <Alert type="error" showIcon title={t("identity.actionUnsuccessful")} description={<FailureText failure={mutation.error}/>}/>}
  </Modal>;
}
