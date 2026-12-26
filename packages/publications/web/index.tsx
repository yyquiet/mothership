import type { BrowserApi } from "@mothership/ui";

/** Shared inputs for resource management pages. */
export type ResourcePageProps = {
  api: BrowserApi;
  organizationId: string;
  platformAdmin?: boolean;
};

export { organizationGrantLabels } from "./grant-policy";
export { DependencyImpactList, OrganizationGrantDrawer, resourceScopeLabel } from "./organization-grant";
export type { OrganizationGrantEntry } from "./organization-grant";
export { OrganizationScope, PublicationSummary, ResourceHistory, ResourceReferenceList, SystemResourceDrawer } from "./resource-detail";
export { DependencyWarnings, useGrantCheck } from "./dependency-warnings";
export { referenceLabel } from "./reference-label";
