import { PublicationError, type ResourceScope } from "@mothership/publications";
import { isSkillManifest, type SkillDefinition } from "../../contracts";
import type { SkillArtifacts } from "../repositories/artifacts";
import { legacyFiles, requireSkillPath } from "./definition";

const previewLimit = 2 * 1024 * 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
// oxlint-disable-next-line no-control-regex -- 用控制字符识别二进制内容，保留制表、换行和换页。
const binaryControls = /[\x00-\x08\x0b\x0e-\x1f\x7f-\x9f]/;

type SkillVersion = { resource: { id: string; key: string; currentVersionId: string | null };
  version: { id: string; number: number; definition: SkillDefinition } };

/** A bounded plain text preview of an authorized Skill file. */
export type SkillPreview = { path: string; size: number; text: string | null; reason?: "binary" | "too-large" };

const legacyKey = (key: string, number: number) => `enterprise-${key}-v${number}`;

/** Lists paths and byte sizes from the same immutable sources used by the runtime downloader. */
export function skillVersionFiles(definition: SkillDefinition, key: string, number: number): { path: string; size: number }[] {
  if (isSkillManifest(definition)) return definition.files.map(({ path, size }) => ({ path, size }));
  return Array.from(legacyFiles(definition, legacyKey(key, number))).flatMap(([path, bytes]) => {
    try { requireSkillPath(path); }
    catch (error) { if (error instanceof PublicationError) return []; throw error; }
    return [{ path, size: bytes.length }];
  });
}

function decodePreview(path: string, bytes: Uint8Array): SkillPreview {
  const unavailable = { path, size: bytes.length, text: null, reason: "binary" as const };
  try {
    const text = utf8.decode(bytes);
    return binaryControls.test(text) ? unavailable : { path, size: bytes.length, text };
  } catch (error) {
    if (error instanceof TypeError) return unavailable;
    throw error;
  }
}

/** Resolves Skill files only while the associated publication is current or pinned by a usable Agent. */
export function createSkillPreview(store: { visible(scope: ResourceScope, versionId: string): Promise<SkillVersion | null> },
  artifacts: Pick<SkillArtifacts, "read">, allowRuntimeVersion?: (scope: ResourceScope, versionId: string) => Promise<boolean>) {
  async function authorizedVersion(scope: ResourceScope, id: string, versionId: string) {
    const active = await store.visible(scope, versionId);
    if (!active || active.resource.id !== id || active.version.id !== versionId ||
      (active.resource.currentVersionId !== versionId && !await allowRuntimeVersion?.(scope, versionId))) {
      throw new PublicationError(404, "找不到 Skill 版本", "SKILL_VERSION_MISSING");
    }
    return active;
  }

  return async (scope: ResourceScope, id: string, versionId: string, path: string): Promise<SkillPreview> => {
    requireSkillPath(path);
    const { resource, version } = await authorizedVersion(scope, id, versionId);
    const { definition } = version;
    const tooLarge = (size: number): SkillPreview => ({ path, size, text: null, reason: "too-large" });
    const missing = () => new PublicationError(404, "找不到 Skill 文件", "SKILL_FILE_MISSING");

    if (!isSkillManifest(definition)) {
      const bytes = legacyFiles(definition, legacyKey(resource.key, version.number)).get(path);
      if (!bytes) throw missing();
      return bytes.length > previewLimit ? tooLarge(bytes.length) : decodePreview(path, bytes);
    }
    const entry = definition.files.find(file => file.path === path);
    if (!entry) throw missing();
    if (entry.size > previewLimit) return tooLarge(entry.size);
    const bytes = await artifacts.read(definition, entry);
    // A publication may be withdrawn or lose its final usable Agent pin while the disk read is pending.
    await authorizedVersion(scope, id, versionId);
    return decodePreview(path, bytes);
  };
}
