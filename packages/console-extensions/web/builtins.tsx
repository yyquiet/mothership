import { translate, useT } from "@mothership/ui/i18n";
import { Badge, Tag } from "antd";
import { LockOutlined, SettingOutlined } from "@mothership/ui";
import type { Builtin } from "../contracts";
const labels: Record<string, [string, string]> = {
  get identity(): [string, string] { return [translate("extensions.identityAndSessions"), translate("extensions.signInVerifySessionsAndSign")]; },
  get "organization-management"(): [string, string] { return [translate("extensions.organizationsAndMembers"), translate("extensions.manageUsersInvitationsOrganizationsAndAccess")]; },
  get cloud(): [string, string] { return [translate("common.cloudWorkspace"), translate("extensions.assignInstancesAndManageCloudWorkspace")]; },
  get local(): [string, string] { return [translate("extensions.localWorkspace"), translate("extensions.connectToWorkspacesOnMemberDevices")]; },
  get scheduler(): [string, string] { return [translate("common.scheduler"), translate("extensions.manageScheduledTasksAndRunHistory")]; },
  get models(): [string, string] { return [translate("common.modelGateway"), translate("extensions.manageModelsBudgetsAndUsage")]; },
  get skills(): [string, string] { return ["Skill", translate("extensions.manageSkillVersionsDeliveryAndAccess")]; },
  get mcp(): [string, string] { return ["MCP", translate("extensions.hostEnterpriseToolsAndServices")]; },
  get knowledge(): [string, string] { return [translate("common.knowledgeBases"), translate("extensions.manageKnowledgeAndAccess")]; },
  get "knowledge-native"(): [string, string] { return [translate("extensions.nativeKnowledgeIntegration"), translate("extensions.provideKnowledgeRetrievalForWorkspaces")]; },
  get "console-extensions"(): [string, string] { return [translate("common.consoleExtensions"), translate("extensions.installActivateAndRecoverEnterpriseExtensions")]; },
  get "extension-resources"(): [string, string] { return [translate("extensions.extensionResourceService"), translate("extensions.versionAuthorizeAndInvokeResourcesDeclared")]; },
  get agents(): [string, string] { return [translate("common.customAgents"), translate("extensions.publishAgentsAndManagePinnedDependencies")]; },
  get dsh(): [string, string] { return [translate("extensions.dshIntegration"), translate("extensions.connectNativeWorkspacesToTheConsole")]; },
  get plugins(): [string, string] { return [translate("extensions.dshPluginCenter"), translate("extensions.reviewPublishAndAuthorizeWorkspacePlugins")]; },
};
/** Prefer the host key as a fallback when a newer module is present. */
export function builtinName(key: string) {
  return labels[key]?.[0] ?? key;
}
/** Read-only inventory. Conditional modules are switched at deployment time. */
export function BuiltinRow({ item }: { item: Builtin }) {
  const t = useT();
  const { key, conditional, configured } = item;
  return (
    <article className="console-ext-row">
      <div className="console-ext-icon">{conditional ? <SettingOutlined /> : <LockOutlined />}</div>
      <div className="console-ext-copy">
        <strong>{builtinName(key)}</strong>
        <small>{key}</small>
        <div>{labels[key]?.[1]}</div>
        {conditional && (
          <small>
            {key === "cloud"
              ? t("extensions.controlledBySandboxClusterSettings")
              : key === "local"
                ? t("extensions.controlledByLocalWorkspaceReleaseDirectory")
                : key === "scheduler" ? t("extensions.controlledBySchedulerDeploymentSettings") : t("extensions.controlledByKnowledgeServiceSettings")}
          </small>
        )}
      </div>
      <div className="console-ext-ops">
        <Badge status={configured ? "success" : "default"} text={configured ? t("common.running") : t("common.notConfigured")} />
        <Tag>{conditional ? t("extensions.controlledByDeploymentSettings") : t("extensions.required")}</Tag>
      </div>
    </article>
  );
}
