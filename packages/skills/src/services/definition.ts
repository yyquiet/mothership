import { PublicationError, type DefinitionContext } from "@mothership/publications";
import type { SkillDefinition } from "../definition";

/** Validates text files before accepting a Skill bundle for materialization. */
export function validateSkill(input: SkillDefinition, key: string) {
  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(key) || key.startsWith("enterprise-"))
    throw new PublicationError(422, "Skill key must use lowercase words separated by hyphens");
  if (!input.description.trim() || !input.instructions.trim()) throw new PublicationError(422, "Description and instructions are required");
  const seen = new Set<string>();
  let size = Buffer.byteLength(input.instructions);
  for (const { path, text } of input.files ?? []) {
    const segments = path.split("/");
    if (segments.some((part) => !/^[a-z0-9][a-z0-9_.-]*$/i.test(part)) ||
      !/\.(md|txt|csv|json)$/i.test(path) || /(^|\/)skill\.md$/i.test(path) || seen.has(path.toLowerCase()) || text.includes("\0"))
      throw new PublicationError(422, "Use distinct Markdown, text, CSV or JSON references under the Skill directory");
    seen.add(path.toLowerCase());
    size += Buffer.byteLength(text);
  }
  if ([...seen].some((path) => path.split("/").some((_, i, parts) => i > 0 && seen.has(parts.slice(0, i).join("/")))))
    throw new PublicationError(422, "Reference paths conflict");
  if (size > 256_000 || input.instructions.includes("\0") || input.description.includes("\0"))
    throw new PublicationError(422, "Skill must be text and at most 256 KB");
  return input;
}

/** Validates the bundle against the published resource key. */
export function prepareSkillDefinition(input: SkillDefinition, { key }: DefinitionContext) {
  return validateSkill(input, key ?? "");
}
