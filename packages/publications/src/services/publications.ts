import { can } from "@mothership/authorization";
import type { Actor } from "@mothership/identity";
import type { createPublicationRepository } from "../repositories/publications";
import { PublicationError, type Audience, type DefinitionContext, type PublicationDependencies, type ResourceScope, type Resource } from "../types";

export type PrepareDefinition<T> = (input: T, context: DefinitionContext) => Promise<T> | T;

/** Authorizes publication changes before validation or storage. */
export function createPublicationService<T>({ repository, identity, prepare, kind }: Pick<PublicationDependencies, "identity"> & {
  repository: ReturnType<typeof createPublicationRepository<T>>;
  kind: Resource["kind"];
  prepare?: PrepareDefinition<T>;
}) {
  const allow = async (actor: Actor, organizationId: string, action: string) => {
    if (!(await identity.requireOrg(actor, organizationId, action)).active) throw new PublicationError(409, "Organization is suspended");
  };
  const audienceFor = async (organizationId: string, ids: Audience) => {
    if (ids === null) return null;
    const distinct = [...new Set(ids)];
    const members = await Promise.all(distinct.map((id) => identity.activeMember(organizationId, id)));
    if (members.some((member) => !member)) throw new PublicationError(422, "Audience must contain active members of the organization");
    return distinct;
  };
  const title = (value: string) => {
    const result = value.trim();
    if (!result) throw new PublicationError(422, "A name is required");
    return result;
  };
  const mayUse = async (scope: ResourceScope) => {
    const member = await identity.activeMember(scope.organizationId, scope.memberId);
    return member && can(member, kind + ".use");
  };
  return {
    async get(actor: Actor, organizationId: string, id: string) {
      await allow(actor, organizationId, kind === "model" ? "model.catalog" : "catalog.read");
      return repository.get(organizationId, id);
    },
    async list(actor: Actor, organizationId: string) {
      await allow(actor, organizationId, kind === "model" ? "model.catalog" : "catalog.read");
      return repository.list(organizationId);
    },
    async create(actor: Actor, organizationId: string, input: { key: string; name: string; audience: Audience; definition: T }) {
      await allow(actor, organizationId, "catalog.write");
      await allow(actor, organizationId, "catalog.publish");
      await allow(actor, organizationId, "catalog.grant");
      const name = title(input.name);
      const definition = prepare ? await prepare(input.definition, { actor, organizationId, key: input.key }) : input.definition;
      const audience = await audienceFor(organizationId, input.audience);
      return repository.create(actor.userId, organizationId, { ...input, name, audience, definition });
    },
    async publish(actor: Actor, organizationId: string, id: string, input: T, name?: string) {
      await allow(actor, organizationId, "catalog.publish");
      const resource = await repository.get(organizationId, id);
      if (!resource) throw new PublicationError(404, "Resource not found");
      const definition = prepare ? await prepare(input, { actor, organizationId, key: resource.key }) : input;
      return repository.publish(actor.userId, organizationId, id, definition, name === undefined ? undefined : title(name));
    },
    async setAudience(actor: Actor, organizationId: string, id: string, ids: Audience) {
      await allow(actor, organizationId, "catalog.grant");
      return repository.setAudience(actor.userId, organizationId, id, await audienceFor(organizationId, ids));
    },
    async withdraw(actor: Actor, organizationId: string, id: string, versionId: string) {
      await allow(actor, organizationId, "catalog.publish");
      return repository.withdraw(actor.userId, organizationId, id, versionId);
    },
    /** Restores a version under its resource's current audience and existing runtime policies. */
    async restore(actor: Actor, organizationId: string, id: string, versionId: string) {
      await allow(actor, organizationId, "catalog.publish");
      return repository.restore(actor.userId, organizationId, id, versionId);
    },
    async history(actor: Actor, organizationId: string, id: string) {
      await allow(actor, organizationId, kind === "model" ? "model.catalog" : "catalog.read");
      return repository.history(organizationId, id);
    },
    current: async (scope: ResourceScope) => await mayUse(scope) ? repository.current(scope) : [],
    visible: async (scope: ResourceScope, id: string) => await mayUse(scope) ? repository.visible(scope, id) : null,
    published: repository.published,
    publishedTo: async (scope: ResourceScope) => await mayUse(scope) ? repository.publishedTo(scope) : [],
  };
}
