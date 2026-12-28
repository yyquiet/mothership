import { translate } from "@mothership/ui/i18n";
import type { BrowserApi } from "@mothership/ui";
import type { ResourceDependencyImpact, ResourceImpactProposal, SystemResourceEntry } from "@mothership/publications/contracts";
import type { ResourceDefinition, ResourceType } from "../contracts";

/** Shared publication endpoint and active type catalog. */
export const path = "/api/extension-resources";
export const typePath = "/api/extension-resource-types";

/** The host computes compatibility against the currently running type for each immutable release. */
export type Entry = SystemResourceEntry<ResourceDefinition, ResourceDefinition & { available: boolean }>;
/** Immutable version with the current compatibility result. */
export type Release = Entry["versions"][number];

/** Keep the observed installation and generation on requests from shared history and grant drawers as well. */
export function resourceApi(api: BrowserApi, { type, installationId, generation }: ResourceType): BrowserApi {
  const query = new URLSearchParams({ type, installationId, generation });
  const scoped = (url: string) => url === path || url.startsWith(path + "/") ? url + "?" + query : url;
  const request: BrowserApi = (url, method, data, signal, headers) => api(scoped(url), method, data, signal, headers);
  request.page = api.page;
  request.receipt = (url, ...args) => api.receipt(scoped(url), ...args);
  request.raw = api.raw;
  return request;
}

/** Withdrawal never chooses an earlier version. */
export function current(entry: Entry) {
  return entry.versions.find(version => version.id === entry.currentVersionId);
}

/** Compare all declared fields, including removed fields when the active type has changed. */
export function contentRows(entry: Entry) {
  const draft = entry.draft;
  const release = current(entry);
  const published = release?.definition;
  const candidate = draft?.definition;
  const fields = { ...published?.fields, ...candidate?.fields };
  return [
    { key: "name", label: translate("common.name"), published: release?.name, draft: draft?.name },
    { key: "tool", label: translate("extensionResources.readOnlyTools"), published: published && published.tool + translate("extensionResources.protocol") + published.protocol,
      draft: candidate && candidate.tool + translate("extensionResources.protocol") + candidate.protocol },
    { key: "inputs", label: translate("extensionResources.inputKeys"),
      published: published && Object.keys(published.inputs).sort().join(", "), draft: candidate && Object.keys(candidate.inputs).sort().join(", ") },
    ...Object.entries(fields).map(([key, label]) => ({
      key: "field." + key, label, published: published?.values[key], draft: candidate?.values[key],
    })),
  ];
}

/** Always preview changes against the revision the operator opened. */
export function readImpact(api: BrowserApi, entry: Entry, proposal: ResourceImpactProposal) {
  return api<ResourceDependencyImpact[]>(path + "/" + entry.id + "/impact", "POST", { ...proposal, revision: entry.revision });
}
