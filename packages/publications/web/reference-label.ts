import { translate } from "@mothership/ui/i18n";
import type { ResourceReference } from "../contracts";

/** Keep resource names as entered, including when the console language changes. */
export function referenceLabel(reference: ResourceReference) {
  if ("kind" in reference) return {
    key: reference.resourceId + ":" + reference.versionId,
    label: translate("publications.pluginReference", { name: reference.resourceName, version: reference.versionNumber }),
  };
  const version = reference.agentVersionNumber === null ? translate("common.draft") : "v" + reference.agentVersionNumber;
  return { key: reference.agentId + ":" + (reference.agentVersionId ?? "draft"), label: reference.agentName + " · " + version };
}
