import { hasGrantGap, type PublicationScope, PublicationError, type SystemPublicationContext, type ResourceScope } from "@mothership/publications";
import type { OrganizationIds } from "@mothership/publications/contracts";
import { agentPins, dependencyKinds as kinds, dependencyLabels as labels, type DependencyKind as Kind, selectionsFromVersionIds, type AgentDefinition, type AgentDraft } from "../../contracts";

type Context = SystemPublicationContext<AgentDraft, AgentDefinition>;
type Connection = Context["connection"];
type DependencyRead = Pick<Context, "actor" | "connection">;
type DependencyVersion = { id: string; number: number; definition: unknown };
type DependencyPublication = {
  resource: { id: string; key: string; name: string; organizationIds: OrganizationIds; userIds?: string[] };
  version: DependencyVersion;
};

type DependencySource = {
  currentVersion(resourceId: string, connection?: Connection): Promise<DependencyPublication | null>;
  publishedVersion(versionId: string, connection?: Connection): Promise<DependencyPublication | null>;
  visible(scope: ResourceScope, versionId: string): Promise<DependencyPublication | null>;
  list(actor: Context["actor"], connection?: Connection): Promise<{
    id: string; name: string; enabled: boolean; versions: (DependencyVersion & { withdrawnAt: Date | string | null })[];
  }[]>;
};

/** Reads of Agent dependencies delegated by the application. */
export type AgentResources = { skills: DependencySource; mcp: DependencySource; extensionResources?: DependencySource & {
  /** 仅目标版本的执行鉴权使用；依赖失联的登记只用于拒绝审计。 */
  visible(scope: ResourceScope, versionId: string, mode: "invocation"): Promise<DependencyPublication | null>;
}; knowledge?: DependencySource & {
  /** Current platform policy only; final delivery must not introduce another upstream wait. */
  policyVisible?: DependencySource["visible"];
  /** Administrative scope reads remain independent of live content availability. */
  grantScope?: (actor: Context["actor"], versionId: string, connection?: Connection) => Promise<PublicationScope | undefined>;
} };

const unavailableSource: DependencySource = {
  currentVersion: async () => null, publishedVersion: async () => null, visible: async () => null, list: async () => [],
};

function skillName({ resource: { key }, version: { definition, number } }: DependencyPublication) {
  // Old text definitions did not store a package name.
  return definition && typeof definition === "object" && "name" in definition && typeof definition.name === "string"
    ? definition.name : `enterprise-${key}-v${number}`;
}

/** Selects the browser and runtime fields, omitting the retired model pin on migrated versions. */
export function presentAgentDefinition({ description, instructions, skills = [], mcp = [], knowledge = [], extensionResources = [] }: AgentDefinition) {
  return { description, instructions, skills, mcp, ...(knowledge.length ? { knowledge } : {}),
    ...(extensionResources.length ? { extensionResources } : {}) };
}

/** Validates pinned dependencies and authorization against the same publication connection. */
export function createAgentDependencyRules(resources: AgentResources) {
  const sources = { ...resources, knowledge: resources.knowledge ?? unavailableSource,
    extensionResources: resources.extensionResources ?? unavailableSource };
  async function publishedPins(kind: Kind, definition: AgentDefinition | undefined, { actor, connection }: Context) {
    const ids = definition?.[kind] ?? [];
    // The administrative catalog includes withdrawn versions and their resource IDs.
    return ids.length ? selectionsFromVersionIds(ids, await sources[kind].list(actor, connection)) : {};
  }

  async function pin(kind: Kind, input: AgentDraft, context: Context) {
    const { actor, connection, entry } = context;
    const selected = input[kind] ?? [];
    const draft = entry?.draft?.definition;
    const published = entry?.versions.find(({ id }) => id === entry.currentVersionId)?.definition[kind] ?? [];
    const draftPins = draft?.pins?.[kind] ?? {};
    const needsPublished = published.length > 0 && selected.some((id) => !Object.hasOwn(draftPins, id));
    const catalog = needsPublished || input.refreshDependencies && selected.length
      ? await sources[kind].list(actor, connection) : [];
    const existing = needsPublished ? { ...selectionsFromVersionIds(published, catalog), ...draftPins } : draftPins;
    const rows = await Promise.all(selected.map(async (resourceId) => {
      const retained = existing[resourceId];
      const oldVersion = input.refreshDependencies && retained
        ? catalog.find(({ id }) => id === resourceId)?.versions.find(({ id }) => id === retained) : undefined;
      if (retained && !oldVersion) return { resourceId, versionId: retained };

      const current = await sources[kind].currentVersion(resourceId, connection);
      if (retained && oldVersion && (!current || current.version.number <= oldVersion.number)) return { resourceId, versionId: retained };
      if (!current) throw new PublicationError(422, `所选 ${labels[kind]} 没有可用的当前版本`, "AGENT_DEPENDENCY_NOT_CURRENT");
      return { resourceId, versionId: current.version.id, upgraded: retained };
    }));
    const pins = Object.fromEntries(rows.map(({ resourceId, versionId }) => [resourceId, versionId]));
    const expected = input.pins?.[kind];
    if (expected && (Object.keys(expected).length !== rows.length || rows.some(({ resourceId, versionId }) => expected[resourceId] !== versionId))) {
      throw new PublicationError(409, `${labels[kind]} 的版本已改变，请重新核对所选依赖`, "AGENT_DEPENDENCY_CHANGED");
    }
    const previousPins = Object.fromEntries(rows.flatMap(({ resourceId, upgraded }) => {
      const previous = draft?.previousPins?.[kind]?.[resourceId] ?? upgraded;
      return previous ? [[resourceId, previous]] : [];
    }));
    return { pins, previousPins };
  }

  async function resolve(kind: Kind, versionIds: string[], { actor, connection }: DependencyRead) {
    const refs = await Promise.all(versionIds.map((id) => sources[kind].publishedVersion(id, connection)));
    const missing = refs.findIndex((item) => !item);
    if (missing >= 0) {
      const versionId = versionIds[missing];
      const resource = (await sources[kind].list(actor, connection)).find(({ versions }) => versions.some(({ id }) => id === versionId));
      const version = resource?.versions.find(({ id }) => id === versionId);
      if (!resource || !version) throw new PublicationError(422, `固定的 ${labels[kind]} 版本不存在`, "AGENT_DEPENDENCY_MISSING");
      const [reason, code] = version.withdrawnAt ? ["已撤回", "AGENT_DEPENDENCY_WITHDRAWN"]
        : !resource.enabled ? ["已停用", "AGENT_DEPENDENCY_DISABLED"] : ["缺少有效配置", "AGENT_DEPENDENCY_INVALID"];
      throw new PublicationError(422, `${labels[kind]}「${resource.name} · v${version.number}」${reason}`, code);
    }
    return refs.filter((item) => item !== null);
  }

  async function resolveDraft(kind: Kind, definition: AgentDraft, context: DependencyRead) {
    const pinned = definition.pins?.[kind] ?? {};
    const ids = definition[kind] ?? [];
    if (Object.keys(pinned).length !== ids.length || ids.some((id) => !Object.hasOwn(pinned, id))) {
      throw new PublicationError(422, `所选 ${labels[kind]} 缺少固定版本，请更新依赖`, "AGENT_DEPENDENCY_UNPINNED");
    }
    const refs = await resolve(kind, ids.map((id) => pinned[id]!), context);
    if (refs.some(({ resource }, index) => resource.id !== ids[index])) {
      throw new PublicationError(422, `固定的 ${labels[kind]} 版本不属于所选资源`, "AGENT_DEPENDENCY_MISMATCH");
    }
    return refs;
  }

  function assertUniqueSkills(refs: DependencyPublication[]) {
    const names = new Set<string>();
    for (const publication of refs) {
      const name = skillName(publication);
      if (names.has(name)) throw new PublicationError(422, `Skill 原始名称「${name}」重复`, "AGENT_DUPLICATE_SKILL");
      names.add(name);
    }
  }

  async function preparePublish(definition: AgentDraft, context: DependencyRead) {
    const [skillRefs, mcpRefs, knowledgeRefs, extensionRefs] = await Promise.all(kinds.map(kind => resolveDraft(kind, definition, context)));
    assertUniqueSkills(skillRefs);
    return {
      description: definition.description,
      instructions: definition.instructions,
      skills: skillRefs.map(({ version }) => version.id),
      mcp: mcpRefs.map(({ version }) => version.id),
      ...(knowledgeRefs.length ? { knowledge: knowledgeRefs.map(({ version }) => version.id) } : {}),
      ...(extensionRefs.length ? { extensionResources: extensionRefs.map(({ version }) => version.id) } : {}),
    };
  }

  async function grantGaps({ actor, connection, organizationIds, userIds, versions }: DependencyRead & PublicationScope & {
    versions: { definition: AgentDefinition }[];
  }) {
    const refs = await Promise.all(kinds.map((kind) =>
      resolve(kind, [...new Set(versions.flatMap(({ definition }) => definition[kind] ?? []))], { actor, connection })));
    return refs.flat().flatMap(({ resource, version }) =>
      hasGrantGap({ organizationIds, userIds }, resource)
        ? [{ name: resource.name, number: version.number,
          message: "依赖「" + resource.name + " · v" + version.number + "」未覆盖全部受众，缺少授权的成员无法使用该版本。" }] : []);
  }

  async function validateVersions(context: Parameters<typeof grantGaps>[0]) {
    return (await grantGaps(context)).map(gap => gap.message);
  }

  return {
    grantGaps,
    validateVersions,
    async prepareDraft(input: AgentDraft, context: Context) {
      const description = input.description.trim(), { instructions } = input;
      if (!description || !instructions.trim() || description.includes("\0") || instructions.includes("\0")) {
        throw new PublicationError(422, "请填写用途与系统指令", "AGENT_INSTRUCTIONS_REQUIRED");
      }
      const definition = { description, instructions, skills: input.skills ?? [], mcp: input.mcp ?? [],
        ...(input.knowledge?.length ? { knowledge: input.knowledge } : {}),
        ...(input.extensionResources?.length ? { extensionResources: input.extensionResources } : {}) };
      if (context.operation === "copyDraft") return { ...definition, pins: input.pins };
      const rows = await Promise.all(kinds.map(kind => pin(kind, input, context)));
      const pins = agentPins(rows.map(row => row.pins));
      const hasUpgrades = rows.some(row => Object.keys(row.previousPins).length);
      return { ...definition, pins, ...(hasUpgrades && { previousPins: agentPins(rows.map(row => row.previousPins)) }) };
    },
    preparePublish,
    async copyVersionToDraft(context: Context, source: Context["versions"][number]) {
      const { description, instructions } = source.definition;
      const pins = agentPins(await Promise.all(kinds.map(kind => publishedPins(kind, source.definition, context))));
      const { skills, mcp, knowledge, extensionResources } = pins;
      return { description, instructions, skills: Object.keys(skills), mcp: Object.keys(mcp),
        ...(knowledge && { knowledge: Object.keys(knowledge) }),
        ...(extensionResources && { extensionResources: Object.keys(extensionResources) }), pins };
    },
    async validateOrganizations(context: Context) {
      const { operation, organizationIds, versionId } = context;
      if (operation === "organizations" && organizationIds?.length === 0 && !context.userIds?.length) return [];
      // Switching current content must also work after an upstream change invalidates an older snapshot.
      const versions = operation === "publish" ? context.versions.slice(0, 1)
        : operation === "restore" ? context.versions.filter(({ id }) => id === versionId) : context.versions;
      return validateVersions({ ...context, versions });
    },
    /** Uses the publication rules for a preview. The write checks them again under the publication lock. */
    async check(entry: NonNullable<Context["entry"]>, context: DependencyRead) {
      if (!entry.draft) return { issues: ["请先保存草稿"], issueCodes: ["PUBLICATION_DRAFT_REQUIRED"] };
      try {
        const definition = await preparePublish(entry.draft.definition, context);
        const dependencyWarnings = await validateVersions({ ...context, organizationIds: entry.organizationIds,
          userIds: entry.userIds, versions: [{ definition }] });
        return { issues: [], ...(dependencyWarnings.length && { dependencyWarnings }) };
      } catch (error) {
        if (error instanceof PublicationError) return { issues: [error.message], ...(error.code && { issueCodes: [error.code] }) };
        throw error;
      }
    },
  };
}

/** Returns dependency sets only while every exact pinned version is accessible. */
export function resolveVisibleDependencies(resources: AgentResources, localKnowledgePolicy = false) {
  const sources = { ...resources, knowledge: resources.knowledge ?? unavailableSource,
    extensionResources: resources.extensionResources ?? unavailableSource };
  return async (scope: ResourceScope, definition: AgentDefinition, invokedExtension?: string) => {
    const refs = await Promise.all(kinds.map(kind =>
      Promise.all((definition[kind] ?? []).map(id => {
        if (kind === "knowledge" && localKnowledgePolicy && resources.knowledge?.policyVisible)
          return resources.knowledge.policyVisible(scope, id);
        // 仅对本次调用的固定版本分开判断发布权限与服务健康，其他依赖仍须全部可用。
        if (kind === "extensionResources" && id === invokedExtension && resources.extensionResources)
          return resources.extensionResources.visible(scope, id, "invocation");
        return sources[kind].visible(scope, id);
      }))));
    if (refs.some((rows, kindIndex) => rows.some((row, index) => row?.version.id !== definition[kinds[kindIndex]!]![index]))) return null;
    const [skillRefs, mcpRefs, knowledgeRefs, extensionRefs] = refs;
    const skills = skillRefs.filter((item) => item !== null);
    const mcp = mcpRefs.filter((item) => item !== null);
    const knowledge = knowledgeRefs.filter((item) => item !== null);
    if (new Set(skills.map(skillName)).size !== skills.length) return null;
    return { skills, mcp, knowledge, extensionResources: extensionRefs.filter(item => item !== null) };
  };
}
