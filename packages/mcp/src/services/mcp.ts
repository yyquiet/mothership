import type { Actor } from "@mothership/identity";
import { PublicationError, type createPublications, type DefinitionContext, type PublicationDependencies, type ResourceScope } from "@mothership/publications";
import { probe } from "../adapters/streamable-http";
import type { McpDefinition, McpEndpoint } from "../definition";

/** Resolves endpoint configuration and discovers tools before a version is published. */
export function createMcpPolicy(endpoints: ReadonlyMap<string, McpEndpoint>) {
  const approved = (organizationId: string, key: string) => {
    const entry = endpoints.get(key);
    return entry && (entry.organizations.has("*") || entry.organizations.has(organizationId)) ? entry : null;
  };
  const resolve = (organizationId: string, definition: McpDefinition) => {
    const entry = approved(organizationId, definition.endpoint);
    return entry && entry.url.href === definition.url ? entry : null;
  };

  return {
    resolve,
    list(organizationId: string) {
      return [...endpoints].flatMap(([id, entry]) => approved(organizationId, id) ? [{
        id, host: entry.url.host, auth: entry.bearer ? "bearer" : "none",
      }] : []);
    },
    async inspect(organizationId: string, key: string) {
      const entry = approved(organizationId, key);
      if (!entry) throw new PublicationError(404, "MCP endpoint not found");
      return { tools: await probe(entry) };
    },
    async prepare(input: McpDefinition, { organizationId }: DefinitionContext) {
      const entry = approved(organizationId, input.endpoint);
      if (!entry) throw new PublicationError(422, "MCP endpoint is not approved for this organization");
      return { endpoint: input.endpoint, url: entry.url.href, tools: await probe(entry) };
    },
  };
}

/** Enforces administrator and workspace access to approved MCP endpoints. */
export function createMcpService(identity: PublicationDependencies["identity"], policy: ReturnType<typeof createMcpPolicy>,
  store: ReturnType<typeof createPublications<McpDefinition>>) {
  const { resolve } = policy;
  const visible = async (scope: ResourceScope, id: string) => {
    const item = await store.visible(scope, id);
    return item && resolve(scope.organizationId, item.version.definition) ? item : null;
  };

  const requireAdmin = async (actor: Actor, organizationId: string) => {
    if (!(await identity.requireOrg(actor, organizationId, true)).active) throw new PublicationError(409, "Organization is suspended");
  };
  return {
    async endpoints(actor: Actor, organizationId: string) {
      await requireAdmin(actor, organizationId);
      return policy.list(organizationId);
    },
    async inspect(actor: Actor, organizationId: string, endpoint: string) {
      await requireAdmin(actor, organizationId);
      return policy.inspect(organizationId, endpoint);
    },
    async target(scope: ResourceScope, id: string) {
      const item = await visible(scope, id);
      return item && resolve(scope.organizationId, item.version.definition);
    },
    async current(scope: ResourceScope) {
      return (await store.current(scope)).filter(({ version }) => !!resolve(scope.organizationId, version.definition));
    },
    visible,
    async published(organizationId: string, id: string) {
      const item = await store.published(organizationId, id);
      return item && resolve(organizationId, item.version.definition) ? item : null;
    },
  };
}
