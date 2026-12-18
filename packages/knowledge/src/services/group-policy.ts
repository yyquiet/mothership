import { createHash } from "node:crypto";
import { directoryRepository, type DirectoryPolicy } from "@mothership/authorization";
import { directoryMembersWithPermission, type Actor } from "@mothership/identity";
import { requirePublicationPermission, systemPublicationTransaction } from "@mothership/publications";
import type { SystemResourceEntry } from "@mothership/publications/contracts";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { KnowledgeBinding, KnowledgeGroupCondition, KnowledgeGroupState } from "../../contracts";
import { KnowledgeError, type KnowledgeDependencies } from "../types";

type Entry = SystemResourceEntry<KnowledgeBinding, KnowledgeBinding, Date>;
type Candidate = { revision: number; policy: KnowledgeGroupCondition | null; previewId?: string };
const changed = () => new KnowledgeError(409, "授权、目录或引用已变化，请重新预览", "knowledge_policy_changed");
const same = (left: KnowledgeGroupCondition, right: KnowledgeGroupCondition) =>
  left.sourceId === right.sourceId && left.kind === right.kind && left.externalId === right.externalId;

/** Uses the publication transaction for preview and confirmation without calling an external engine. */
export function createKnowledgeGroupPolicy(deps: KnowledgeDependencies,
  get: (actor: Actor, id: string, tx: PostgresJsDatabase) => Promise<Entry | null>) {
  return (actor: Actor, resourceId: string, proposal?: Candidate) => systemPublicationTransaction(deps.db, async tx => {
    for (const action of ["knowledge.read", "knowledge.grant", "extension.bindPolicy"]) {
      requirePublicationPermission(actor, action);
      if (!await deps.identity.activePlatformPermission(tx, actor.userId, action)) throw new KnowledgeError(403, "Permission denied", "permission_denied");
    }
    const entry = await get(actor, resourceId, tx);
    if (!entry) throw new KnowledgeError(404, "Knowledge association not found", "knowledge_binding_not_found");
    const repository = directoryRepository(tx);
    const current = await repository.binding(entry.id);
    const previous = current?.policy ?? null;
    const revision = current?.revision ?? 0;
    const sources = await repository.sources();
    const options = sources.flatMap(({ source, available }) => !available || !source.knowledgePolicy ? [] :
      source.subjects.map(item => ({ ...item, sourceId: source.id, sourceName: source.name,
        configRevision: source.configRevision, digest: source.digest })));
    const live = previous && options.find(option => same(option, previous)
      && option.digest === previous.digest && option.configRevision === previous.configRevision);
    if (!proposal) {
      const policy = live || (previous && { ...previous, name: previous.externalId,
        sourceName: sources.find(row => row.source.id === previous.sourceId)?.source.name ?? previous.sourceId });
      return { revision, policy, available: !previous || !!live, options } satisfies KnowledgeGroupState;
    }
    if (entry.revision !== proposal.revision) throw changed();
    const selected = proposal.policy && options.find(option => same(option, proposal.policy!));
    if (proposal.policy && !selected) throw changed();
    const candidate: DirectoryPolicy | null = selected ? {
      sourceId: selected.sourceId, digest: selected.digest, configRevision: selected.configRevision,
      kind: selected.kind, externalId: selected.externalId,
    } : null;
    if (!deps.dependencyReferences) throw new KnowledgeError(503, "无法核对 Agent 与插件引用", "knowledge_references_unavailable");
    const references = await deps.dependencyReferences(actor, entry.versions.map(version => version.id), tx);
    // An unavailable policy has no current audience. Removing it can restore access and requires a preview too.
    const before = previous && live ? await repository.memberGenerations(previous) : new Set<string>();
    const after = candidate ? await repository.memberGenerations(candidate) : new Set<string>();
    const users = new Set(entry.userIds), orgs = entry.organizationIds && new Set(entry.organizationIds);
    const audience = (await directoryMembersWithPermission(tx, "knowledge.use"))
      .filter(row => !orgs || orgs.has(row.organizationId) || users.has(row.userId));
    const lost = [], gained = [];
    for (const { generation, ...member } of audience) {
      const was = !previous || before.has(generation), next = !candidate || after.has(generation);
      if (was && !next) lost.push(member);
      if (!was && next) gained.push(member);
    }
    const relevant = sources.filter(({ source }) => source.id === previous?.sourceId || source.id === candidate?.sourceId)
      .map(({ source, available }) => [source.id, source.revision, source.generation, source.digest, source.configRevision, available, source.knowledgePolicy]);
    const fingerprint = createHash("sha256").update(JSON.stringify([entry.revision, revision, previous, candidate,
      relevant, references, audience, lost, gained])).digest("hex");
    const event = { actorId: actor.userId, resourceId, previous, candidate, fingerprint };
    const { previewId } = proposal;
    if (!previewId) return { lost, gained, references, choice: selected ?? null,
      previewId: await repository.audit({ ...event, operation: "preview", revision }) };
    if (!await repository.matchesPreview(previewId, actor.userId, resourceId, fingerprint)) throw changed();
    await repository.bind(resourceId, candidate, revision + 1);
    await repository.audit({ ...event, operation: "apply", previewId, revision: revision + 1 });
    return { id: resourceId, revision: revision + 1 };
  });
}
