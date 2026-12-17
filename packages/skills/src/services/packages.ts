import { SkillLimitError, skillFailure } from "../errors";
import { PublicationError, requirePublicationPermission, type SystemPublicationContext } from "@mothership/publications";
import type { SystemResourceEntry } from "@mothership/publications/contracts";
import { isSkillManifest, skillArtifactName, type LegacySkillDefinition, type SkillDefinition, type SkillFile, type SkillImportResult, type SkillInspection, type SkillManifest } from "../../contracts";
import type { SkillArtifacts } from "../repositories/artifacts";
import { openSkillZip, type UploadFile } from "./archive";
import { digestBytes, legacyFiles, requireSkillPath, skillLimits, skillManifest, skillMetadata, validateManifest, validatePaths } from "./definition";

type Entry = SystemResourceEntry<SkillManifest, SkillDefinition, Date>;
type Actor = SystemPublicationContext<SkillManifest, SkillDefinition>["actor"];
type Store = {
  list: (actor: Actor) => Promise<Entry[]>;
  get: (actor: Actor, id: string) => Promise<Entry | null>;
  create: (actor: Actor, input: { key: string; name: string; definition: SkillManifest }) => Promise<Entry>;
  saveDraft: (actor: Actor, id: string, input: { name: string; definition: SkillManifest; revision: number }) => Promise<Entry>;
};

function compare(manifest: SkillManifest, sameName?: Entry) {
  const release = sameName?.versions.find(({ id }) => id === sameName.currentVersionId);
  // Reimporting the live bytes is a no-op even if a different replacement draft is pending.
  const matchesRelease = release && isSkillManifest(release.definition) && release.definition.digest === manifest.digest;
  const base = matchesRelease ? release.definition : sameName?.draft?.definition ?? release?.definition;
  const previous = new Map(!base ? [] : isSkillManifest(base)
    ? base.files.map(({ path, sha256 }) => [path, sha256] as const)
    : [...legacyFiles(base, "enterprise-" + sameName!.key + "-v" + release!.number)]
      .map(([path, content]) => [path, digestBytes(content)] as const));
  const diff: SkillInspection["packages"][number]["diff"] = { added: [], changed: [], removed: [] };
  for (const file of manifest.files) {
    const digest = previous.get(file.path);
    if (digest === undefined) diff.added.push(file.path);
    else if (digest !== file.sha256) diff.changed.push(file.path);
    previous.delete(file.path);
  }
  diff.removed = [...previous.keys()].sort();
  return { diff, existing: sameName ? { id: sameName.id, revision: sameName.revision, hasDraft: !!sameName.draft } : null,
    unchanged: !!base && isSkillManifest(base) && base.digest === manifest.digest };
}

function partition(entries: UploadFile[]) {
  for (const { path } of entries) requireSkillPath(path);
  const files = entries.filter(({ directory }) => !directory);
  const candidates = files.filter(({ path }) => path === "SKILL.md" || path.endsWith("/SKILL.md"))
    .map(({ path }) => path.slice(0, -"SKILL.md".length)).sort((a, b) => a.length - b.length);
  const roots: string[] = [];
  for (const candidate of candidates) if (!roots.some((root) => candidate.startsWith(root))) {
    roots.push(candidate);
    if (roots.length > skillLimits.packages) throw new SkillLimitError("SKILL_BATCH_LIMIT", { limit: skillLimits.packages });
  }
  if (!roots.length) throw new PublicationError(422, "找不到根文件 SKILL.md", "SKILL_ROOT_MISSING");
  const byRoot = new Map(roots.map((root) => [root, [] as UploadFile[]]));
  const outside = new Set<string>();
  const boundary: { path: string; directory?: boolean }[] = [];
  const explicitDirectories = new Set<string>();
  for (const file of entries) {
    const root = roots.find((candidate) => file.path.startsWith(candidate));
    if (root !== undefined) {
      const path = file.path.slice(root.length);
      byRoot.get(root)!.push({ ...file, path });
    } else {
      boundary.push(file);
      if (file.directory) { explicitDirectories.add(file.path); continue; }
      // Parent folders can hold multiple packages. Report unrelated content without associating it with a package.
      const segments = file.path.split("/");
      const branch = segments.findIndex((_, index) => !roots.some((candidate) =>
        candidate.startsWith(segments.slice(0, index + 1).join("/") + "/")));
      outside.add(segments.slice(0, branch + 1).join("/"));
    }
  }
  // Keep collisions between package roots or unassigned members fatal to the whole batch.
  for (const root of roots) {
    const path = root.slice(0, -1);
    if (path && !explicitDirectories.has(path)) boundary.push({ path, directory: true });
  }
  validatePaths(boundary);
  return { byRoot, outside: [...outside].sort() };
}

/** Validates and compares packages before applying any publication change. */
export function createSkillPackages(store: Store, artifacts: SkillArtifacts) {
  return {
    async inspect(actor: Actor, files: File[], paths: string[], target?: string): Promise<SkillInspection> {
      requirePublicationPermission(actor, "skill.write");
      if (!files.length || paths.length !== files.length || files.length > skillLimits.files * skillLimits.packages)
        throw new PublicationError(422, "上传的文件数量或路径不匹配", "SKILL_PATH_COUNT_MISMATCH");
      if (files.reduce((sum, file) => sum + file.size, 0) > skillLimits.batch) throw new SkillLimitError("SKILL_BATCH_SIZE_LIMIT", { maxBytes: skillLimits.batch });
      const zip = files.length === 1 && /\.zip$/i.test(paths[0]!);
      if (zip) requireSkillPath(paths[0]!);
      const archive = zip ? await openSkillZip(files[0]!) : null;
      let uploadId: string | undefined;
      try {
        const members = archive?.files ?? files.map((file, index) => ({
          path: paths[index]!, size: file.size, bytes: async () => Buffer.from(await file.arrayBuffer()),
        }));
        const { byRoot, outside } = partition(members);
        const targetEntry = target ? await store.get(actor, target) : null;
        if (target && !targetEntry) throw new PublicationError(404, "找不到要覆盖的 Skill", "SKILL_OVERRIDE_MISSING");
        if (targetEntry && (byRoot.size !== 1 || outside.length))
          throw new PublicationError(422, "上传覆盖只接受当前 Skill 的完整包。如需导入多个包，请使用列表的批量上传。", "SKILL_OVERRIDE_INVALID_LAYOUT");
        const targetMismatch = new PublicationError(422, "包内标识与当前 Skill 不同。请上传对应的包，或使用列表的批量上传。", "SKILL_OVERRIDE_NAME_MISMATCH");
        const existing = new Map<string, Entry | null>();
        for (const entry of targetEntry ? [targetEntry] : await store.list(actor)) {
          const name = skillArtifactName(entry.key, entry.id);
          // Even a manually chosen key equal to another resource's mapped UUID must not redirect an upload.
          existing.set(name, existing.has(name) ? null : entry);
        }
        uploadId = await artifacts.start();
        const inspection: SkillInspection = { uploadId, packages: [],
          failures: outside.map((name) => ({ name, code: "SKILL_OUTSIDE_ROOT", error: "此路径不在任何包含 SKILL.md 的目录中" })) };
        const seen = new Set<string>();
        for (const [root, members] of byRoot) {
          const id = crypto.randomUUID();
          const directory = root.split("/").at(-2);
          let label = directory ?? paths[0]!;
          try {
            validatePaths(members);
            const packageFiles = members.filter(file => !file.directory);
            if (packageFiles.length > skillLimits.files || packageFiles.reduce((sum, item) => sum + item.size, 0) > skillLimits.package)
              throw new SkillLimitError("SKILL_PACKAGE_LIMIT", { maxFiles: skillLimits.files, maxBytes: skillLimits.package });
            const oversized = packageFiles.find(({ size }) => size > skillLimits.file);
            if (oversized) throw new SkillLimitError("SKILL_FILE_SIZE_LIMIT", { maxBytes: skillLimits.file });
            const entrypoint = packageFiles.find(({ path }) => path === "SKILL.md")!;
            const source = await entrypoint.bytes();
            const metadata = skillMetadata(source, directory);
            if (targetEntry && metadata.name !== skillArtifactName(targetEntry.key, targetEntry.id)) throw targetMismatch;
            // A root ZIP has no directory label. Keep its inspected identity across staging failures.
            label = metadata.name;
            const match = existing.get(metadata.name);
            if (match === null) throw new PublicationError(422, "多个资源使用此制品名称，请在对应的 Skill 详情中上传覆盖。", "SKILL_AMBIGUOUS_NAME");
            if (seen.has(metadata.name)) throw new PublicationError(422, "同一批次内的 Skill 名称重复", "SKILL_DUPLICATE_NAME");
            const manifestFiles: SkillFile[] = [];
            for (const file of packageFiles) {
              const bytes = file === entrypoint ? source : await file.bytes();
              const sha256 = digestBytes(bytes);
              await artifacts.stageFile(uploadId, id, sha256, bytes);
              manifestFiles.push({ path: file.path, size: bytes.length, sha256 });
            }
            const manifest = skillManifest(metadata, manifestFiles);
            seen.add(metadata.name);
            inspection.packages.push({ id, name: metadata.name, manifest, ...compare(manifest, match) });
          } catch (error) {
            if (error === targetMismatch) throw error;
            await artifacts.dropPackage(uploadId, id);
            inspection.failures.push({ name: label, ...skillFailure(error, "inspect") });
          }
        }
        await artifacts.savePreview(inspection, actor.userId);
        return inspection;
      } catch (error) {
        if (uploadId) await artifacts.drop(uploadId);
        throw error;
      } finally { archive?.close(); }
    },
    async import(actor: Actor, uploadId: string, selections: { id: string }[]): Promise<SkillImportResult[]> {
      requirePublicationPermission(actor, "skill.write");
      const preview = await artifacts.loadPreview(uploadId, actor.userId);
      const checked = new Map(preview.packages.map((entry) => [entry.id, entry]));
      if (new Set(selections.map(({ id }) => id)).size !== selections.length || selections.some(({ id }) => !checked.has(id)))
        throw new PublicationError(422, "请选择本次检查中的 Skill", "SKILL_SELECTION_INVALID");
      const results: SkillImportResult[] = [];
      for (const { id } of selections) {
        const item = checked.get(id)!;
        try {
          const previous = item.existing && await store.get(actor, item.existing.id);
          if (item.existing && previous?.revision !== item.existing.revision)
            throw new PublicationError(409, "Skill 已有变更，请重新上传检查", "SKILL_REINSPECT");
          if (item.unchanged && previous) {
            results.push({ id, resourceId: previous.id, status: "unchanged" });
            continue;
          }
          const name = previous && previous.key !== item.name ? previous.draft?.name ?? previous.name : item.name;
          // Promotion belongs to prepareDraft's transaction, so collection cannot race the insert.
          const input = { name, definition: { ...item.manifest, staging: { uploadId, packageId: id } } };
          const saved = previous
            ? await store.saveDraft(actor, previous.id, { ...input, revision: previous.revision })
            : await store.create(actor, { ...input, key: item.name });
          results.push({ id, resourceId: saved.id, status: previous ? "updated" : "created" });
        } catch (error) {
          results.push({ id, status: "failed", ...skillFailure(error, "import"),
            ...(error instanceof PublicationError && error.status === 409 ? { reinspectionRequired: true } : {}) });
        }
      }
      return results;
    },
  };
}

/** Materializes legacy text into a verified package with the resource's stable Skill name. */
export async function materializeLegacySkill(artifacts: SkillArtifacts, definition: LegacySkillDefinition, key: string) {
  validatePaths([{ path: "SKILL.md" }, ...(definition.files ?? [])]);
  const files = legacyFiles(definition, key);
  const entrypoint = files.get("SKILL.md")!;
  const manifest = validateManifest(skillManifest(skillMetadata(entrypoint, key), [...files].map(([path, bytes]) => ({
    path, size: bytes.length, sha256: digestBytes(bytes),
  }))), key);
  const staged = await artifacts.start();
  const packageId = crypto.randomUUID();
  try {
    for (const file of manifest.files) await artifacts.stageFile(staged, packageId, file.sha256, files.get(file.path)!);
    await artifacts.promote(staged, packageId, manifest.digest);
    return manifest;
  } finally { await artifacts.drop(staged); }
}

/** Checks manifest integrity, references and original metadata at the publication boundary. */
export async function verifySkillArtifact(artifacts: SkillArtifacts, definition: SkillManifest, key: string) {
  const manifest = validateManifest(definition, key);
  for (const file of manifest.files) {
    const bytes = await artifacts.read(manifest, file);
    if (file.path !== "SKILL.md") continue;
    const metadata = skillMetadata(bytes, manifest.name);
    if (metadata.description !== manifest.description)
      throw new PublicationError(422, "Skill 元数据与原始 SKILL.md 不匹配", "SKILL_METADATA_MISMATCH");
  }
  return manifest;
}
