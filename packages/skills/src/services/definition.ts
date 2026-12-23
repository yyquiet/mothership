import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { PublicationError } from "@mothership/publications";
import { isMap, parseDocument } from "yaml";
import { isSkillArtifactName, isSkillManifest, legacySkillEntrypoint, type SkillDefinition, type SkillFile, type SkillManifest } from "../../contracts";

const mib = 1024 * 1024;
export const skillLimits = { file: 20 * mib, package: 50 * mib, batch: 200 * mib, files: 1000, packages: 50 };
export const sha256 = /^[0-9a-f]{64}$/;
const reserved = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
// oxlint-disable-next-line no-control-regex -- 跨平台文件名不允许控制字符。
const invalidPathChars = /[\x00-\x1f\x7f\\:*?"<>|]/;
const ordering = (left: string, right: string) => left < right ? -1 : Number(left > right);

export function digestBytes(bytes: Buffer | string) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Rejects ambiguous segments before they can become paths on any supported filesystem. */
export function requireSkillPath(path: string) {
  if (typeof path !== "string" || !path || Buffer.byteLength(path) > 1024 || invalidPathChars.test(path) ||
      Buffer.from(path, "utf8").toString("utf8") !== path ||
      path.split("/").some((part) => !part || Buffer.byteLength(part) > 255 || /[. ]$/.test(part) || reserved.test(part))) {
    throw new PublicationError(422, "文件路径不安全", "SKILL_PATH_UNSAFE");
  }
  return path;
}

/** Checks case collisions in every path segment and rejects file/directory conflicts. */
export function validatePaths(entries: { path: string; directory?: boolean }[]) {
  const tree = new Map<string, { path: string; directory: boolean; explicit: boolean }>();
  for (const entry of entries) {
    const segments = requireSkillPath(entry.path).split("/");
    let path = "";
    for (const [index, segment] of segments.entries()) {
      path += (index === 0 ? "" : "/") + segment;
      const key = path.normalize("NFC").toLowerCase();
      const explicit = index === segments.length - 1;
      const directory = !explicit || !!entry.directory;
      const previous = tree.get(key);
      if (previous && (previous.path !== path || previous.directory !== directory || previous.explicit && explicit))
        throw new PublicationError(422, "文件路径重复或大小写冲突", "SKILL_PATH_CONFLICT");
      tree.set(key, { path, directory, explicit: explicit || !!previous?.explicit });
    }
  }
}

/** Reads only scalar metadata from the submitted entrypoint and leaves all file bytes intact. */
export function skillMetadata(entrypoint: Buffer, directory?: string) {
  try {
    const raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(entrypoint);
    // The native filesystem provider requires exact opening and closing delimiters.
    const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw);
    if (!match) throw new Error();
    const yaml = parseDocument(match[1]!);
    if (yaml.errors.length || !isMap(yaml.contents)) throw new Error();
    const fields = yaml.toJS({ maxAliasCount: 100 }) as Record<string, unknown>;
    const { name, description } = fields;
    if (typeof name !== "string" || !isSkillArtifactName(name))
      throw new PublicationError(422, "SKILL.md 的 name 必须是最多 64 个字符的小写字母、数字和连字符", "SKILL_NAME_INVALID");
    if (typeof description !== "string" || !description.trim() || description.length > 1024 || description.includes("\0"))
      throw new PublicationError(422, "SKILL.md 的 description 必须包含 1 至 1024 个字符", "SKILL_DESCRIPTION_INVALID");
    if (directory !== undefined && directory !== name)
      throw new PublicationError(422, "SKILL.md 的 name 必须和所在目录名称一致", "SKILL_DIRECTORY_MISMATCH");
    for (const legacy of ["disableModelInvocation", "modelInvocable", "userInvocable"])
      if (Object.hasOwn(fields, legacy)) throw new PublicationError(422, "SKILL.md 不支持调用字段", "SKILL_FIELD_UNSUPPORTED");
    for (const key of ["disable-model-invocation", "user-invocable"]) {
      if (!Object.hasOwn(fields, key)) continue;
      const policy = fields[key];
      if (typeof policy !== "boolean" && policy !== 0 && policy !== 1 &&
          (typeof policy !== "string" || !/^(?:0|1|true|false|yes|no|on|off)$/i.test(policy)))
        throw new PublicationError(422, "SKILL.md 的选项必须是布尔值", "SKILL_BOOLEAN_REQUIRED");
    }
    return { name, description };
  } catch (error) {
    if (error instanceof PublicationError) throw error;
    throw new PublicationError(422, "SKILL.md 必须包含有效的 UTF-8 和 YAML 元数据", "SKILL_YAML_INVALID");
  }
}


/** Builds canonical integrity metadata from independently hashed original files. */
export function skillManifest(metadata: Pick<SkillManifest, "name" | "description">, files: SkillFile[]): SkillManifest {
  const ordered = [...files].sort((a, b) => ordering(a.path, b.path));
  return {
    format: 1, ...metadata, files: ordered,
    digest: digestBytes(JSON.stringify(ordered.map(({ path, size, sha256 }) => ({ path, size, sha256 })))),
    totalBytes: ordered.reduce((sum, item) => sum + item.size, 0),
  };
}

/** Ensures an artifact reference and its manifest cannot diverge. */
export function validateManifest(value: SkillManifest, key?: string) {
  if (value.format !== 1 || typeof value.name !== "string" || !isSkillArtifactName(value.name) ||
      (key !== undefined && value.name !== key) ||
      typeof value.description !== "string" || !value.description.trim() || value.description.length > 1024 ||
      !Array.isArray(value.files) || !value.files.length || value.files.length > skillLimits.files ||
      !value.files.some(({ path }) => path === "SKILL.md") ||
      value.files.some(({ size, sha256: digest }) => !Number.isSafeInteger(size) || size < 0 || size > skillLimits.file ||
        typeof digest !== "string" || !sha256.test(digest))) {
    throw new PublicationError(422, "Skill 制品清单无效", "SKILL_MANIFEST_INVALID");
  }
  validatePaths(value.files);
  const actual = skillManifest({ name: value.name, description: value.description }, value.files);
  if (actual.digest !== value.digest || actual.totalBytes !== value.totalBytes || actual.totalBytes > skillLimits.package)
    throw new PublicationError(422, "Skill 制品摘要或大小不匹配", "SKILL_DIGEST_MISMATCH");
  return actual;
}

/** Generates a read-only download for a migration-era textual Skill. */
export function legacyFiles(definition: SkillDefinition, key: string) {
  if (isSkillManifest(definition)) return new Map<string, Buffer>();
  const files = new Map<string, Buffer>([["SKILL.md", Buffer.from(legacySkillEntrypoint(key, definition))]]);
  for (const file of definition.files ?? []) files.set(file.path, Buffer.from(file.text));
  return files;
}
