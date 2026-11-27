import { PublicationError, type SystemPublicationContext, type ResourceScope } from "@mothership/publications";
import type { OrganizationIds } from "@mothership/publications/contracts";
import type { AgentDefinition, AgentDraft } from "../../contracts";

type Context = SystemPublicationContext<AgentDraft, AgentDefinition>;
type Connection = Context["connection"];
type DependencyVersion = { id: string; number: number; definition: unknown };
type DependencyPublication = {
  resource: { id: string; key: string; name: string; organizationIds: OrganizationIds };
  version: DependencyVersion;
};

type DependencySource = {
  currentVersion(resourceId: string, connection?: Connection): Promise<DependencyPublication | null>;
  publishedVersion(versionId: string, connection?: Connection): Promise<DependencyPublication | null>;
  visible(scope: ResourceScope, versionId: string): Promise<DependencyPublication | null>;
  list(actor: Context["actor"], connection?: Connection): Promise<{ id: string; versions: DependencyVersion[] }[]>;
};

/** Reads of Agent dependencies delegated by the application. */
export type AgentResources = { skills: DependencySource; mcp: DependencySource };

function skillName({ resource: { key }, version: { definition, number } }: DependencyPublication) {
  // Old text definitions did not store a package name.
  return definition && typeof definition === "object" && "name" in definition && typeof definition.name === "string"
    ? definition.name : `enterprise-${key}-v${number}`;
}

const labels = { skills: "Skill", mcp: "MCP" } as const;
type Kind = keyof typeof labels;

/** Selects the browser and runtime fields, omitting the retired model pin on migrated versions. */
export function presentAgentDefinition({ description, instructions, skills = [], mcp = [] }: AgentDefinition) {
  return { description, instructions, skills, mcp };
}

/** Validates pinned dependencies and authorization against the same publication connection. */
export function createAgentDependencyRules(resources: AgentResources) {
  async function existingPins(kind: Kind, { actor, connection, entry }: Context): Promise<Record<string, string>> {
    if (entry?.draft?.definition.pins) return entry.draft.definition.pins[kind];
    const published = entry?.versions.find(({ id }) => id === entry.currentVersionId);
    const ids = new Set(published?.definition[kind] ?? []);
    if (ids.size === 0) return {};
    // The admin listing also identifies withdrawn versions that must remain pinned during edits.
    const catalog = await resources[kind].list(actor, connection);
    return Object.fromEntries(catalog.flatMap(({ id, versions }) => versions
      .filter((version) => ids.has(version.id)).map((version) => [id, version.id])));
  }

  async function pin(kind: Kind, input: AgentDraft, context: Context) {
    const existing = input.refreshDependencies ? {} : await existingPins(kind, context);
    return Object.fromEntries(await Promise.all((input[kind] ?? []).map(async (resourceId) => {
      const retained = existing[resourceId];
      if (retained) return [resourceId, retained];
      const current = await resources[kind].currentVersion(resourceId, context.connection);
      if (!current) throw new PublicationError(422, `所选 ${labels[kind]} 没有可用的当前版本`);
      return [resourceId, current.version.id];
    })));
  }

  async function resolve(kind: Kind, versionIds: string[], connection: Connection) {
    return Promise.all(versionIds.map(async (id) => {
      const publication = await resources[kind].publishedVersion(id, connection);
      if (!publication) throw new PublicationError(422, `固定的 ${labels[kind]} 版本已失效，请检查依赖`);
      return publication;
    }));
  }

  async function resolveDraft(kind: Kind, definition: AgentDraft, connection: Connection) {
    const pinned = definition.pins?.[kind] ?? {};
    const ids = definition[kind] ?? [];
    if (Object.keys(pinned).length !== ids.length || ids.some((id) => !Object.hasOwn(pinned, id))) {
      throw new PublicationError(422, `所选 ${labels[kind]} 缺少固定版本，请更新依赖`);
    }
    const refs = await resolve(kind, ids.map((id) => pinned[id]!), connection);
    if (refs.some(({ resource }, index) => resource.id !== ids[index])) {
      throw new PublicationError(422, `固定的 ${labels[kind]} 版本不属于所选资源`);
    }
    return refs;
  }

  function assertUniqueSkills(refs: DependencyPublication[]) {
    const names = new Set<string>();
    for (const publication of refs) {
      const name = skillName(publication);
      if (names.has(name)) throw new PublicationError(422, `Skill 原始名称「${name}」重复`);
      names.add(name);
    }
  }

  async function preparePublish(definition: AgentDraft, { connection }: Pick<Context, "connection">) {
    const [skillRefs, mcpRefs] = await Promise.all([resolveDraft("skills", definition, connection), resolveDraft("mcp", definition, connection)]);
    assertUniqueSkills(skillRefs);
    return {
      description: definition.description,
      instructions: definition.instructions,
      skills: skillRefs.map(({ version }) => version.id),
      mcp: mcpRefs.map(({ version }) => version.id),
    };
  }

  async function validateOrganizations({ connection, organizationIds, versions }: Pick<Context, "connection" | "organizationIds"> & {
    versions: { definition: AgentDefinition }[];
  }) {
    if (organizationIds?.length === 0) return;
    const refs = await Promise.all((["skills", "mcp"] as const).map((kind) =>
      resolve(kind, [...new Set(versions.flatMap(({ definition }) => definition[kind] ?? []))], connection)));
    for (const { resource, version } of refs.flat()) {
      const allowed = resource.organizationIds;
      if (allowed !== null && (organizationIds === null || organizationIds.some((id) => !allowed.includes(id)))) {
        throw new PublicationError(422, `依赖「${resource.name} · v${version.number}」的组织授权未覆盖 Agent 的授权范围`);
      }
    }
  }

  return {
    async prepareDraft(input: AgentDraft, context: Context) {
      const description = input.description.trim(), { instructions } = input;
      if (!description || !instructions.trim() || description.includes("\0") || instructions.includes("\0")) {
        throw new PublicationError(422, "请填写用途与系统指令");
      }
      const [skills, mcp] = await Promise.all([pin("skills", input, context), pin("mcp", input, context)]);
      return { description, instructions, skills: input.skills ?? [], mcp: input.mcp ?? [], pins: { skills, mcp } };
    },
    preparePublish,
    validateOrganizations,
    /** Uses the publication rules for a preview. The write checks them again under the publication lock. */
    async check(entry: NonNullable<Context["entry"]>, connection: Connection) {
      if (!entry.draft) return { issues: ["请先保存草稿"] };
      try {
        const definition = await preparePublish(entry.draft.definition, { connection });
        await validateOrganizations({ connection, organizationIds: entry.organizationIds,
          versions: [{ definition }, ...entry.versions.filter(({ withdrawnAt }) => withdrawnAt === null)] });
        return { issues: [] };
      } catch (error) {
        if (error instanceof PublicationError) return { issues: [error.message] };
        throw error;
      }
    },
  };
}

/** Returns both dependency sets only while every referenced version is accessible. */
export function resolveVisibleDependencies(resources: AgentResources) {
  return async (scope: ResourceScope, definition: AgentDefinition) => {
    const [skillRefs, mcpRefs] = await Promise.all([
      Promise.all((definition.skills ?? []).map((id) => resources.skills.visible(scope, id))),
      Promise.all((definition.mcp ?? []).map((id) => resources.mcp.visible(scope, id))),
    ]);
    const skills = skillRefs.filter((item) => item !== null);
    const mcp = mcpRefs.filter((item) => item !== null);
    if (skills.length !== skillRefs.length || mcp.length !== mcpRefs.length || new Set(skills.map(skillName)).size !== skills.length) return null;
    return { skills, mcp };
  };
}
