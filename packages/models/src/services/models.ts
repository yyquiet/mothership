import { IdentityError, type Actor } from "@mothership/identity";
import { PublicationError, type createPublications, type DefinitionContext, type PublicationDependencies, type ResourceScope } from "@mothership/publications";
import type { ModelDefinition, ModelGateway } from "../definition";
import type { createModelGrants } from "../repositories/grants";

type Grants = ReturnType<typeof createModelGrants>;

/** Checks gateway assignments when publishing and using a model. */
export function createModelPolicy(grants: Grants, gateway: ModelGateway | null) {
  const enabled = (alias: string) => !!gateway?.aliases.has(alias);
  const granted = async (organizationId: string, alias: string) => enabled(alias) && await grants.has(organizationId, alias);
  return {
    enabled, granted,
    async prepare(input: ModelDefinition, { organizationId }: DefinitionContext) {
      if (!(await granted(organizationId, input.alias))) throw new PublicationError(422, "Model is not assigned to this organization");
      return input;
    },
  };
}

/** Manages catalog grants and resolves currently available model versions. */
export function createModelService(identity: PublicationDependencies["identity"], grants: Grants, gateway: ModelGateway | null,
  policy: ReturnType<typeof createModelPolicy>, store: ReturnType<typeof createPublications<ModelDefinition>>) {
  const admin = async (actor: Actor, orgId: string, platform = false) => {
    if (platform && !actor.platformAdmin) throw new PublicationError(403, "Platform administrator required");
    if (!(await identity.requireOrg(actor, orgId, true)).active) throw new IdentityError(409, "Organization is suspended");
  };
  return {
    async catalog(actor: Actor, organizationId: string) {
      await admin(actor, organizationId);
      const assigned = await grants.list(organizationId);
      return { configured: !!gateway, assigned: assigned.map((item) => ({ ...item, enabled: policy.enabled(item.alias) })),
        choices: actor.platformAdmin ? [...(gateway?.aliases ?? [])] : [] };
    },
    async assign(actor: Actor, organizationId: string, alias: string) {
      await admin(actor, organizationId, true);
      if (!policy.enabled(alias)) throw new PublicationError(422, "Model alias is not in the gateway allowlist");
      const row = await grants.add(organizationId, alias);
      if (!row) throw new PublicationError(409, "Model already assigned");
      return row;
    },
    async unassign(actor: Actor, organizationId: string, id: string) {
      await admin(actor, organizationId, true);
      if (!(await grants.remove(organizationId, id))) throw new PublicationError(404, "Model grant not found");
    },
    async visible(scope: ResourceScope, id: string) {
      const item = await store.visible(scope, id);
      return item && await policy.granted(scope.organizationId, item.version.definition.alias) ? item : null;
    },
    async current(scope: ResourceScope) {
      const items = await store.current(scope);
      const enabled = await grants.list(scope.organizationId);
      const allowed = new Set(enabled.map(({ alias }) => alias).filter(policy.enabled));
      return items.filter(({ version }) => allowed.has(version.definition.alias));
    },
    async published(organizationId: string, id: string) {
      const item = await store.published(organizationId, id);
      return item && await policy.granted(organizationId, item.version.definition.alias) ? item : null;
    },
  };
}
