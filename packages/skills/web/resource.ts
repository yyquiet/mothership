import type { MessageKey } from "@mothership/ui/i18n";
import type { ResourceDependencyImpact, ResourceImpactProposal, ResourceReference, SystemResourceEntry, SystemVersion } from "@mothership/publications/contracts";
import type { ResourcePageProps } from "@mothership/publications/web";
import type { SkillDefinition, SkillManifest } from "../contracts";
import { displayFiles, type DisplayFile } from "./files";

export const skillPath = "/api/skills";
export type SkillApi = ResourcePageProps["api"];
export type SkillEntry = SystemResourceEntry<SkillManifest, SkillDefinition>;
export type SkillVersion = SystemVersion<SkillDefinition>;
export type SkillAction =
  | { type: "publish" | "enable" | "disable" | "discard" | "delete" }
  | { type: "withdraw" | "restore" | "copy"; version: SkillVersion };

/** Returns the current version, including a current pointer to a withdrawn version. */
export function currentSkillVersion(entry: SkillEntry) {
  return entry.versions.find(({ id }) => id === entry.currentVersionId);
}

/** Publication state and activation remain independent, including a withdrawn current pointer. */
export function skillBrowserStatuses(entry: SkillEntry) {
  type Status = { key: MessageKey; tone: "success" | "warning" | "error" | "neutral" };
  const version = currentSkillVersion(entry);
  const statuses: [Status, Status, ...Status[]] = [
    { key: !version ? "common.pendingRelease" : version.withdrawnAt ? "common.currentVersionWithdrawn" : "common.published2",
      tone: !version ? "warning" : version.withdrawnAt ? "error" : "success" },
    { key: entry.enabled ? "common.enabled" : "common.disabled", tone: entry.enabled ? "neutral" : "warning" },
  ];
  if (version && entry.draft) statuses.push({ key: "common.unpublishedDraftAvailable", tone: "warning" });
  return statuses;
}

export function skillRowStatuses(entry: SkillEntry) {
  const [publication, activation, ...additional] = skillBrowserStatuses(entry);
  if (!entry.enabled || publication.key !== "common.published2") return [publication, activation, ...additional];
  return [{ ...activation, tone: "success" as const }, ...additional];
}

/** Preserves the entrypoint bytes of read-only legacy versions in the admin viewer. */
export function legacySkillName(entry: SkillEntry, version: SkillVersion) {
  return "enterprise-" + entry.key + "-v" + version.number;
}

/** Lists files in the selected release or the unpublished workspace candidate. */
export function skillVersionFiles(entry: SkillEntry, version?: SkillVersion) {
  return version ? displayFiles(version.definition, legacySkillName(entry, version)) : entry.draft?.definition.files ?? [];
}

/** Computes the original file size, excluding artifact or archive overhead. */
export function skillFileBytes(files: readonly DisplayFile[]) {
  return files.reduce((sum, file) => sum + file.size, 0);
}

/** Counts each referring Agent draft or release once per Skill version it pins. */
export function skillReferenceCounts(references: readonly ResourceReference[]) {
  const counts = new Map<string, number>();
  for (const reference of references) {
    for (const id of new Set(reference.dependencyVersionIds)) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

/** Uses the existing revision guard when previewing a change in effective access. */
export function readSkillImpact(api: SkillApi, entry: SkillEntry, proposal: ResourceImpactProposal) {
  return api<ResourceDependencyImpact[]>(`${skillPath}/${entry.id}/impact`, "POST", { ...proposal, revision: entry.revision });
}
