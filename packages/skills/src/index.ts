import { t, type Static } from "elysia";
import { PublicationError, publicationRoutes, type PublicationDependencies } from "@mothership/publications";

const schema = t.Object({
  description: t.String({ minLength: 1, maxLength: 500 }),
  instructions: t.String({ minLength: 1, maxLength: 64_000 }),
  files: t.Optional(t.Array(t.Object({
    path: t.String({ minLength: 1, maxLength: 180 }), text: t.String({ maxLength: 64_000 }),
  }), { maxItems: 25 })),
});
export type SkillDefinition = Static<typeof schema>;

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

/** Publishes text-only, versioned Skill bundles to authorized workspace manifests. */
export function createSkillsModule(deps: PublicationDependencies) {
  const { plugin, store } = publicationRoutes({
    ...deps, kind: "skill", path: "/api/organizations/:organizationId/skills", schema,
    prepare: (input, { key }) => validateSkill(input, key ?? ""),
  });
  return { plugin, current: store.current, visible: store.visible, published: store.published };
}
