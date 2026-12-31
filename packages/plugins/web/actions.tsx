import { translate, useT } from "@mothership/ui/i18n";
import { DependencyWarnings, useGrantCheck } from "@mothership/publications/web";
import { pluginComponentCount } from "./localization";
import { Alert, Descriptions, Modal, Space, Typography } from "antd";
import { useMutation } from "@tanstack/react-query";
import { useRef } from "react";
import { FailureText, usePageLeaveRegistration, type BrowserApi } from "@mothership/ui";
import { currentPluginVersion, pluginAdminApi, type PluginAvailabilityAction, type PluginEntry } from "./resource";

const messages = {
  enable: {
  get title() { return translate("plugins.listPlugin"); },
  get confirm() { return translate("plugins.confirmListing"); },
  get impact() { return translate("plugins.keepExistingGrantsPreviouslyDisabledInstallations"); }
},
  disable: {
  get title() { return translate("plugins.disablePlugin"); },
  get confirm() { return translate("common.confirmDisable"); },
  get impact() { return translate("plugins.stopDistributionAndDisableManagedInstallations"); }
},
  withdraw: {
  get title() { return translate("plugins.unlistVersion"); },
  get confirm() { return translate("plugins.confirmUnlisting"); },
  get impact() { return translate("plugins.matchingInstallationsAreDisabledOnThe"); }
},
  restore: {
  get title() { return translate("common.restoreVersion"); },
  get confirm() { return translate("common.restoreVersion"); },
  get impact() { return translate("plugins.restoringKeepsTheCurrentReleaseAnd"); }
},
} as const;

/** Confirms and applies an availability change with the snapshot shown when the action was opened. */
export function PluginAvailabilityDialog({ api, entry, action, refresh, onClose }: {
  api: BrowserApi; entry: PluginEntry; action: PluginAvailabilityAction; refresh: () => Promise<void>; onClose: () => void;
}) {
  const t = useT();
  const submitting = useRef(false);
  const recheck = action.type === "enable" || action.type === "restore";
  const grants = useGrantCheck(api, "/api/plugins/" + entry.id, entry.revision, recheck, action.type === "restore" ? action.version.id : undefined);
  const blocked = recheck && (!grants.isSuccess || grants.isFetching);
  const message = messages[action.type];
  const version = "version" in action ? ` v${action.version.definition.packageVersion}` : "";
  const mutation = useMutation({
    mutationFn: async () => { await pluginAdminApi(api).changeAvailability(entry, action); },
    onSuccess: async () => { await refresh(); onClose(); },
    onError: async error => { if ("status" in error && error.status === 409) await refresh(); },
  });
  const pending = mutation.isPending;
  const error = mutation.error;
  const conflict = error && "status" in error && error.status === 409;
  usePageLeaveRegistration(true, { pending, dirty: false });

  function confirm() {
    if (submitting.current || conflict || blocked) return;
    submitting.current = true;
    void mutation.mutateAsync().catch(() => undefined).finally(() => { submitting.current = false; });
  }

  return <Modal open width={560} title={`${message.title} · ${entry.name}${version}`}
    closable={!pending} keyboard={!pending} mask={{ closable: !pending }} onCancel={() => { if (!submitting.current) onClose(); }}
    okText={error && !conflict ? t("common.retry") : message.confirm} cancelText={t("common.cancel")} confirmLoading={pending}
    cancelButtonProps={{ disabled: pending }} okButtonProps={{ danger: action.type === "disable" || action.type === "withdraw", disabled: !!conflict || blocked }}
    onOk={confirm}>
    <Space orientation="vertical" size={12} className="ms-full-width plugin-break">
      <Descriptions size="small" column={1} items={[
        { key: "target", label: t("plugins.appliesTo"), children: t("plugins.entireBundleAndAllComponents") },
        { key: "components", label: t("plugins.componentCount"), children: pluginComponentCount(("version" in action ? action.version : currentPluginVersion(entry))?.definition.components) },
      ]}/>
      {recheck && <DependencyWarnings check={grants}/>}
      <Typography.Text type="secondary">{entry.forceInstall && recheck ? t("plugins.forceInstallHelp") : message.impact}</Typography.Text>
      {error && <Alert type={conflict ? "warning" : "error"} showIcon title={conflict ? t("plugins.pluginStatusChanged") : t("plugins.actionIncomplete")}
        description={<FailureText failure={error} summary={conflict ? t("plugins.closeAndReopenToReviewThe") : undefined}/>}/>}
    </Space>
  </Modal>;
}
