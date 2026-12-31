/** Organizational access: null grants every active organization; [] grants none. */
export type OrganizationIds = string[] | null;

/** Kinds owned and administered by the platform. */
export type SystemResourceKind = "skill" | "mcp" | "agent" | "knowledge" | "plugin" | "extensionResource";

/** System resource keys are URL and filesystem friendly; domains may impose stricter rules. */
export const systemResourceKeyPattern = "^[a-z0-9][a-z0-9_-]{0,63}$";

/** Stable identity and current policy of a platform resource. */
export type SystemResource<Stamp = string> = {
  id: string;
  kind: SystemResourceKind;
  key: string;
  name: string;
  enabled: boolean;
  /** 仅企业插件返回，独立于使用授权和上架状态。 */
  forceInstall?: boolean;
  organizationIds: OrganizationIds;
  userIds?: string[];
  revision: number;
  currentVersionId: string | null;
  updatedAt: Stamp;
};

/** Unpublished candidate; this revision changes only when candidate configuration changes. */
export type SystemDraft<Definition> = { name: string; definition: Definition; revision: number };

/** Immutable publication contents plus the version's current withdrawal state. */
export type SystemVersion<Definition, Stamp = string> = {
  id: string;
  resourceId: string;
  number: number;
  name: string;
  definition: Definition;
  notes: string | null;
  publishedAt: Stamp;
  withdrawnAt: Stamp | null;
};

/** Administration view of a resource and its versions, ordered newest first. */
export type SystemResourceEntry<Draft, Definition = Draft, Stamp = string> = SystemResource<Stamp> & {
  draft: SystemDraft<Draft> | null;
  versions: SystemVersion<Definition, Stamp>[];
};

/** A published version together with the current resource policy. */
export type SystemPublication<Definition, Stamp = string> = {
  resource: SystemResource<Stamp>;
  version: SystemVersion<Definition, Stamp>;
};

/** Audited changes to platform resources and their releases. */
export type SystemPublicationOperation = "create" | "saveDraft" | "copyDraft" | "publish" | "organizations" | "enabled" | "forceInstall" | "withdraw" | "restore" | "deleteDraft" | "delete" | "sourceUpdate";

/** Non-secret facts captured at the time of an administrative change, never reconstructed from current policy. */
export type SystemPublicationEventDetails = {
  actorEmail: string;
  organizationIds?: OrganizationIds;
  userIds?: string[];
  enabled?: boolean;
  forceInstall?: boolean;
  versionNumber?: number;
  draftRevision?: number;
};

/** An administrative action recorded against the stable resource ID. */
export type SystemPublicationEvent<Stamp = string> = {
  id: string;
  resourceId: string;
  versionId: string | null;
  userId: string;
  operation: SystemPublicationOperation;
  details: SystemPublicationEventDetails | null;
  at: Stamp;
};

/** Proposed access change used to preview references before a resource is changed. */
export type ResourceImpactProposal = {
  organizationIds?: OrganizationIds;
  userIds?: string[];
  enabled?: boolean;
  withdrawnVersionId?: string;
};

/** An Agent version or draft affected by a dependency's proposed policy. */
export type AgentReferenceFields = {
  agentId: string;
  agentName: string;
  agentVersionId: string | null;
  agentVersionNumber: number | null;
};

/** Discriminator keeps immutable plugin releases distinct from legacy Agent drafts and versions. */
export type PluginReferenceFields = { kind: "plugin"; resourceId: string; resourceName: string; versionId: string; versionNumber: number };
type ReferenceFields = AgentReferenceFields | PluginReferenceFields;
/** Exact versions and organizational access affected by a proposed dependency change. */
export type ResourceDependencyImpact = ReferenceFields & {
  dependencyVersionIds: string[];
  organizationIds: OrganizationIds;
  userIds?: string[];
  reason: "organization" | "disabled" | "withdrawn";
  futureOrganizations?: boolean;
};

/** Fixed references include drafts, immutable releases and ungranted resources, independently of policy-change impact. */
export type ResourceReference = ReferenceFields & { organizationIds: OrganizationIds; userIds?: string[]; dependencyVersionIds?: string[] };

/** Supplies a stable list key and a human-facing reference label without changing existing Agent DTOs. */
export function referenceLabel(reference: ResourceReference) {
  if ("kind" in reference) return { key: reference.resourceId + ":" + reference.versionId,
    label: "插件 " + reference.resourceName + " · v" + reference.versionNumber };
  return { key: reference.agentId + ":" + (reference.agentVersionId ?? "draft"),
    label: reference.agentName + " · " + (reference.agentVersionNumber === null ? "草稿" : "v" + reference.agentVersionNumber) };
}
