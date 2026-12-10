import type { createWorkbenchesModule, LocalBinding } from "@mothership/workbenches";
import type { PluginWorkspaceIdentity } from "@mothership/plugins/contracts";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";

type Local = ReturnType<typeof createWorkbenchesModule>;
const owns = (request: Request) => request.headers.get("Authorization")?.startsWith("Bearer lwr1.") ?? false;

function identity(binding: LocalBinding): PluginWorkspaceIdentity {
  const { userId, memberId, organizationId, workspaceId, originId: instanceId } = binding;
  return { userId, memberId, organizationId, workspaceId, instanceId };
}

/** Keeps verified local grants in the request context through the plugin receipt transaction. */
export function localPluginRuntime(local: Local | null, cloud: {
  resolveRuntime(request: Request): Promise<PluginWorkspaceIdentity | null | "denied" | { denied: Pick<PluginWorkspaceIdentity, "workspaceId" | "instanceId"> }>;
  lockReceiptWorkspace(tx: PostgresJsDatabase, scope: PluginWorkspaceIdentity): Promise<boolean>;
}) {
  return {
    async resolveRuntime(request: Request) {
      if (!owns(request)) return cloud.resolveRuntime(request);
      const grant = local?.runtime.requestGrant(request);
      if (!grant || !local) return null;
      if (!await local.catalog.bindingCurrent(grant)) return { denied: { workspaceId: grant.workspaceId, instanceId: grant.originId } };
      return identity(grant);
    },
    lockReceiptWorkspace(tx: PostgresJsDatabase, scope: PluginWorkspaceIdentity, request: Request) {
      if (!owns(request)) return cloud.lockReceiptWorkspace(tx, scope);
      const grant = local?.runtime.requestGrant(request);
      return grant && local && grant.workspaceId === scope.workspaceId && grant.originId === scope.instanceId
        ? local.catalog.lockLocalTarget(tx, grant) : Promise.resolve(false);
    },
  };
}
