/** Per-file integrity data for one immutable artifact. */
export type SkillFile = { path: string; size: number; sha256: string };

/** A complete Skill package, stored separately from its original file bytes. */
export type SkillManifest = {
  format: 1;
  name: string;
  description: string;
  digest: string;
  totalBytes: number;
  files: SkillFile[];
};

/** A migrated pre-package Skill, retained for existing published versions. */
export type LegacySkillDefinition = {
  description: string;
  instructions: string;
  files?: { path: string; text: string }[];
};

/** Both artifact packages and read-only legacy publications can be consumed by DSH. */
export type SkillDefinition = SkillManifest | LegacySkillDefinition;

/** Native DSH package names accept single hyphens between alphanumeric components. */
export function isSkillArtifactName(name: string) {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) && name.length <= 64;
}

/** Migration-era resource keys can be broader than native Skill package names. */
export function skillArtifactName(key: string, resourceId: string) {
  return isSkillArtifactName(key) ? key : "legacy-" + resourceId.replaceAll("-", "");
}

/** Detects artifact publications without importing server code into the UI. */
export function isSkillManifest(definition: SkillDefinition): definition is SkillManifest {
  return "format" in definition && definition.format === 1;
}

/** Recreates the entrypoint format used by migration-era text Skills. */
export function legacySkillEntrypoint(name: string, definition: LegacySkillDefinition) {
  return "---\nname: " + name + "\ndescription: " + JSON.stringify(definition.description) + "\n---\n\n" + definition.instructions + "\n";
}

/** Inspection records the compared revision and all changes before an import. */
export type SkillInspection = {
  uploadId: string;
  packages: {
    id: string;
    name: string;
    manifest: SkillManifest;
    existing: { id: string; revision: number; hasDraft: boolean } | null;
    diff: { added: string[]; changed: string[]; removed: string[] };
    unchanged: boolean;
  }[];
  failures: { name: string; error: string; code?: string; details?: unknown }[];
};

/** Independent result for one explicitly selected package. */
export type SkillImportResult = { id: string } & (
  { status: "created" | "updated" | "unchanged"; resourceId: string } |
  { status: "failed"; error: string; code?: string; details?: unknown; reinspectionRequired?: boolean }
);
