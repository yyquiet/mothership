import type { createIdentityModule } from "@mothership/identity";
import type { createSandboxesModule } from "@mothership/sandboxes";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { PluginWorkspaceIdentity } from "@mothership/plugins/contracts";
import type { ResourceScope } from "@mothership/publications";
import { credentialInstance } from "@mothership/sandboxes";

type WorkspaceRuntime = {
  runtimeIdentity(id: string): Promise<PluginWorkspaceIdentity | null>;
  runtimeBinding(
    id: string,
  ): Promise<(Pick<PluginWorkspaceIdentity, "instanceId" | "workspaceId"> & { memberActive: boolean }) | null>;
  runtimeScope(id: string): Promise<ResourceScope | null>;
};

/** Resolves Host credentials and distinguishes unverified callers from known instances that lost access. */
export function pluginRuntimeIdentity(secret: string, runtime: WorkspaceRuntime | null) {
  return async (request: Request) => {
    const instanceId = credentialInstance(secret, request.headers.get("Authorization"));
    if (!instanceId) return null;
    if (!runtime) throw new Error("Runtime unavailable");
    const identity = await runtime.runtimeIdentity(instanceId);
    if (identity) return identity;
    // The scope used by manifest bootstrap can be live before the running Host binding is ready.
    if (await runtime.runtimeScope(instanceId)) throw new Error("Runtime identity not ready");
    const binding = await runtime.runtimeBinding(instanceId);
    if (!binding) return "denied" as const;
    if (binding.memberActive) throw new Error("Runtime identity not ready");
    return { denied: { workspaceId: binding.workspaceId, instanceId: binding.instanceId } };
  };
}

/** Resolve Host credentials before a write, then lock exactly that member and workspace on the receipt transaction. */
export function pluginRuntimeAccess(
  secret: string,
  runtime: (WorkspaceRuntime & Pick<ReturnType<typeof createSandboxesModule>["service"], "lockWorkbenchTarget">) | null,
  identity: Pick<ReturnType<typeof createIdentityModule>, "lockActiveWorkbenchMember">,
) {
  return {
    resolveRuntime: pluginRuntimeIdentity(secret, runtime),
    async lockReceiptWorkspace(tx: PostgresJsDatabase, scope: PluginWorkspaceIdentity): Promise<boolean> {
      if (!runtime) throw Error("Runtime unavailable");
      return (await identity.lockActiveWorkbenchMember(tx, scope, "workspace.open")) && !!(await runtime.lockWorkbenchTarget(tx, scope));
    },
  };
}