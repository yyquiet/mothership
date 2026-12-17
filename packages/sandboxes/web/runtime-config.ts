import { translate } from "@mothership/ui/i18n";
/** Browser-only configuration for the two separately authorized management APIs. */
export const runtimePages = {
  workspace: { base: "/api/workspace-resources", get title() { return translate("common.workspaceResources"); }, get purpose() { return translate("common.workspace2"); }, tag: "usage:workspace",
    get description() { return translate("common.managePoolsNodesAndInstancesFor"); }, lease: 2592000, maxLease: 94608000 },
  tool: { base: "/api/sandbox-resources", get title() { return translate("common.sandboxResources"); }, get purpose() { return translate("sandboxes.toolSandbox"); }, tag: "usage:tool",
    get description() { return translate("sandboxes.managePoolsNodesAndSandboxInstances"); }, lease: 1800, maxLease: 7200 },
} as const;

/** The application fixes this kind when mounting a page; it is never a server request parameter. */
export type RuntimePageKind = keyof typeof runtimePages;
